// MindState — Dashboard Script
// Fetches all session data from service worker and renders:
// 1. Stat cards  2. CLS timeline  3. Drain leaderboard  4. Focus patterns

// ── Load data ─────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  chrome.runtime.sendMessage({ type: 'getDashboardData' }, (data) => {
    if (chrome.runtime.lastError || !data) {
      showEmpty('Could not connect to MindState. Try reloading.');
      return;
    }

    const { session, sessions_history, domainStats, nasaTLXRatings } = data;
    const events = session?.events ?? [];

    document.getElementById('loading').style.display = 'none';
    document.getElementById('dashboard-content').style.display = 'block';

    if (events.length < 5) {
      showEmpty('Not enough data yet. Browse for a few minutes and come back.');
      return;
    }

    renderStatCards(events, domainStats);
    renderTimeline(events);
    renderLeaderboard(domainStats);
    renderFocusPatterns(events, sessions_history);
    renderRecoveryPatterns(events, sessions_history);
    renderEmotionalCalibration(nasaTLXRatings ?? []);
  });
});

// ── Helpers ───────────────────────────────────────────────────────────────────
function formatDuration(ms) {
  if (!ms || ms <= 0) return '—';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function getCLSColor(cls) {
  if (cls <= 25)  return '#16A34A';
  if (cls <= 55)  return '#2563EB';
  if (cls <= 80)  return '#D97706';
  return '#DC2626';
}

function drainColor(ads) {
  if (ads < 15)  return '#16A34A';
  if (ads < 40)  return '#D97706';
  return '#DC2626';
}

function pearsonCorrelation(points) {
  if (!points || points.length < 2) return null;
  const n = points.length;
  const sumX = points.reduce((s, p) => s + p.x, 0);
  const sumY = points.reduce((s, p) => s + p.y, 0);
  const sumXY = points.reduce((s, p) => s + p.x * p.y, 0);
  const sumX2 = points.reduce((s, p) => s + p.x * p.x, 0);
  const sumY2 = points.reduce((s, p) => s + p.y * p.y, 0);
  const numerator = n * sumXY - sumX * sumY;
  const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
  if (!denominator || Number.isNaN(denominator)) return null;
  return numerator / denominator;
}

function ratingLabel(rating) {
  if (rating <= 2) return 'Light';
  if (rating <= 4) return 'Moderate';
  if (rating <= 5) return 'Heavy';
  return 'Very heavy';
}

function expectedCLSFromRating(rating) {
  return ((rating - 1) / 6) * 100;
}

const RECOVERY_ENTER_CLS = 70;
const RECOVERY_EXIT_CLS = 55;
const MIN_RECOVERY_EPISODE_MS = 60 * 1000;

function getAllEvents(sessionEvents, sessionsHistory) {
  return [
    ...sessionEvents,
    ...(sessionsHistory ?? []).flatMap(s => s.events ?? [])
  ].sort((a, b) => a.timestamp - b.timestamp);
}

function extractRecoveryEpisodes(events) {
  if (!events?.length) return [];

  const sorted = [...events].sort((a, b) => a.timestamp - b.timestamp);
  const episodes = [];
  let inEpisode = false;
  let startTime = null;
  let peakCLS = 0;
  let domainCounts = {};

  for (const e of sorted) {
    if (!inEpisode && e.cls >= RECOVERY_ENTER_CLS) {
      inEpisode = true;
      startTime = e.timestamp;
      peakCLS = e.cls;
      domainCounts = {};
    }

    if (!inEpisode) continue;

    peakCLS = Math.max(peakCLS, e.cls);
    if (e.domain) {
      domainCounts[e.domain] = (domainCounts[e.domain] || 0) + 1;
    }

    if (e.cls < RECOVERY_EXIT_CLS) {
      const durationMs = e.timestamp - startTime;
      if (durationMs >= MIN_RECOVERY_EPISODE_MS) {
        const primaryDomain = Object.entries(domainCounts)
          .sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown';
        episodes.push({
          startTime,
          endTime: e.timestamp,
          durationMs,
          peakCLS,
          primaryDomain: primaryDomain.replace(/^www\./, ''),
          hour: new Date(startTime).getHours()
        });
      }
      inEpisode = false;
      startTime = null;
    }
  }

  return episodes;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function avgByGroup(episodes, keyFn) {
  const groups = {};
  episodes.forEach(ep => {
    const key = keyFn(ep);
    if (!groups[key]) groups[key] = [];
    groups[key].push(ep.durationMs);
  });
  return Object.entries(groups)
    .map(([key, durations]) => ({
      key,
      count: durations.length,
      avgMs: durations.reduce((s, v) => s + v, 0) / durations.length
    }))
    .filter(g => g.count >= 2);
}

function showEmpty(msg) {
  document.getElementById('loading').style.display = 'none';
  const content = document.getElementById('dashboard-content');
  content.style.display = 'block';
  content.innerHTML = `
    <div class="empty">
      <div class="empty-icon">🧠</div>
      <h3>No data yet</h3>
      <p>${msg}</p>
    </div>`;
}

// ── Stat cards ────────────────────────────────────────────────────────────────
function renderStatCards(events, domainStats) {
  const sessionMs = events.length > 1
    ? events[events.length - 1].timestamp - events[0].timestamp
    : 0;

  const focusedEvents = events.filter(e => e.state === 'CALM' || e.state === 'FOCUSED');
  const focusedMs = focusedEvents.length * 2000;

  // Peak focus hour (hour with most focused events)
  const hourBuckets = {};
  focusedEvents.forEach(e => {
    const h = new Date(e.timestamp).getHours();
    hourBuckets[h] = (hourBuckets[h] || 0) + 1;
  });
  const peakHour = Object.entries(hourBuckets).sort((a, b) => b[1] - a[1])[0];
  const peakHourStr = peakHour
    ? `${peakHour[0].toString().padStart(2, '0')}:00`
    : '—';

  // Top drain site
  const topDrain = Object.entries(domainStats)
    .filter(([_, s]) => s.clsHistory?.length >= 3)
    .sort((a, b) => b[1].ads - a[1].ads)[0];
  const topDrainStr = topDrain ? topDrain[0].replace('www.', '') : '—';

  const recoveryEpisodes = extractRecoveryEpisodes(events);
  const avgRecovery = recoveryEpisodes.length > 0
    ? formatDuration(recoveryEpisodes.reduce((s, e) => s + e.durationMs, 0) / recoveryEpisodes.length)
    : '—';

  const cards = [
    { val: formatDuration(focusedMs),   lbl: 'Focused today' },
    { val: peakHourStr,                 lbl: 'Peak focus hour' },
    { val: topDrainStr,                 lbl: 'Top drain site' },
    { val: avgRecovery,                 lbl: 'Avg recovery time' },
  ];

  const grid = document.getElementById('stat-grid');
  grid.innerHTML = cards.map(c => `
    <div class="stat-card">
      <div class="stat-card-val">${c.val}</div>
      <div class="stat-card-lbl">${c.lbl}</div>
    </div>
  `).join('');
}

// ── Timeline chart ────────────────────────────────────────────────────────────
function renderTimeline(events) {
  // Sample to max 500 points for performance
  const step = Math.max(1, Math.floor(events.length / 500));
  const sampled = events.filter((_, i) => i % step === 0);

  const labels = sampled.map(e => {
    const d = new Date(e.timestamp);
    return `${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`;
  });

  const data = sampled.map(e => e.cls);
  const colors = sampled.map(e => getCLSColor(e.cls));

  // Domain change markers
  const domainChanges = [];
  let lastDomain = '';
  sampled.forEach((e, i) => {
    if (e.domain && e.domain !== lastDomain) {
      domainChanges.push({ index: i, domain: e.domain });
      lastDomain = e.domain;
    }
  });

  const ctx = document.getElementById('timeline-chart').getContext('2d');

  // State band plugin
  const stateBandPlugin = {
    id: 'stateBands',
    beforeDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      if (!chartArea) return;
      const bands = [
        { min: 0,  max: 25,  color: 'rgba(22,163,74,0.05)' },
        { min: 26, max: 55,  color: 'rgba(37,99,235,0.05)' },
        { min: 56, max: 80,  color: 'rgba(217,119,6,0.05)' },
        { min: 81, max: 100, color: 'rgba(220,38,38,0.06)' },
      ];
      bands.forEach(band => {
        const yTop    = scales.y.getPixelForValue(band.max);
        const yBottom = scales.y.getPixelForValue(band.min);
        ctx.fillStyle = band.color;
        ctx.fillRect(chartArea.left, yTop, chartArea.width, yBottom - yTop);
      });
    }
  };

  new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        data,
        borderColor: '#2563EB',
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: colors,
        tension: 0.4,
        fill: {
          target: 'origin',
          above: 'rgba(37,99,235,0.06)'
        }
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1E293B',
          titleColor: '#94A3B8',
          bodyColor: '#F8FAFC',
          borderColor: 'rgba(255,255,255,0.1)',
          borderWidth: 1,
          padding: 10,
          callbacks: {
            title: (items) => items[0].label,
            label: (item) => {
              const e = sampled[item.dataIndex];
              const stateLabels = { CALM: 'Calm', FOCUSED: 'Focused', SCATTERED: 'Scattered', OVERLOADED: 'Overloaded' };
              return [
                `CLS: ${item.raw}`,
                `State: ${stateLabels[e?.state] || '—'}`,
                e?.domain ? `Site: ${e.domain}` : ''
              ].filter(Boolean);
            }
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: '#94A3B8', font: { size: 11 },
            maxTicksLimit: 10,
            maxRotation: 0
          },
          grid: { color: 'rgba(0,0,0,0.04)' }
        },
        y: {
          min: 0, max: 100,
          ticks: {
            color: '#94A3B8', font: { size: 11 },
            callback: v => v
          },
          grid: { color: 'rgba(0,0,0,0.04)' }
        }
      }
    },
    plugins: [stateBandPlugin]
  });
}

