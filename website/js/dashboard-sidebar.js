/**
 * Dashboard Sidebar — Collapsible sections with localStorage persistence.
 * Loaded on all dashboard pages.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'dat_sidebar_sections';

  function getCollapsedState() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  function saveCollapsedState(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function getSectionName(titleEl) {
    // Get text content minus the chevron SVG
    return titleEl.textContent.trim();
  }

  function sectionHasActivePage(sectionEl) {
    return !!sectionEl.querySelector('.nav-item.active');
  }

  function initCollapsibleSidebar() {
    var sections = document.querySelectorAll('.nav-section');
    var state = getCollapsedState();

    sections.forEach(function (section) {
      var title = section.querySelector('.nav-section-title');
      if (!title) return;

      var name = getSectionName(title);

      // Auto-expand section containing active page, regardless of saved state
      if (sectionHasActivePage(section)) {
        section.classList.remove('collapsed');
        state[name] = false;
      } else if (state[name] === true) {
        section.classList.add('collapsed');
      }

      // Click handler
      title.addEventListener('click', function (e) {
        e.preventDefault();
        var isCollapsed = section.classList.toggle('collapsed');
        state[name] = isCollapsed;
        saveCollapsedState(state);
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCollapsibleSidebar);
  } else {
    initCollapsibleSidebar();
  }
})();
