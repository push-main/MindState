// MindState — Background Service Worker
// Receives signals from content scripts, computes CLS + ADS, manages storage,
// and triggers adaptive responses when thresholds are exceeded.

// ── Constants ─────────────────────────────────────────────────────────────────
const SIGNAL_WEIGHTS = {
  typingWPM:      -0.25,  // faster = more focused = lower load
  typingVariance:  0.20,  // erratic typing = mental scatter
  scrollVelocity:  0.22,  // fast scroll = skimming = load building
  idleDuration:    0.18,  // long idle = fatigue
  copyPasteRate:  -0.15,  // active copy-paste = purposeful = lower load
};

const SIGNAL_MAX = {
  typingWPM:      120,
  typingVariance: 800,
  scrollVelocity: 2000,
  idleDuration:   120000,
  copyPasteRate:  10,
};

const CLS_STATES = {
  CALM:       { min: 0,  max: 25,  label: 'Calm',       color: '#16A34A' },
  FOCUSED:    { min: 26, max: 55,  label: 'Focused',     color: '#2563EB' },
  SCATTERED:  { min: 56, max: 80,  label: 'Scattered',   color: '#D97706' },
  OVERLOADED: { min: 81, max: 100, label: 'Overloaded',  color: '#DC2626' },
};

const EMA_ALPHA            = 0.3;
const SEND_INTERVAL_MS     = 2000;
const ADS_WINDOW_DAYS      = 7;
const ADS_MIN_VISITS        = 3;
const ADS_PRE_POST_WINDOW  = 60000; // 60 seconds
const ADAPTIVE_DURATION_MS = 3 * 60 * 1000; // 3 min sustained before trigger
const MAX_SESSION_DAYS     = 14;

// ── Runtime state (lost on service worker sleep — restored from storage) ──────
let currentCLS = 50;       // start neutral
let lastCLSTime = Date.now();
let currentDomain = '';
let calibrationOffset = 0;
let snoozeUntil = null;
let overloadedSince = null; // timestamp when overloaded state began
let sessionBuffer = [];     // in-memory buffer, flushed to storage every 10s
let domainStats = {};       // in-memory domain stats cache

// ── Startup: restore state from storage ──────────────────────────────────────
async function initState() {
  const data = await chrome.storage.local.get([
    'current_cls',
    'user_settings',
    'domain_stats',
    'session_current'
  ]);

  currentCLS = data.current_cls ?? 50;

  if (data.user_settings) {
    calibrationOffset = data.user_settings.calibrationOffset ?? 0;
    snoozeUntil = data.user_settings.snoozeUntil ?? null;
  }

  if (data.domain_stats) {
    domainStats = data.domain_stats;
  }

  if (data.session_current) {
    sessionBuffer = data.session_current.events ?? [];
  }

  // Auto-purge sessions older than MAX_SESSION_DAYS
  await purgeOldSessions();
}

// ── CLS Computation ───────────────────────────────────────────────────────────
function normalise(value, signalName) {
  const max = SIGNAL_MAX[signalName];
  return Math.min(1, Math.max(0, value / max));
}

function computeRawCLS(signals) {
  let raw = 0.5; // neutral baseline offset
  for (const [key, weight] of Object.entries(SIGNAL_WEIGHTS)) {
    if (signals[key] !== undefined) {
      raw += weight * normalise(signals[key], key);
    }
  }
  return Math.min(1, Math.max(0, raw)) * 100;
}

function applyEMA(newValue) {
  currentCLS = EMA_ALPHA * newValue + (1 - EMA_ALPHA) * currentCLS;
  return Math.round(Math.min(100, Math.max(0, currentCLS + calibrationOffset)));
}

function getCLSState(cls) {
  for (const [key, state] of Object.entries(CLS_STATES)) {
    if (cls >= state.min && cls <= state.max) {
      return { key, ...state };
    }
  }
  return { key: 'FOCUSED', ...CLS_STATES.FOCUSED };
}

