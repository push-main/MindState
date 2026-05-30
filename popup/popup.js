// MindState — Popup Script
// Fetches state from background service worker and updates the UI every 2 seconds.

const ARC_LENGTH = 157; // stroke-dasharray value matching the SVG arc path

// ── DOM refs ──────────────────────────────────────────────────────────────────
const clsArc      = document.getElementById('cls-arc');
const clsNumber   = document.getElementById('cls-number');
const stateLabel  = document.getElementById('state-label');
const stateDot    = document.getElementById('state-dot');
const domainName  = document.getElementById('domain-name');
const drainBar    = document.getElementById('drain-bar');
const drainValue  = document.getElementById('drain-value');
const sessionTime = document.getElementById('session-time');
const focusedTime = document.getElementById('focused-time');
const focusedPct  = document.getElementById('focused-pct');
const calSlider   = document.getElementById('cal-slider');
const calLabel    = document.getElementById('cal-label');
const lastUpdate  = document.getElementById('last-update');
const tlxRow      = document.getElementById('tlx-row');
const mainContent = document.getElementById('main-content');
const coldStart   = document.getElementById('cold-start');
const unavailable = document.getElementById('unavailable');

// ── State ─────────────────────────────────────────────────────────────────────
let pollTimer = null;
let lastRating = null;
let lastTLXTime = null;
let lastTLXShownAt = 0;
let lastStatePromptAt = 0;
let lastStateKey = null;
let pendingTLXReason = 'periodic';
const TLX_PERIODIC_MS = 4 * 60 * 60 * 1000;
const TLX_STATE_COOLDOWN_MS = 45 * 60 * 1000;
const TLX_MIN_GAP_MS = 15 * 60 * 1000;

// ── CLS → arc offset ──────────────────────────────────────────────────────────
// CLS 0 = full dash offset (arc empty), CLS 100 = offset 0 (arc full)
function clsToOffset(cls) {
  return ARC_LENGTH - (cls / 100) * ARC_LENGTH;
}

// ── State colour ──────────────────────────────────────────────────────────────
const STATE_COLORS = {
  CALM:       '#16A34A',
  FOCUSED:    '#2563EB',
  SCATTERED:  '#D97706',
  OVERLOADED: '#DC2626',
};

function getStateColor(stateKey) {
  return STATE_COLORS[stateKey] || '#2563EB';
}

// ── Drain score → colour ──────────────────────────────────────────────────────
function drainColor(ads) {
  if (ads === null) return '#475569';
  if (ads < 20)  return '#16A34A';  // green
  if (ads < 50)  return '#D97706';  // amber
  return '#DC2626';                  // red
}

function drainLabel(ads) {
  if (ads === null) return '—';
  if (ads < 0)   return 'Calming';
  if (ads < 20)  return 'LOW';
  if (ads < 50)  return 'MEDIUM';
  return 'HIGH';
}

