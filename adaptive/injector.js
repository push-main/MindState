// MindState — Adaptive Response Injector
// Injected into the active tab when CLS exceeds threshold for 3+ minutes.
// Uses Shadow DOM to prevent style leakage into host page.

(async function () {
  // Prevent double injection
  if (document.getElementById('mindstate-adaptive-host')) return;

  // Read payload from storage
  const data = await chrome.storage.local.get('adaptive_payload');
  const payload = data.adaptive_payload;
  if (!payload) return;

  // Don't re-trigger if payload is stale (> 5 min old)
  if (Date.now() - payload.timestamp > 5 * 60 * 1000) return;

  const { type, cls } = payload;

  // ── Create shadow host ────────────────────────────────────────────────────
  const host = document.createElement('div');
  host.id = 'mindstate-adaptive-host';
  host.style.cssText = `
    position: fixed;
    z-index: 2147483647;
    pointer-events: none;
    top: 0; left: 0;
    width: 0; height: 0;
  `;
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'closed' });

  // ── Shared styles ─────────────────────────────────────────────────────────
  const baseStyles = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, sans-serif; }

    .ms-btn {
      padding: 7px 14px;
      border-radius: 6px;
      border: none;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
      transition: opacity 0.15s;
    }
    .ms-btn:hover { opacity: 0.85; }
    .ms-btn-primary { background: #E48312; color: white; }
    .ms-btn-ghost {
      background: transparent;
      color: rgba(255,255,255,0.6);
      border: 1px solid rgba(255,255,255,0.2);
    }
  `;

  function dismiss() {
    host.style.opacity = '0';
    host.style.transition = 'opacity 0.3s ease';
    setTimeout(() => host.remove(), 300);
  }

  function snooze() {
    chrome.runtime.sendMessage({ type: 'snooze' }).catch(() => {});
    dismiss();
  }

  // ── Type 1: Nudge card ────────────────────────────────────────────────────
  if (type === 'nudge') {
    host.style.pointerEvents = 'auto';
    host.style.bottom = '20px';
    host.style.right = '20px';
    host.style.top = 'auto';
    host.style.left = 'auto';
    host.style.width = 'auto';
    host.style.height = 'auto';

    const minutesOverloaded = 3; // we know it's been 3+ minutes

    shadow.innerHTML = `
      <style>
        ${baseStyles}
        .card {
          background: #1E293B;
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 12px;
          padding: 16px 18px;
          width: 280px;
          box-shadow: 0 20px 60px rgba(0,0,0,0.4);
          animation: slideIn 0.35s cubic-bezier(0.34,1.56,0.64,1) forwards;
          position: relative;
        }
        @keyframes slideIn {
          from { transform: translateY(20px); opacity: 0; }
          to   { transform: translateY(0);    opacity: 1; }
        }
        .close-btn {
          position: absolute;
          top: 10px; right: 12px;
          background: none; border: none;
          color: rgba(255,255,255,0.35);
          cursor: pointer; font-size: 16px; line-height: 1;
          padding: 2px;
        }
        .close-btn:hover { color: rgba(255,255,255,0.7); }
        .icon { font-size: 20px; margin-bottom: 6px; }
        .title {
          font-size: 14px; font-weight: 600;
          color: #F8FAFC; margin-bottom: 4px;
        }
        .subtitle {
          font-size: 12px; color: #94A3B8; margin-bottom: 12px;
        }
        .cls-row {
          display: flex; align-items: center; gap: 8px;
          margin-bottom: 14px;
        }
        .cls-label { font-size: 11px; color: #64748B; }
        .cls-bar-wrap {
          flex: 1; height: 4px; background: #334155; border-radius: 2px;
        }
        .cls-bar {
          height: 100%; border-radius: 2px;
          background: #DC2626; width: ${cls}%;
        }
        .cls-val { font-size: 12px; font-weight: 600; color: #DC2626; }
        .actions { display: flex; gap: 8px; }
      </style>
      <div class="card">
        <button class="close-btn" id="close-btn">×</button>
        <div class="icon">🧠</div>
        <div class="title">You've been scattered for ${minutesOverloaded}+ minutes</div>
        <div class="subtitle">A short break helps your brain reset and recover faster.</div>
        <div class="cls-row">
          <span class="cls-label">CLS</span>
          <div class="cls-bar-wrap"><div class="cls-bar"></div></div>
          <span class="cls-val">${cls}</span>
        </div>
        <div class="actions">
          <button class="ms-btn ms-btn-primary" id="break-btn">Take a break</button>
          <button class="ms-btn ms-btn-ghost" id="snooze-btn">Snooze 20m</button>
        </div>
      </div>
    `;

    shadow.getElementById('close-btn').addEventListener('click', dismiss);
    shadow.getElementById('break-btn').addEventListener('click', () => {
      // Open a simple breathing/break reminder page
      chrome.runtime.sendMessage({ type: 'snooze' }).catch(() => {});
      dismiss();
    });
    shadow.getElementById('snooze-btn').addEventListener('click', snooze);

    // Auto-dismiss after 30 seconds
    setTimeout(dismiss, 30000);

    // Escape key to dismiss
    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape') { dismiss(); document.removeEventListener('keydown', onEsc); }
    });
  }

  // ── Type 2: Page dim ──────────────────────────────────────────────────────
  else if (type === 'dim') {
    host.style.pointerEvents = 'auto';
    host.style.width = '100vw';
    host.style.height = '100vh';
    host.style.top = '0';
    host.style.left = '0';

    shadow.innerHTML = `
      <style>
        ${baseStyles}
        .overlay {
          position: fixed;
          inset: 0;
          background: rgba(0,0,0,0.3);
          backdrop-filter: blur(2px);
          -webkit-backdrop-filter: blur(2px);
          pointer-events: none;
          animation: fadeIn 1.5s ease forwards;
        }
        @keyframes fadeIn {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        .label {
          position: fixed;
          top: 16px; left: 50%;
          transform: translateX(-50%);
          background: rgba(15,23,42,0.9);
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 20px;
          padding: 8px 16px;
          display: flex; align-items: center; gap: 8px;
          pointer-events: auto;
          animation: slideDown 0.4s ease forwards;
        }
        @keyframes slideDown {
          from { transform: translateX(-50%) translateY(-10px); opacity: 0; }
          to   { transform: translateX(-50%) translateY(0); opacity: 1; }
        }
        .label span { font-size: 13px; color: #94A3B8; }
        .dismiss-btn {
          background: none; border: none;
          color: #64748B; cursor: pointer;
          font-size: 12px; padding: 2px 6px;
          border-radius: 4px;
          border: 1px solid rgba(255,255,255,0.1);
          pointer-events: auto;
        }
        .dismiss-btn:hover { color: #F8FAFC; }
      </style>
      <div class="overlay"></div>
      <div class="label">
        <span>🧠 Reduced intensity mode — CLS ${cls}</span>
        <button class="dismiss-btn" id="dismiss-btn">Dismiss</button>
      </div>
    `;

    shadow.getElementById('dismiss-btn').addEventListener('click', dismiss);

    // Auto-dismiss after 3 minutes
    setTimeout(dismiss, 3 * 60 * 1000);

    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape') { dismiss(); document.removeEventListener('keydown', onEsc); }
    });
  }

  // ── Type 3: Tab switch delay ──────────────────────────────────────────────
  else if (type === 'delay') {
    let countdown = 10;

    host.style.pointerEvents = 'auto';
    host.style.width = '100vw';
    host.style.height = '100vh';
    host.style.top = '0';
    host.style.left = '0';

    shadow.innerHTML = `
      <style>
        ${baseStyles}
        .overlay {
          position: fixed; inset: 0;
          background: rgba(0,0,0,0.6);
          display: flex; align-items: center; justify-content: center;
          animation: fadeIn 0.3s ease forwards;
        }
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
        .card {
          background: #1E293B;
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 16px;
          padding: 32px 40px;
          text-align: center;
          max-width: 340px;
        }
        .count {
          font-size: 64px; font-weight: 700;
          color: #E48312; line-height: 1;
          margin-bottom: 12px;
        }
        .msg {
          font-size: 15px; color: #94A3B8;
          margin-bottom: 20px; line-height: 1.5;
        }
        .cancel-btn {
          background: rgba(255,255,255,0.06);
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 8px;
          color: #94A3B8; font-size: 13px;
          padding: 8px 20px; cursor: pointer;
          transition: background 0.15s;
        }
        .cancel-btn:hover { background: rgba(255,255,255,0.1); color: #F8FAFC; }
      </style>
      <div class="overlay">
        <div class="card">
          <div class="count" id="count">10</div>
          <div class="msg">Switching too fast?<br>Give your brain a moment to reset.</div>
          <button class="cancel-btn" id="cancel-btn">Skip wait</button>
        </div>
      </div>
    `;

    shadow.getElementById('cancel-btn').addEventListener('click', dismiss);

    const countEl = shadow.getElementById('count');
    const timer = setInterval(() => {
      countdown--;
      if (countEl) countEl.textContent = countdown;
      if (countdown <= 0) {
        clearInterval(timer);
        dismiss();
      }
    }, 1000);
  }

})();
