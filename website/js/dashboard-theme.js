/**
 * Dashboard Theme Toggle
 * Manages dark/light theme switching with localStorage persistence.
 * Loaded on all dashboard pages.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'dat_theme';
  var LIGHT_CLASS = 'light-theme';

  function getSavedTheme() {
    return localStorage.getItem(STORAGE_KEY) || 'dark';
  }

  function applyTheme(theme) {
    if (theme === 'light') {
      document.documentElement.classList.add(LIGHT_CLASS);
    } else {
      document.documentElement.classList.remove(LIGHT_CLASS);
    }
    // Swap logo between dark/light variants
    swapLogos(theme);
  }

  function swapLogos(theme) {
    var logos = document.querySelectorAll('.logo-shield');
    logos.forEach(function (img) {
      if (theme === 'light') {
        img.src = img.src.replace('dat-logo-white.svg', 'dat-logo.svg');
      } else {
        img.src = img.src.replace('dat-logo.svg', 'dat-logo-white.svg');
      }
    });
  }

  function toggleTheme() {
    var current = document.documentElement.classList.contains(LIGHT_CLASS) ? 'light' : 'dark';
    var next = current === 'dark' ? 'light' : 'dark';
    localStorage.setItem(STORAGE_KEY, next);
    applyTheme(next);
    updateToggleIcon(next);
    // Sync with settings page dropdown if it exists
    var themeSelect = document.getElementById('theme');
    if (themeSelect) themeSelect.value = next;
    return next;
  }

  function updateToggleIcon(theme) {
    var btn = document.getElementById('themeToggleBtn');
    if (!btn) return;
    var svg = btn.querySelector('svg');
    if (!svg) return;
    if (theme === 'light') {
      // Moon icon — click to switch to dark
      svg.innerHTML = '<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>';
    } else {
      // Sun icon — click to switch to light
      svg.innerHTML = '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';
    }
  }

  // Apply theme immediately (runs before DOMContentLoaded)
  applyTheme(getSavedTheme());

  function initThemeToggle() {
    var btn = document.getElementById('themeToggleBtn');
    if (btn) {
      btn.addEventListener('click', toggleTheme);
      updateToggleIcon(getSavedTheme());
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initThemeToggle);
  } else {
    initThemeToggle();
  }

  // Expose for settings page integration
  window.DAT_THEME = { toggle: toggleTheme, apply: applyTheme, get: getSavedTheme };
})();