function computeCheckInContext() {
  const windowMs = 10 * 60 * 1000;
  const cutoff = Date.now() - windowMs;
  const recent = sessionBuffer.filter(e => e.timestamp >= cutoff);
  if (!recent.length) {
    return {
      windowMs,
      samples: 0,
      avgCLS10m: Math.round(currentCLS),
      maxCLS10m: Math.round(currentCLS),
      minCLS10m: Math.round(currentCLS),
      trend10m: 0,
      dominantState10m: getCLSState(Math.round(currentCLS)).key
    };
  }

  const sum = recent.reduce((s, e) => s + e.cls, 0);
  const avgCLS10m = Math.round(sum / recent.length);
  const maxCLS10m = Math.max(...recent.map(e => e.cls));
  const minCLS10m = Math.min(...recent.map(e => e.cls));
  const trend10m = recent.length >= 2
    ? Math.round((recent[recent.length - 1].cls - recent[0].cls) * 10) / 10
    : 0;

  const stateCounts = recent.reduce((acc, e) => {
    acc[e.state] = (acc[e.state] ?? 0) + 1;
    return acc;
  }, {});
  const dominantState10m = Object.entries(stateCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'FOCUSED';

  return {
    windowMs,
    samples: recent.length,
    avgCLS10m,
    maxCLS10m,
    minCLS10m,
    trend10m,
    dominantState10m
  };
}

// ── ADS Computation ───────────────────────────────────────────────────────────
function updateADS(domain, clsBefore, clsAfter) {
  if (!domainStats[domain]) {
    domainStats[domain] = {
      totalVisits: 0,
      totalTimeMs: 0,
      clsHistory: [],
      ads: 0,
      lastUpdated: Date.now()
    };
  }

  const stat = domainStats[domain];
  const delta = clsAfter - clsBefore;
  stat.clsHistory.push({
    timestamp: Date.now(),
    preCLS: clsBefore,
    postCLS: clsAfter,
    delta
  });

  // Keep only last ADS_WINDOW_DAYS worth
  const cutoff = Date.now() - ADS_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  stat.clsHistory = stat.clsHistory.filter(h => h.timestamp > cutoff);

  // Recompute ADS
  if (stat.clsHistory.length >= ADS_MIN_VISITS) {
    const avg = stat.clsHistory.reduce((sum, h) => sum + h.delta, 0) / stat.clsHistory.length;
    stat.ads = Math.round(avg * 10) / 10;
  }

  stat.totalVisits++;
  stat.lastUpdated = Date.now();
}

function getDomainADS(domain) {
  const stat = domainStats[domain];
  if (!stat || stat.clsHistory.length < ADS_MIN_VISITS) return null;
  return stat.ads;
}

// ── Adaptive Response ─────────────────────────────────────────────────────────
async function checkAdaptiveTrigger(tabId, cls) {
  const settings = await chrome.storage.local.get('user_settings');
  const threshold = settings.user_settings?.adaptiveThreshold ?? 80;
  const adaptiveType = settings.user_settings?.adaptiveType ?? 'nudge';

  // Check snooze
  if (snoozeUntil && Date.now() < snoozeUntil) return;

  if (cls > threshold) {
    if (!overloadedSince) {
      overloadedSince = Date.now();
    } else if (Date.now() - overloadedSince >= ADAPTIVE_DURATION_MS) {
      // Sustained overload — trigger adaptive response
      overloadedSince = null; // reset so it doesn't re-trigger immediately
      await triggerAdaptiveResponse(tabId, adaptiveType, cls);
    }
  } else {
    overloadedSince = null; // reset if CLS drops below threshold
  }
}

async function triggerAdaptiveResponse(tabId, type, cls) {
  if (!tabId) return;

  try {
    // Store the type so injector can read it
    await chrome.storage.local.set({ adaptive_payload: { type, cls, timestamp: Date.now() } });

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['adaptive/injector.js']
    });
  } catch (e) {
    // Tab may have been closed or be a restricted page
    console.warn('MindState adaptive injection failed:', e.message);
  }
}

// ── Session Storage ───────────────────────────────────────────────────────────
let flushTimer = null;

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(async () => {
    flushTimer = null;
    await flushSessionToStorage();
  }, 10000); // flush every 10 seconds
}

async function flushSessionToStorage() {
  const session = {
    startTime: sessionBuffer[0]?.timestamp ?? Date.now(),
    lastUpdated: Date.now(),
    events: sessionBuffer.slice(-3600) // keep last 2hr of 2s events = 3600 entries
  };

  await chrome.storage.local.set({
    session_current: session,
    current_cls: currentCLS,
    domain_stats: domainStats
  });
}

async function purgeOldSessions() {
  const data = await chrome.storage.local.get('sessions_history');
  if (!data.sessions_history) return;

  const cutoff = Date.now() - MAX_SESSION_DAYS * 24 * 60 * 60 * 1000;
  const cleaned = data.sessions_history.filter(s => s.lastUpdated > cutoff);
  await chrome.storage.local.set({ sessions_history: cleaned });
}

async function archiveCurrentSession() {
  const data = await chrome.storage.local.get(['session_current', 'sessions_history']);
  if (!data.session_current?.events?.length) return;

  const history = data.sessions_history ?? [];
  history.push(data.session_current);
  if (history.length > 14) history.shift(); // keep last 14 sessions

  await chrome.storage.local.set({
    sessions_history: history,
    session_current: { startTime: Date.now(), lastUpdated: Date.now(), events: [] }
  });

  sessionBuffer = [];
}

