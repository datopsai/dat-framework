/**
 * Auth Guard — Immediate authentication check for page access control.
 *
 * Include this script in <head> of every page that needs auth protection.
 * Must load BEFORE any other scripts so unauthenticated users are
 * redirected before the page renders.
 *
 * Behaviour:
 *   Dashboard pages → redirect to login if not authenticated
 *   Login/Signup    → validate token with backend before redirecting to dashboard
 *   Verify-email    → redirect to signup if no pending verification
 */
(function () {
  'use strict';

  // Apply saved theme immediately to prevent flash of wrong theme
  var _savedTheme = localStorage.getItem('dat_theme');
  if (_savedTheme === 'light') {
    document.documentElement.classList.add('light-theme');
    // Swap logos to light variant after DOM ready
    document.addEventListener('DOMContentLoaded', function () {
      document.querySelectorAll('.logo-shield').forEach(function (img) {
        img.src = img.src.replace('dat-logo-white.svg', 'dat-logo.svg');
      });
    });
  }

  var path = window.location.pathname.toLowerCase();

  /**
   * Check if the user has an active auth indicator (local check only).
   * Checks cookie first (httpOnly migration), falls back to localStorage.
   */
  function hasAuthIndicator() {
    // Check indicator cookie (set after httpOnly migration)
    var cookies = document.cookie.split(';');
    for (var i = 0; i < cookies.length; i++) {
      if (cookies[i].trim().indexOf('dat_logged_in=') === 0) return true;
    }
    // Fallback: check localStorage (pre-migration)
    return !!localStorage.getItem('dat_auth_token');
  }

  /**
   * Clear all stale auth data (token expired or invalid).
   */
  function clearStaleAuth() {
    localStorage.removeItem('dat_auth_token');
    localStorage.removeItem('dat_user');
    localStorage.removeItem('dat_org');
    localStorage.removeItem('dat_agents');
    document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  }

  /**
   * Validate the auth token with the backend.
   * Makes a lightweight GET /api/v1/auth/me call.
   * Calls back with true if valid, false if expired/invalid.
   */
  function validateTokenAsync(callback) {
    var token = localStorage.getItem('dat_auth_token');
    if (!token) {
      callback(false);
      return;
    }

    var xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/v1/auth/me', true);
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.timeout = 5000;
    xhr.onload = function () {
      if (xhr.status === 200) {
        callback(true);
      } else {
        // Token is invalid/expired — clear stale data
        clearStaleAuth();
        callback(false);
      }
    };
    xhr.onerror = function () {
      // Network error — don't clear auth, let the page render normally
      callback(false);
    };
    xhr.ontimeout = function () {
      callback(false);
    };
    xhr.send();
  }

  // ── Dashboard pages: require auth ──────────────────────────────────
  if (path.indexOf('dashboard') !== -1) {
    if (!hasAuthIndicator()) {
      window.location.replace('/pages/login.html');
      return;
    }
    // Check if user account is pending approval
    try {
      var pendingCheck = JSON.parse(localStorage.getItem('dat_user') || 'null');
      if (pendingCheck && pendingCheck.accountStatus === 'pending') {
        window.location.replace('/pages/pending-approval.html');
        return;
      }
    } catch (e) { /* ignore */ }
    // Hide role-restricted elements for non-privileged users
    try {
      var userData = JSON.parse(localStorage.getItem('dat_user') || 'null');
      var userRole = (userData && userData.role) || 'viewer';

      // Platform admin: only the platform org sees platform-wide features
      var PLATFORM_ORG_DID = 'did:dat:testnet:org_example_00000000';
      var orgData = JSON.parse(localStorage.getItem('dat_org') || 'null');
      var isPlatformAdmin = userRole === 'admin' && orgData && orgData.did === PLATFORM_ORG_DID;

      // Platform-admin: visible only to platform org admins
      if (!isPlatformAdmin) {
        var platformItems = document.querySelectorAll('[data-platform-admin]');
        for (var p = 0; p < platformItems.length; p++) {
          platformItems[p].style.display = 'none';
        }
        // If current page is platform-admin-only, redirect to dashboard home
        if (document.documentElement.hasAttribute('data-platform-page')) {
          window.location.replace('/pages/dashboard.html');
          return;
        }
      }

      // Admin-only: visible only to admins (any org)
      if (userRole !== 'admin') {
        var adminNavItems = document.querySelectorAll('[data-admin-only]');
        for (var j = 0; j < adminNavItems.length; j++) {
          adminNavItems[j].style.display = 'none';
        }
        // If current page is admin-only, redirect to dashboard home
        if (document.documentElement.hasAttribute('data-admin-page')) {
          window.location.replace('/pages/dashboard.html');
          return;
        }
      }

      // Member-page: members + admins allowed, viewers redirected
      if (userRole === 'viewer') {
        if (document.documentElement.hasAttribute('data-member-page')) {
          window.location.replace('/pages/dashboard.html');
          return;
        }
      }

      // Member-only: visible to members and admins, hidden from viewers
      if (userRole === 'viewer') {
        var memberItems = document.querySelectorAll('[data-member-only]');
        for (var k = 0; k < memberItems.length; k++) {
          memberItems[k].style.display = 'none';
        }
      }

      // Permission-based element visibility
      var userPermissions = (userData && userData.permissions) || [];
      var hasWildcard = userPermissions.indexOf('*') !== -1;
      var permItems = document.querySelectorAll('[data-require-permission]');
      for (var m = 0; m < permItems.length; m++) {
        var required = permItems[m].getAttribute('data-require-permission');
        if (!hasWildcard && userPermissions.indexOf(required) === -1) {
          permItems[m].style.display = 'none';
        }
      }
    } catch (e) { /* ignore parse errors */ }

    // Handle back-forward cache (bfcache) restoration
    window.addEventListener('pageshow', function (event) {
      if (event.persisted || (window.performance && window.performance.navigation.type === 2)) {
        if (!hasAuthIndicator()) {
          window.location.replace('/pages/login.html');
        }
      }
    });
    return;
  }

  // ── Login page: validate token before redirecting to dashboard ──────
  if (path.indexOf('login') !== -1) {
    if (hasAuthIndicator()) {
      // Don't redirect immediately — validate the token first
      validateTokenAsync(function (isValid) {
        if (isValid) {
          window.location.replace('/pages/dashboard.html');
        }
        // If invalid, stale data was already cleared — login page renders normally
      });
    }
    return;
  }

  // ── Signup page: validate token before redirecting to dashboard ─────
  if (path.indexOf('signup') !== -1) {
    if (hasAuthIndicator()) {
      validateTokenAsync(function (isValid) {
        if (isValid) {
          window.location.replace('/pages/dashboard.html');
        }
      });
    }
    return;
  }

  // ── Pending-approval page: allow without auth ──────────────────────
  if (path.indexOf('pending-approval') !== -1) {
    return;
  }

  // ── Verify-email page: guard against invalid access ────────────────
  if (path.indexOf('verify-email') !== -1) {
    if (hasAuthIndicator()) {
      validateTokenAsync(function (isValid) {
        if (isValid) {
          window.location.replace('/pages/dashboard.html');
        }
      });
      return;
    }
    if (!sessionStorage.getItem('dat_pending_email')) {
      var urlParams = new URLSearchParams(window.location.search);
      if (!urlParams.get('token')) {
        window.location.replace('/pages/signup.html');
      }
    }
  }
})();
