// MindState — Content Script
// Passively collects 6 behavioral signals from the current page.
// NEVER reads page content, keystrokes text, or personal data.
// Sends a signal update to the background service worker every 2 seconds.

(function () {
  // Don't run on extension pages or chrome:// pages
  if (!window.location.protocol.startsWith('http')) return;

  const DOMAIN = window.location.hostname;
  const SEND_INTERVAL_MS = 2000;

  // ── Signal state ─────────────────────────────────────────────────────────
  let keystrokeTimestamps = [];       // last 15 keydown timestamps
  let lastActivityTime = Date.now();  // for idle detection
  let idleCheckTimer = null;

  let scrollEvents = [];              // { time, delta } for velocity calc
  let copyPasteCount = 0;             // count per interval
  let pageVisibleSince = Date.now();  // for time-on-page

  // ── Keystroke timing (NOT what keys — only when) ──────────────────────────
  document.addEventListener('keydown', () => {
    const now = Date.now();
    keystrokeTimestamps.push(now);
    if (keystrokeTimestamps.length > 15) keystrokeTimestamps.shift();
    lastActivityTime = now;
  }, { passive: true });

  // ── Scroll velocity ───────────────────────────────────────────────────────
  let lastScrollY = window.scrollY;
  let lastScrollTime = Date.now();

  document.addEventListener('scroll', () => {
    const now = Date.now();
    const delta = Math.abs(window.scrollY - lastScrollY);
    scrollEvents.push({ time: now, delta });
    // Keep only last 2 seconds of scroll events
    const cutoff = now - 2000;
    scrollEvents = scrollEvents.filter(e => e.time > cutoff);
    lastScrollY = window.scrollY;
    lastScrollTime = now;
    lastActivityTime = now;
  }, { passive: true });

  // ── Mouse movement (for idle detection only) ──────────────────────────────
  document.addEventListener('mousemove', () => {
    lastActivityTime = Date.now();
  }, { passive: true });

  // ── Copy / Paste frequency ────────────────────────────────────────────────
  document.addEventListener('copy',  () => { copyPasteCount++; lastActivityTime = Date.now(); });
  document.addEventListener('paste', () => { copyPasteCount++; lastActivityTime = Date.now(); });

  // ── Page visibility (for time-on-page per domain) ─────────────────────────
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pageVisibleSince = null;
    } else {
      pageVisibleSince = Date.now();
      lastActivityTime = Date.now();
    }
  });

  // ── SPA navigation detection ──────────────────────────────────────────────
  // Some apps change URL without reload (React, Vue, etc.)
  const _pushState = history.pushState.bind(history);
  history.pushState = function (...args) {
    _pushState(...args);
    window.dispatchEvent(new Event('locationchange'));
  };
  window.addEventListener('popstate', () => window.dispatchEvent(new Event('locationchange')));
  window.addEventListener('hashchange', () => window.dispatchEvent(new Event('locationchange')));
  window.addEventListener('locationchange', () => {
    // Notify background that domain/path changed (still same hostname in most SPAs)
    chrome.runtime.sendMessage({
      type: 'spaNavigation',
      domain: window.location.hostname,
      timestamp: Date.now()
    }).catch(() => {});
  });

  // ── Signal computation helpers ────────────────────────────────────────────
  function computeTypingWPM() {
    if (keystrokeTimestamps.length < 2) return 0;
    const n = keystrokeTimestamps.length;
    const spanMs = keystrokeTimestamps[n - 1] - keystrokeTimestamps[0];
    if (spanMs <= 0) return 0;
    // WPM: assume avg 5 chars per word
    const charsTyped = n - 1;
    const minutes = spanMs / 60000;
    return Math.round((charsTyped / 5) / minutes);
  }

  function computeTypingVariance() {
    if (keystrokeTimestamps.length < 3) return 0;
    const intervals = [];
    for (let i = 1; i < keystrokeTimestamps.length; i++) {
      intervals.push(keystrokeTimestamps[i] - keystrokeTimestamps[i - 1]);
    }
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / intervals.length;
    return Math.round(Math.sqrt(variance)); // standard deviation in ms
  }

  function computeScrollVelocity() {
    if (scrollEvents.length === 0) return 0;
    const now = Date.now();
    const recent = scrollEvents.filter(e => e.time > now - 2000);
    if (recent.length === 0) return 0;
    const totalDelta = recent.reduce((sum, e) => sum + e.delta, 0);
    return Math.round(totalDelta / 2); // px/sec average over 2s
  }

  function computeIdleDuration() {
    return Date.now() - lastActivityTime; // ms since last any interaction
  }

  function computeCopyPasteRate() {
    // Rate per minute — will be normalised over the interval
    const rate = copyPasteCount * (60000 / SEND_INTERVAL_MS);
    copyPasteCount = 0; // reset for next interval
    return parseFloat(rate.toFixed(2));
  }

  function computeTimeOnPage() {
    if (pageVisibleSince === null || document.hidden) return 0;
    return Date.now() - pageVisibleSince; // ms on this page this session
  }

  // ── Send signal update to background ─────────────────────────────────────
  function sendSignalUpdate() {
    const signals = {
      typingWPM:       computeTypingWPM(),
      typingVariance:  computeTypingVariance(),
      scrollVelocity:  computeScrollVelocity(),
      idleDuration:    computeIdleDuration(),
      copyPasteRate:   computeCopyPasteRate(),
      timeOnPage:      computeTimeOnPage()
    };

    chrome.runtime.sendMessage({
      type: 'signalUpdate',
      domain: DOMAIN,
      timestamp: Date.now(),
      signals
    }).catch(() => {
      // Service worker may be sleeping — silently ignore
    });
  }

  // Start sending every 2 seconds
  const intervalId = setInterval(sendSignalUpdate, SEND_INTERVAL_MS);

  // Clean up if extension is reloaded
  window.addEventListener('beforeunload', () => {
    clearInterval(intervalId);
  });

})();