// ── Format duration ───────────────────────────────────────────────────────────
function formatDuration(ms) {
  if (!ms || ms < 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

// ── Render state ──────────────────────────────────────────────────────────────
function renderState(data) {
  if (!data || data.cls === undefined) {
    showColdStart();
    return;
  }

  showMain();

  const { cls, state, domain, ads, domainStat, sessionStart, totalEvents, calibrationOffset } = data;

  // Meter arc
  const color = getStateColor(state?.key);
  clsArc.style.stroke = color;
  clsArc.style.strokeDashoffset = clsToOffset(cls);
  clsNumber.textContent = totalEvents < 5 ? '--' : cls;
  clsNumber.style.fill = totalEvents < 5 ? '#64748B' : '#F8FAFC';

  // State label
  stateLabel.textContent = totalEvents < 5 ? 'Calibrating...' : (state?.label || '—');
  stateLabel.style.color = totalEvents < 5 ? '#64748B' : color;

  // Logo dot colour
  stateDot.style.background = color;

  // Domain
  domainName.textContent = domain || '—';

  // Drain badge
  const adsValue = ads;
  const adsNorm = adsValue !== null ? Math.min(100, Math.max(0, adsValue + 50)) : 0; // normalise ADS to 0-100 range for bar
  const dc = drainColor(adsValue);
  drainBar.style.width  = `${adsValue !== null ? adsNorm : 0}%`;
  drainBar.style.background = dc;
  drainValue.textContent = adsValue !== null ? drainLabel(adsValue) : '—';
  drainValue.style.color = dc;

  // Session stats
  const sessionMs = Date.now() - (sessionStart || Date.now());
  sessionTime.textContent = formatDuration(sessionMs);

  // Compute focused time from events count (rough: focused events × 2s)
  // A more accurate version would count events with state CALM or FOCUSED
  const focusedEvents = totalEvents * 0.6; // placeholder until we get state breakdown
  const focusedMs = focusedEvents * 2000;
  focusedTime.textContent = formatDuration(focusedMs);
  focusedPct.textContent = totalEvents > 0 ? `${Math.round((focusedEvents / totalEvents) * 100)}%` : '—';

  // Calibration slider
  calSlider.value = calibrationOffset ?? 0;
  updateCalLabel(calibrationOffset ?? 0);

  // Last update time
  lastUpdate.textContent = 'Updated just now';

  // NASA-TLX prompt — periodic + state-aware trigger
  checkShowTLX({ cls, state, totalEvents });
  lastStateKey = state?.key ?? lastStateKey;
}

// ── Show/hide states ──────────────────────────────────────────────────────────
function showMain() {
  mainContent.style.display = 'block';
  coldStart.style.display = 'none';
  unavailable.style.display = 'none';
}

function showColdStart() {
  mainContent.style.display = 'none';
  coldStart.style.display = 'block';
  unavailable.style.display = 'none';
}

function showUnavailable() {
  mainContent.style.display = 'none';
  coldStart.style.display = 'none';
  unavailable.style.display = 'block';
}

// ── Calibration ───────────────────────────────────────────────────────────────
function updateCalLabel(offset) {
  if (offset === 0) {
    calLabel.textContent = 'Default';
    calLabel.style.color = '#64748B';
  } else if (offset > 0) {
    calLabel.textContent = `+${offset} (more sensitive)`;
    calLabel.style.color = '#E48312';
  } else {
    calLabel.textContent = `${offset} (less sensitive)`;
    calLabel.style.color = '#E48312';
  }
}

function showTLX(reason) {
  tlxRow.style.display = 'block';
  pendingTLXReason = reason;
  const now = Date.now();
  lastTLXShownAt = now;
  if (reason === 'state_transition') {
    lastStatePromptAt = now;
  }
  chrome.storage.local.set({
    nasatlx_last_shown: now,
    nasatlx_last_reason: reason
  });
}

calSlider.addEventListener('input', () => {
  const offset = parseInt(calSlider.value);
  updateCalLabel(offset);
  chrome.runtime.sendMessage({ type: 'calibrate', offset }).catch(() => {});
});

// ── NASA-TLX ──────────────────────────────────────────────────────────────────
function checkShowTLX(data) {
  if (!data || data.totalEvents < 20) return;
  const now = Date.now();
  if (now - lastTLXShownAt < TLX_MIN_GAP_MS) return;

  const stateKey = data.state?.key ?? '';
  const inHighLoadState = stateKey === 'SCATTERED' || stateKey === 'OVERLOADED';
  const enteredHighLoad = inHighLoadState && lastStateKey && lastStateKey !== stateKey &&
    (lastStateKey === 'CALM' || lastStateKey === 'FOCUSED');

  if (enteredHighLoad && now - lastStatePromptAt > TLX_STATE_COOLDOWN_MS) {
    showTLX('state_transition');
    return;
  }

  if (now - lastTLXShownAt > TLX_PERIODIC_MS) {
    showTLX('periodic');
  }
}

document.querySelectorAll('.tlx-buttons button').forEach(btn => {
  btn.addEventListener('click', () => {
    const rating = parseInt(btn.dataset.rating);
    document.querySelectorAll('.tlx-buttons button').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    chrome.runtime.sendMessage({ type: 'nasaTLX', rating, reason: pendingTLXReason }).catch(() => {});
    setTimeout(() => { tlxRow.style.display = 'none'; }, 1000);
  });
});

// ── Snooze ────────────────────────────────────────────────────────────────────
document.getElementById('snooze-btn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'snooze' }, (res) => {
    if (res?.ok) {
      document.getElementById('snooze-btn').textContent = 'Snoozed ✓';
      document.getElementById('snooze-btn').style.color = '#16A34A';
      setTimeout(() => {
        document.getElementById('snooze-btn').textContent = 'Snooze 20m';
        document.getElementById('snooze-btn').style.color = '';
      }, 3000);
    }
  });
});

// ── Open dashboard ────────────────────────────────────────────────────────────
document.getElementById('open-dashboard').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

// ── Poll loop ─────────────────────────────────────────────────────────────────
function poll() {
  chrome.runtime.sendMessage({ type: 'getState' }, (response) => {
    if (chrome.runtime.lastError) {
      // Service worker sleeping — show cold start
      showColdStart();
      return;
    }
    renderState(response);
  });
}

// Check if current tab is a valid http page
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs[0];
  if (!tab || (!tab.url?.startsWith('http://') && !tab.url?.startsWith('https://'))) {
    showUnavailable();
    return;
  }
  // Start polling
  chrome.storage.local.get('nasatlx_last_shown', (data) => {
    lastTLXShownAt = data.nasatlx_last_shown ?? 0;
  });
  poll();
  pollTimer = setInterval(poll, 2000);
});

// Clean up on close
window.addEventListener('beforeunload', () => {
  if (pollTimer) clearInterval(pollTimer);
});