// ── Message Handlers ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    switch (message.type) {

      case 'signalUpdate': {
        const { domain, timestamp, signals } = message;
        currentDomain = domain;

        const rawCLS = computeRawCLS(signals);
        const cls = applyEMA(rawCLS);
        const state = getCLSState(cls);

        // Store event
        sessionBuffer.push({ timestamp, domain, cls, state: state.key, signals });
        scheduleFlush();

        // Check adaptive trigger
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeTabId = tabs[0]?.id;
        await checkAdaptiveTrigger(activeTabId, cls);

        // Track domain entry for ADS (detect domain changes)
        // ADS calculation happens when domain changes — compare pre-visit CLS vs post-visit CLS
        // This is handled via a 60s look-back when domain changes
        break;
      }

      case 'domainChange': {
        // Called when user navigates to a new domain
        const { prevDomain, nextDomain, timestamp } = message;

        if (prevDomain && sessionBuffer.length > 0) {
          // Compute pre and post CLS for the previous domain
          const cutoff = timestamp - ADS_PRE_POST_WINDOW;
          const preEvents  = sessionBuffer.filter(e => e.timestamp < timestamp - 5000 && e.timestamp > cutoff);
          const postEvents = sessionBuffer.filter(e => e.timestamp >= timestamp && e.timestamp < timestamp + ADS_PRE_POST_WINDOW);

          if (preEvents.length > 0) {
            const preCLS  = preEvents.reduce((s, e) => s + e.cls, 0) / preEvents.length;
            // postEvents may not have data yet — schedule a deferred ADS update
            setTimeout(async () => {
              const data = await chrome.storage.local.get('session_current');
              const allEvents = data.session_current?.events ?? sessionBuffer;
              const laterEvents = allEvents.filter(e =>
                e.timestamp >= timestamp && e.timestamp < timestamp + ADS_PRE_POST_WINDOW && e.domain === nextDomain
              );
              if (laterEvents.length > 0) {
                const postCLS = laterEvents.reduce((s, e) => s + e.cls, 0) / laterEvents.length;
                updateADS(prevDomain, preCLS, postCLS);
                await chrome.storage.local.set({ domain_stats: domainStats });
              }
            }, ADS_PRE_POST_WINDOW);
          }
        }
        break;
      }

      case 'getState': {
        const state = getCLSState(Math.round(currentCLS));
        const ads = getDomainADS(currentDomain);

        sendResponse({
          cls: Math.round(currentCLS),
          state,
          domain: currentDomain,
          ads,
          domainStat: domainStats[currentDomain] ?? null,
          sessionStart: sessionBuffer[0]?.timestamp ?? Date.now(),
          totalEvents: sessionBuffer.length,
          calibrationOffset
        });
        break;
      }

      case 'getDashboardData': {
        const data = await chrome.storage.local.get([
          'session_current',
          'sessions_history',
          'domain_stats',
          'nasatlx_ratings'
        ]);
        sendResponse({
          session: data.session_current ?? { events: [] },
          sessions_history: data.sessions_history ?? [],
          domainStats: data.domain_stats ?? {},
          nasaTLXRatings: data.nasatlx_ratings ?? []
        });
        break;
      }

      case 'calibrate': {
        calibrationOffset = Math.max(-20, Math.min(20, message.offset));
        const settings = await chrome.storage.local.get('user_settings');
        await chrome.storage.local.set({
          user_settings: { ...(settings.user_settings ?? {}), calibrationOffset }
        });
        sendResponse({ ok: true });
        break;
      }

      case 'snooze': {
        snoozeUntil = Date.now() + 20 * 60 * 1000; // 20 minutes
        const settings = await chrome.storage.local.get('user_settings');
        await chrome.storage.local.set({
          user_settings: { ...(settings.user_settings ?? {}), snoozeUntil }
        });
        sendResponse({ ok: true, until: snoozeUntil });
        break;
      }

      case 'updateSettings': {
        const settings = await chrome.storage.local.get('user_settings');
        const merged = { ...(settings.user_settings ?? {}), ...message.settings };
        await chrome.storage.local.set({ user_settings: merged });
        sendResponse({ ok: true });
        break;
      }

      case 'nasaTLX': {
        const data = await chrome.storage.local.get('nasatlx_ratings');
        const ratings = data.nasatlx_ratings ?? [];
        const clsNow = Math.round(currentCLS);
        const stateNow = getCLSState(clsNow).key;
        ratings.push({
          timestamp: Date.now(),
          rating: message.rating,
          cls: clsNow,
          domain: currentDomain,
          state: stateNow,
          reason: message.reason ?? 'manual',
          context: computeCheckInContext(),
          totalEvents: sessionBuffer.length
        });
        await chrome.storage.local.set({ nasatlx_ratings: ratings });
        sendResponse({ ok: true });
        break;
      }

      case 'newDay': {
        await archiveCurrentSession();
        sendResponse({ ok: true });
        break;
      }
    }
  })();
  return true; // keep message channel open for async sendResponse
});

// ── Alarms ────────────────────────────────────────────────────────────────────
// Archive session at midnight each day
chrome.alarms.create('daily-archive', {
  when: getNextMidnight(),
  periodInMinutes: 24 * 60
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'daily-archive') {
    await archiveCurrentSession();
    chrome.alarms.create('daily-archive', {
      when: getNextMidnight(),
      periodInMinutes: 24 * 60
    });
  }
});

function getNextMidnight() {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime();
}

// ── Save on suspend ───────────────────────────────────────────────────────────
chrome.runtime.onSuspend.addListener(async () => {
  await flushSessionToStorage();
});

// ── Init ──────────────────────────────────────────────────────────────────────
initState();
