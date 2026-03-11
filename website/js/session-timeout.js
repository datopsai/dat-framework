/**
 * Session Inactivity Timeout Module
 *
 * Tracks user activity across all dashboard tabs and auto-logs out
 * after a configurable period of inactivity. Shows a warning modal
 * with countdown before logout.
 *
 * Reads timeout setting from localStorage['dat_settings'].sessionTimeout
 * (managed by dashboard-settings page). Cross-tab aware via shared
 * localStorage key 'dat_last_activity'.
 */
(function () {
  'use strict';

  // ── Constants ──────────────────────────────────────────────────────
  var STORAGE_KEY_ACTIVITY = 'dat_last_activity';
  var STORAGE_KEY_SETTINGS = 'dat_settings';
  var STORAGE_KEY_AUTH     = 'dat_auth_token';

  /** Check if user is logged in (cookie-first, localStorage fallback). */
  function isUserLoggedIn() {
    // Check indicator cookie (httpOnly migration)
    var cookies = document.cookie.split(';');
    for (var i = 0; i < cookies.length; i++) {
      if (cookies[i].trim().indexOf('dat_logged_in=') === 0) return true;
    }
    // Fallback: localStorage (pre-migration)
    return !!localStorage.getItem(STORAGE_KEY_AUTH);
  }

  var WARNING_SECONDS       = 120;    // Show warning 2 min before logout
  var CHECK_INTERVAL_MS     = 15000;  // Check every 15 s
  var THROTTLE_MS           = 10000;  // Throttle activity writes to 10 s
  var DEFAULT_TIMEOUT_MIN   = 30;     // Fallback if no setting found

  // ── State ──────────────────────────────────────────────────────────
  var checkTimerId      = null;
  var countdownTimerId  = null;
  var lastThrottledUpdate = 0;
  var overlayEl         = null;
  var countdownEl       = null;
  var isWarningVisible  = false;
  var stylesInjected    = false;

  // ── Helpers ────────────────────────────────────────────────────────

  /** Read the user-configured timeout (minutes). Returns 0 for "Never". */
  function getTimeoutMinutes() {
    try {
      var settings = JSON.parse(localStorage.getItem(STORAGE_KEY_SETTINGS) || '{}');
      var val = parseInt(settings.sessionTimeout, 10);
      if (!isNaN(val) && val >= 0) return val;
    } catch (e) { /* ignore */ }
    return DEFAULT_TIMEOUT_MIN;
  }

  /** Read last-activity timestamp from localStorage. */
  function getLastActivity() {
    var ts = parseInt(localStorage.getItem(STORAGE_KEY_ACTIVITY), 10);
    return isNaN(ts) ? Date.now() : ts;
  }

  /** Format seconds as m:ss string. */
  function formatTime(sec) {
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  // ── Activity Recording ─────────────────────────────────────────────

  function recordActivity() {
    var now = Date.now();
    if (now - lastThrottledUpdate < THROTTLE_MS) return;
    lastThrottledUpdate = now;
    try {
      localStorage.setItem(STORAGE_KEY_ACTIVITY, String(now));
    } catch (e) { /* storage full – ignore */ }

    // If warning is visible and user interacts, dismiss it
    if (isWarningVisible) hideWarningModal();
  }

  /** Force-record (bypass throttle) – used by "Stay Logged In" button. */
  function forceRecordActivity() {
    lastThrottledUpdate = 0;
    recordActivity();
  }

  // ── Inactivity Check ──────────────────────────────────────────────

  function checkInactivity() {
    // Abort if user logged out in another tab
    if (!isUserLoggedIn()) {
      destroy();
      return;
    }

    var timeoutMin = getTimeoutMinutes();
    if (timeoutMin === 0) {
      // "Never" – ensure warning is hidden
      if (isWarningVisible) hideWarningModal();
      return;
    }

    var lastActivity = getLastActivity();
    var elapsedMs    = Date.now() - lastActivity;
    var timeoutMs    = timeoutMin * 60 * 1000;
    var warningMs    = timeoutMs - (WARNING_SECONDS * 1000);

    if (elapsedMs >= timeoutMs) {
      performLogout();
    } else if (elapsedMs >= warningMs && !isWarningVisible) {
      var remaining = Math.ceil((timeoutMs - elapsedMs) / 1000);
      showWarningModal(remaining);
    } else if (elapsedMs < warningMs && isWarningVisible) {
      // User became active in another tab
      hideWarningModal();
    }
  }

  // ── Warning Modal ─────────────────────────────────────────────────

  function showWarningModal(secondsLeft) {
    isWarningVisible = true;
    ensureModalDOM();
    overlayEl.style.display = 'flex';
    startCountdown(secondsLeft);
  }

  function hideWarningModal() {
    isWarningVisible = false;
    stopCountdown();
    if (overlayEl) overlayEl.style.display = 'none';
  }

  function startCountdown(seconds) {
    stopCountdown();
    updateCountdownDisplay(seconds);
    countdownTimerId = setInterval(function () {
      seconds--;
      if (seconds <= 0) {
        performLogout();
      } else {
        updateCountdownDisplay(seconds);
      }
    }, 1000);
  }

  function stopCountdown() {
    if (countdownTimerId) {
      clearInterval(countdownTimerId);
      countdownTimerId = null;
    }
  }

  function updateCountdownDisplay(sec) {
    if (!countdownEl) return;
    countdownEl.textContent = formatTime(sec);
    if (sec <= 30) {
      countdownEl.classList.add('critical');
    } else {
      countdownEl.classList.remove('critical');
    }
  }

  // ── Logout ────────────────────────────────────────────────────────

  function performLogout() {
    destroy();
    try { localStorage.removeItem(STORAGE_KEY_ACTIVITY); } catch (e) {}

    // Use existing global logout() from dashboard.js
    if (typeof window.logout === 'function') {
      window.logout();
    } else {
      // Fallback
      localStorage.removeItem(STORAGE_KEY_AUTH);
      localStorage.removeItem('dat_user');
      localStorage.removeItem('dat_org');
      localStorage.removeItem('dat_agents');
      document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
      window.location.replace('/pages/login.html');
    }
  }

  // ── DOM Creation ──────────────────────────────────────────────────

  function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;

    var css = [
      '.sto-overlay{position:fixed;inset:0;background:rgba(0,0,0,.75);display:flex;align-items:center;justify-content:center;z-index:10000;backdrop-filter:blur(4px);animation:stoFadeIn .3s ease}',
      '.sto-modal{background:var(--color-surface,#1e1e2a);border:1px solid var(--color-border,#2a2a3a);border-radius:var(--radius-xl,1rem);padding:2.5rem 2rem;max-width:400px;width:90%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.5)}',
      '.sto-icon{width:56px;height:56px;margin:0 auto 1.25rem;color:var(--color-warning,#f59e0b)}',
      '.sto-icon svg{width:100%;height:100%}',
      '.sto-modal h3{font-size:1.25rem;font-weight:600;color:var(--color-text,#fff);margin:0 0 .5rem}',
      '.sto-modal p{color:var(--color-text-secondary,#a0a0b0);font-size:.9375rem;margin:0 0 .5rem;line-height:1.5}',
      '.sto-countdown{font-size:2.75rem;font-weight:700;color:var(--color-warning,#f59e0b);font-family:var(--font-mono,"JetBrains Mono",monospace);margin:1rem 0;letter-spacing:.05em;transition:color .3s ease}',
      '.sto-countdown.critical{color:var(--color-error,#ef4444);animation:stoPulse 1s infinite}',
      '.sto-sub{font-size:.8125rem;color:var(--color-text-tertiary,#707080);margin:0 0 1.5rem}',
      '.sto-actions{display:flex;flex-direction:column;gap:.75rem}',
      '.sto-actions .btn{width:100%;justify-content:center}',
      '@keyframes stoFadeIn{from{opacity:0}to{opacity:1}}',
      '@keyframes stoPulse{0%,100%{opacity:1}50%{opacity:.5}}'
    ].join('\n');

    var style = document.createElement('style');
    style.id = 'session-timeout-styles';
    style.textContent = css;
    document.head.appendChild(style);
  }

  function ensureModalDOM() {
    if (overlayEl) return;

    injectStyles();

    overlayEl = document.createElement('div');
    overlayEl.id = 'session-timeout-overlay';
    overlayEl.className = 'sto-overlay';
    overlayEl.style.display = 'none';

    overlayEl.innerHTML = [
      '<div class="sto-modal">',
      '  <div class="sto-icon">',
      '    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">',
      '      <circle cx="12" cy="12" r="10"/>',
      '      <polyline points="12 6 12 12 16 14"/>',
      '    </svg>',
      '  </div>',
      '  <h3>Session Expiring</h3>',
      '  <p>Your session will expire due to inactivity in</p>',
      '  <div class="sto-countdown" id="sto-countdown">2:00</div>',
      '  <p class="sto-sub">Click below to stay logged in</p>',
      '  <div class="sto-actions">',
      '    <button class="btn btn-primary" id="sto-stay-btn">Stay Logged In</button>',
      '    <button class="btn btn-outline" id="sto-logout-btn">Log Out Now</button>',
      '  </div>',
      '</div>'
    ].join('\n');

    document.body.appendChild(overlayEl);

    countdownEl = document.getElementById('sto-countdown');

    document.getElementById('sto-stay-btn').addEventListener('click', function () {
      forceRecordActivity();
      hideWarningModal();
    });

    document.getElementById('sto-logout-btn').addEventListener('click', function () {
      performLogout();
    });

    // Prevent clicks on overlay from bubbling (don't dismiss on backdrop click)
    overlayEl.addEventListener('click', function (e) {
      if (e.target === overlayEl) e.stopPropagation();
    });
  }

  // ── Event Listeners ───────────────────────────────────────────────

  function onActivity()  { recordActivity(); }
  function onStorage(e) {
    if (e.key === STORAGE_KEY_ACTIVITY && isWarningVisible) {
      // Another tab recorded activity — check if warning should dismiss
      var ts = parseInt(e.newValue, 10);
      if (!isNaN(ts)) {
        var timeoutMin = getTimeoutMinutes();
        if (timeoutMin === 0) { hideWarningModal(); return; }
        var warningMs = (timeoutMin * 60 * 1000) - (WARNING_SECONDS * 1000);
        if (Date.now() - ts < warningMs) {
          hideWarningModal();
        }
      }
    }
    // Another tab logged out
    if (e.key === STORAGE_KEY_AUTH && e.newValue === null) {
      destroy();
      window.location.replace('/pages/login.html');
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────

  function init() {
    // Only run on dashboard pages when user is authenticated
    if (!isUserLoggedIn()) return;

    var timeoutMin = getTimeoutMinutes();
    var timeoutMs  = timeoutMin * 60 * 1000;

    // If activity is stale beyond the timeout, log out immediately
    if (timeoutMin > 0 && localStorage.getItem(STORAGE_KEY_ACTIVITY)) {
      var existing = getLastActivity();
      if (Date.now() - existing >= timeoutMs) {
        performLogout();
        return;
      }
    }

    // Seed last-activity only if missing
    if (!localStorage.getItem(STORAGE_KEY_ACTIVITY)) {
      localStorage.setItem(STORAGE_KEY_ACTIVITY, String(Date.now()));
    }

    // Activity listeners (throttled via recordActivity)
    document.addEventListener('mousedown', onActivity);
    document.addEventListener('keydown',   onActivity);
    document.addEventListener('scroll',    onActivity, { passive: true });
    document.addEventListener('touchstart', onActivity, { passive: true });

    // Cross-tab sync
    window.addEventListener('storage', onStorage);

    // Check when tab becomes visible (Chrome throttles setInterval on background tabs)
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) checkInactivity();
    });

    // Start periodic check
    checkTimerId = setInterval(checkInactivity, CHECK_INTERVAL_MS);

    // Run first check soon (but give page time to finish loading)
    setTimeout(checkInactivity, 3000);
  }

  function destroy() {
    if (checkTimerId)    { clearInterval(checkTimerId);    checkTimerId = null; }
    if (countdownTimerId){ clearInterval(countdownTimerId); countdownTimerId = null; }

    document.removeEventListener('mousedown',  onActivity);
    document.removeEventListener('keydown',    onActivity);
    document.removeEventListener('scroll',     onActivity);
    document.removeEventListener('touchstart', onActivity);
    window.removeEventListener('storage', onStorage);

    if (overlayEl && overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl);
      overlayEl = null;
      countdownEl = null;
    }
  }

  // ── Go ─────────────────────────────────────────────────────────────
  init();
})();