// ── Drain leaderboard ─────────────────────────────────────────────────────────
function renderLeaderboard(domainStats) {
  const container = document.getElementById('leaderboard-container');

  // Filter domains with enough data, sort by ADS desc
  const ranked = Object.entries(domainStats)
    .filter(([_, s]) => s.clsHistory?.length >= 3)
    .sort((a, b) => b[1].ads - a[1].ads)
    .slice(0, 15);

  if (ranked.length === 0) {
    container.innerHTML = '<div class="empty" style="padding:32px"><p>Not enough visits yet. Drain scores appear after 3+ visits to a site.</p></div>';
    return;
  }

  const rows = ranked.map(([domain, stat], i) => {
    const ads = Math.round(stat.ads);
    const adsNorm = Math.min(100, Math.max(0, (ads + 50) * 1.0)); // normalize for bar
    const dc = drainColor(ads);
    const visits = stat.totalVisits ?? 0;
    const timeStr = formatDuration(stat.totalTimeMs ?? 0);
    const domainClean = domain.replace(/^www\./, '');

    // Trend: compare recent vs older history
    const history = stat.clsHistory ?? [];
    const half = Math.floor(history.length / 2);
    let trend = '→';
    let trendClass = 'trend-same';
    if (half > 0) {
      const recentAvg = history.slice(half).reduce((s, h) => s + h.delta, 0) / (history.length - half);
      const olderAvg  = history.slice(0, half).reduce((s, h) => s + h.delta, 0) / half;
      if (recentAvg > olderAvg + 3)  { trend = '↑'; trendClass = 'trend-up'; }
      if (recentAvg < olderAvg - 3)  { trend = '↓'; trendClass = 'trend-down'; }
    }

    return `
      <tr>
        <td class="rank-num">${i + 1}</td>
        <td><strong>${domainClean}</strong></td>
        <td>
          <div class="drain-cell">
            <div class="drain-fill-wrap">
              <div class="drain-fill" style="width:${Math.min(100, adsNorm)}%; background:${dc}"></div>
            </div>
            <span style="font-size:12px; font-weight:600; color:${dc}">${ads > 0 ? ads : '—'}</span>
          </div>
        </td>
        <td style="color:#64748B">${visits}</td>
        <td style="color:#64748B">${timeStr}</td>
        <td><span class="trend ${trendClass}">${trend}</span></td>
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <table class="leaderboard-table">
      <thead>
        <tr>
          <th>#</th>
          <th>Domain</th>
          <th>Drain Score</th>
          <th>Visits</th>
          <th>Time</th>
          <th>Trend</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

// ── Focus patterns ────────────────────────────────────────────────────────────
function renderFocusPatterns(events, sessions_history) {
  // Bucket all events (current + history) by hour of day
  const allEvents = [
    ...events,
    ...(sessions_history ?? []).flatMap(s => s.events ?? [])
  ];

  const hourData = Array(24).fill(null).map(() => ({ sum: 0, count: 0 }));
  allEvents.forEach(e => {
    const h = new Date(e.timestamp).getHours();
    hourData[h].sum += e.cls;
    hourData[h].count++;
  });

  const avgCLS = hourData.map(h => h.count > 0 ? Math.round(h.sum / h.count) : null);
  const colors = avgCLS.map(v => v === null ? '#E2E8F0' : getCLSColor(v));

  const ctx = document.getElementById('focus-chart').getContext('2d');
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: Array(24).fill(0).map((_, i) => `${i.toString().padStart(2,'0')}:00`),
      datasets: [{
        data: avgCLS.map(v => v ?? 0),
        backgroundColor: colors,
        borderRadius: 4,
        borderSkipped: false
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1E293B',
          titleColor: '#94A3B8',
          bodyColor: '#F8FAFC',
          callbacks: {
            label: (item) => item.raw > 0 ? `Avg CLS: ${item.raw}` : 'No data'
          }
        }
      },
      scales: {
        x: {
          ticks: { color: '#94A3B8', font: { size: 10 }, maxRotation: 45 },
          grid: { display: false }
        },
        y: {
          min: 0, max: 100,
          ticks: { color: '#94A3B8', font: { size: 11 } },
          grid: { color: 'rgba(0,0,0,0.04)' }
        }
      }
    }
  });
}

// ── Recovery patterns ───────────────────────────────────────────────────────────
function renderRecoveryPatterns(events, sessions_history) {
  const insightGrid = document.getElementById('recovery-insight-grid');
  const contextContainer = document.getElementById('recovery-context-container');
  const chartCanvas = document.getElementById('recovery-dist-chart');
  if (!insightGrid || !contextContainer || !chartCanvas) return;

  const allEvents = getAllEvents(events, sessions_history);
  const episodes = extractRecoveryEpisodes(allEvents);

  if (episodes.length < 2) {
    insightGrid.innerHTML = `
      <div class="insight-card"><div class="insight-card-k">Episodes</div><div class="insight-card-v">${episodes.length}</div><div class="insight-card-h">Need 2+ high-load recoveries (CLS 70+ then below 55).</div></div>
      <div class="insight-card"><div class="insight-card-k">Median recovery</div><div class="insight-card-v">—</div><div class="insight-card-h">Keep browsing to build recovery history.</div></div>
      <div class="insight-card"><div class="insight-card-k">Typical peak</div><div class="insight-card-v">—</div><div class="insight-card-h">—</div></div>
    `;
    contextContainer.innerHTML = '<div class="empty" style="padding:24px"><p>Recovery context appears after more high-load episodes.</p></div>';
    return;
  }

  const durations = episodes.map(e => e.durationMs);
  const medMs = median(durations);
  const avgMs = durations.reduce((s, v) => s + v, 0) / durations.length;
  const avgPeak = Math.round(episodes.reduce((s, e) => s + e.peakCLS, 0) / episodes.length);
  const incomplete = allEvents.length && allEvents[allEvents.length - 1].cls >= RECOVERY_ENTER_CLS;

  insightGrid.innerHTML = `
    <div class="insight-card">
      <div class="insight-card-k">Episodes tracked</div>
      <div class="insight-card-v">${episodes.length}</div>
      <div class="insight-card-h">High load (CLS 70+) back to calmer (&lt;55).</div>
    </div>
    <div class="insight-card">
      <div class="insight-card-k">Median recovery</div>
      <div class="insight-card-v">${formatDuration(medMs)}</div>
      <div class="insight-card-h">Avg ${formatDuration(avgMs)} across episodes.</div>
    </div>
    <div class="insight-card">
      <div class="insight-card-k">Typical peak</div>
      <div class="insight-card-v">${avgPeak}</div>
      <div class="insight-card-h">Average peak CLS during episodes${incomplete ? ' (one may still be active).' : '.'}</div>
    </div>
  `;

  const buckets = [
    { label: '<2m', maxMs: 2 * 60 * 1000 },
    { label: '2-5m', maxMs: 5 * 60 * 1000 },
    { label: '5-10m', maxMs: 10 * 60 * 1000 },
    { label: '10-20m', maxMs: 20 * 60 * 1000 },
    { label: '20m+', maxMs: Infinity }
  ];
  const counts = buckets.map((b, i) => {
    const minMs = i === 0 ? 0 : buckets[i - 1].maxMs;
    return episodes.filter(e => e.durationMs >= minMs && e.durationMs < b.maxMs).length;
  });

  new Chart(chartCanvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: buckets.map(b => b.label),
      datasets: [{
        data: counts,
        backgroundColor: ['#16A34A', '#2563EB', '#D97706', '#E48312', '#DC2626'],
        borderRadius: 4,
        borderSkipped: false
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1E293B',
          titleColor: '#94A3B8',
          bodyColor: '#F8FAFC',
          callbacks: {
            label: item => `${item.raw} episode${item.raw === 1 ? '' : 's'}`
          }
        }
      },
      scales: {
        x: {
          title: { display: true, text: 'Recovery duration', color: '#64748B', font: { size: 11 } },
          ticks: { color: '#94A3B8', font: { size: 11 } },
          grid: { display: false }
        },
        y: {
          beginAtZero: true,
          ticks: { stepSize: 1, color: '#94A3B8', font: { size: 11 } },
          grid: { color: 'rgba(0,0,0,0.04)' },
          title: { display: true, text: 'Episodes', color: '#64748B', font: { size: 11 } }
        }
      }
    }
  });

  const byDomain = avgByGroup(episodes, e => e.primaryDomain)
    .sort((a, b) => a.avgMs - b.avgMs);
  const byHour = avgByGroup(episodes, e => `${e.hour.toString().padStart(2, '0')}:00`)
    .sort((a, b) => a.avgMs - b.avgMs);

  const fastestDomains = byDomain.slice(0, 3);
  const slowestDomains = [...byDomain].sort((a, b) => b.avgMs - a.avgMs).slice(0, 3);
  const fastestHours = byHour.slice(0, 2);
  const slowestHours = [...byHour].sort((a, b) => b.avgMs - a.avgMs).slice(0, 2);

  const renderList = (title, items, className) => {
    if (!items.length) return '';
    return `
      <p style="font-size:11px; color:#94A3B8; text-transform:uppercase; letter-spacing:0.4px; margin:12px 0 6px;">${title}</p>
      <ul class="context-list">
        ${items.map(item => `
          <li class="${className}">
            <span class="ctx-name">${item.key}</span>
            <span class="ctx-val">${formatDuration(item.avgMs)} · ${item.count}×</span>
          </li>
        `).join('')}
      </ul>
    `;
  };

  contextContainer.innerHTML = `
    ${renderList('Fastest recovery (by site)', fastestDomains, 'context-fast')}
    ${renderList('Slowest recovery (by site)', slowestDomains, 'context-slow')}
    ${renderList('Best hours', fastestHours, 'context-fast')}
    ${renderList('Hardest hours', slowestHours, 'context-slow')}
  `;
}

// ── Emotional calibration ─────────────────────────────────────────────────────
function renderEmotionalCalibration(ratings) {
  const insightGrid = document.getElementById('emotion-insight-grid');
  const leaderboardContainer = document.getElementById('emotion-leaderboard-container');
  const chartCanvas = document.getElementById('emotion-rating-chart');
  if (!insightGrid || !leaderboardContainer || !chartCanvas) return;

  if (!ratings.length) {
    insightGrid.innerHTML = `
      <div class="insight-card"><div class="insight-card-k">Check-ins</div><div class="insight-card-v">0</div><div class="insight-card-h">Rate workload in popup to start emotional calibration.</div></div>
      <div class="insight-card"><div class="insight-card-k">CLS alignment</div><div class="insight-card-v">—</div><div class="insight-card-h">Need at least 2 ratings.</div></div>
      <div class="insight-card"><div class="insight-card-k">High-load share</div><div class="insight-card-v">—</div><div class="insight-card-h">No self-ratings yet.</div></div>
    `;
    leaderboardContainer.innerHTML = '<div class="empty" style="padding:32px"><p>No emotional check-ins yet.</p></div>';
    return;
  }

  const points = ratings
    .filter(r => Number.isFinite(r.rating) && Number.isFinite(r.cls))
    .map(r => ({
      x: r.rating,
      y: Number.isFinite(r.context?.avgCLS10m) ? r.context.avgCLS10m : r.cls,
      rawCLS: r.cls,
      reason: r.reason ?? 'manual'
    }));
  const correlation = pearsonCorrelation(points);
  const alignedHigh = points.filter(p => p.x >= 6 && p.y >= 70).length;
  const highCount = points.filter(p => p.x >= 6).length;
  const alignedPct = highCount > 0 ? Math.round((alignedHigh / highCount) * 100) : null;
  const calibrationMAE = points.length
    ? (points.reduce((sum, p) => sum + Math.abs(expectedCLSFromRating(p.x) - p.y), 0) / points.length)
    : null;
  const stateTriggeredCount = points.filter(p => p.reason === 'state_transition').length;
  const stateTriggeredPct = points.length
    ? Math.round((stateTriggeredCount / points.length) * 100)
    : 0;
  const avgRating = points.length
    ? (points.reduce((s, p) => s + p.x, 0) / points.length).toFixed(1)
    : '—';
  const avgCLS = points.length
    ? Math.round(points.reduce((s, p) => s + p.y, 0) / points.length)
    : '—';

  const corrText = correlation === null
    ? '—'
    : `${correlation >= 0 ? '+' : ''}${correlation.toFixed(2)}`;
  const corrHint = correlation === null
    ? 'Add more ratings to compute alignment.'
    : (Math.abs(correlation) >= 0.5
      ? 'Strong alignment between felt load and CLS.'
      : 'Moderate/weak alignment so far.');

  insightGrid.innerHTML = `
    <div class="insight-card">
      <div class="insight-card-k">Check-ins</div>
      <div class="insight-card-v">${points.length}</div>
      <div class="insight-card-h">Avg rating ${avgRating}/7, avg CLS ${avgCLS}</div>
    </div>
    <div class="insight-card">
      <div class="insight-card-k">CLS alignment</div>
      <div class="insight-card-v">${corrText}</div>
      <div class="insight-card-h">${corrHint}</div>
    </div>
    <div class="insight-card">
      <div class="insight-card-k">Calibration error</div>
      <div class="insight-card-v">${calibrationMAE === null ? '—' : Math.round(calibrationMAE)}</div>
      <div class="insight-card-h">Lower is better (distance from expected CLS).</div>
    </div>
    <div class="insight-card">
      <div class="insight-card-k">High-load share</div>
      <div class="insight-card-v">${alignedPct === null ? '—' : `${alignedPct}%`}</div>
      <div class="insight-card-h">Of 6-7 ratings where CLS was 70+.</div>
    </div>
    <div class="insight-card">
      <div class="insight-card-k">State-timed check-ins</div>
      <div class="insight-card-v">${stateTriggeredPct}%</div>
      <div class="insight-card-h">Triggered during rising scattered/overloaded states.</div>
    </div>
  `;

  const byRating = {};
  for (let r = 1; r <= 7; r++) byRating[r] = [];
  points.forEach(p => byRating[p.x]?.push(p.y));
  const ratingAverages = Array.from({ length: 7 }, (_, i) => {
    const score = i + 1;
    const values = byRating[score];
    if (!values || !values.length) return null;
    return Math.round(values.reduce((s, v) => s + v, 0) / values.length);
  });

  new Chart(chartCanvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: ['1', '2', '3', '4', '5', '6', '7'],
      datasets: [{
        label: 'Avg CLS',
        data: ratingAverages.map(v => v ?? 0),
        backgroundColor: ratingAverages.map(v => v === null ? '#E2E8F0' : getCLSColor(v)),
        borderRadius: 4,
        borderSkipped: false
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1E293B',
          titleColor: '#94A3B8',
          bodyColor: '#F8FAFC',
          callbacks: {
            title: items => `Self-rating ${items[0].label} (${ratingLabel(parseInt(items[0].label, 10))})`,
            label: item => {
              const idx = parseInt(item.label, 10) - 1;
              const value = ratingAverages[idx];
              if (value === null) return 'No data';
              return `Avg CLS: ${value}`;
            }
          }
        }
      },
      scales: {
        x: {
          title: { display: true, text: 'Self-rating (1-7)', color: '#64748B', font: { size: 11 } },
          ticks: { color: '#94A3B8', font: { size: 11 } },
          grid: { display: false }
        },
        y: {
          min: 0,
          max: 100,
          title: { display: true, text: 'Average CLS', color: '#64748B', font: { size: 11 } },
          ticks: { color: '#94A3B8', font: { size: 11 } },
          grid: { color: 'rgba(0,0,0,0.04)' }
        }
      }
    }
  });

  const domainRows = Object.entries(
    ratings.reduce((acc, r) => {
      const domain = (r.domain || 'unknown').replace(/^www\./, '');
      if (!acc[domain]) acc[domain] = { ratings: [], cls: [] };
      if (Number.isFinite(r.rating)) acc[domain].ratings.push(r.rating);
      if (Number.isFinite(r.cls)) acc[domain].cls.push(r.cls);
      return acc;
    }, {})
  )
    .map(([domain, val]) => {
      const count = val.ratings.length;
      const avgR = count ? val.ratings.reduce((s, v) => s + v, 0) / count : 0;
      const avgC = val.cls.length ? val.cls.reduce((s, v) => s + v, 0) / val.cls.length : 0;
      return { domain, count, avgRating: avgR, avgCLS: avgC };
    })
    .filter(r => r.count >= 2)
    .sort((a, b) => b.avgRating - a.avgRating)
    .slice(0, 10);

  if (!domainRows.length) {
    leaderboardContainer.innerHTML = '<div class="empty" style="padding:32px"><p>Need at least 2 ratings per site for emotional ranking.</p></div>';
    return;
  }

  leaderboardContainer.innerHTML = `
    <table class="leaderboard-table">
      <thead>
        <tr>
          <th>#</th>
          <th>Domain</th>
          <th>Avg rating</th>
          <th>Avg CLS</th>
          <th>Check-ins</th>
        </tr>
      </thead>
      <tbody>
        ${domainRows.map((row, i) => `
          <tr>
            <td class="rank-num">${i + 1}</td>
            <td><strong>${row.domain}</strong></td>
            <td style="color:#D97706; font-weight:600">${row.avgRating.toFixed(1)}/7</td>
            <td style="color:${getCLSColor(row.avgCLS)}; font-weight:600">${Math.round(row.avgCLS)}</td>
            <td style="color:#64748B">${row.count}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

// ── Export ────────────────────────────────────────────────────────────────────
document.getElementById('export-btn').addEventListener('click', () => {
  chrome.storage.local.get(
    ['session_current', 'sessions_history', 'domain_stats', 'nasatlx_ratings'],
    (data) => {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const date = new Date().toISOString().split('T')[0];
      const a = document.createElement('a');
      a.href = url;
      a.download = `mindstate_export_${date}.json`;
      a.click();
      URL.revokeObjectURL(url);
    }
  );
});
