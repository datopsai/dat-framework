/**
 * Dashboard Global Search — Client-side search across pages and cached agents.
 * Loaded on all dashboard pages.
 */
(function () {
  'use strict';

  var PAGE_INDEX = [
    { name: 'Dashboard',        section: 'Overview',  href: '/pages/dashboard' },
    { name: 'Analytics',        section: 'Overview',  href: '/pages/dashboard-analytics' },
    { name: 'My Agents',        section: 'Agents',    href: '/pages/dashboard-agents' },
    { name: 'Register Agent',   section: 'Agents',    href: '/pages/dashboard-register' },
    { name: 'Investigations',   section: 'Agents',    href: '/pages/dashboard-investigations' },
    { name: 'Agent Framework',  section: 'Agents',    href: '/pages/dashboard-agent' },
    { name: 'API Keys',         section: 'Developer', href: '/pages/dashboard-keys' },
    { name: 'Webhooks',         section: 'Developer', href: '/pages/dashboard-webhooks' },
    { name: 'Audit Logs',       section: 'Developer', href: '/pages/dashboard-audit' },
    { name: 'Security Events',  section: 'Developer', href: '/pages/dashboard-security' },
    { name: 'Credentials',      section: 'Developer', href: '/pages/dashboard-credentials' },
    { name: 'ERC-8004 Bridge',  section: 'Developer', href: '/pages/dashboard-bridge' },
    { name: 'Profile',          section: 'Account',   href: '/pages/dashboard-profile' },
    { name: 'Settings',         section: 'Account',   href: '/pages/dashboard-settings' },
  ];

  var debounceTimer = null;
  var activeIndex = -1;
  var currentResults = [];

  function getCachedAgents() {
    try {
      var stored = localStorage.getItem('dat_agents');
      return stored ? JSON.parse(stored) : [];
    } catch (e) {
      return [];
    }
  }

  function search(query) {
    if (!query || query.length < 1) return [];

    var q = query.toLowerCase();
    var results = [];

    // Search pages
    PAGE_INDEX.forEach(function (page) {
      if (page.name.toLowerCase().indexOf(q) !== -1 ||
          page.section.toLowerCase().indexOf(q) !== -1) {
        results.push({
          type: 'page',
          text: page.name,
          section: page.section,
          href: page.href
        });
      }
    });

    // Search cached agents
    var agents = getCachedAgents();
    agents.forEach(function (agent) {
      if (!agent.did) return;
      var nameMatch = agent.name && agent.name.toLowerCase().indexOf(q) !== -1;
      var didMatch = agent.did.toLowerCase().indexOf(q) !== -1;
      if (nameMatch || didMatch) {
        results.push({
          type: 'agent',
          text: agent.name || agent.did,
          section: 'Agent',
          href: '/pages/dashboard-agents?did=' + encodeURIComponent(agent.did)
        });
      }
    });

    return results.slice(0, 10);
  }

  function renderResults(results, container) {
    container.innerHTML = '';
    currentResults = results;
    activeIndex = -1;

    if (results.length === 0) {
      container.innerHTML = '<div class="search-no-results">No results found</div>';
      container.classList.add('visible');
      return;
    }

    results.forEach(function (result, i) {
      var item = document.createElement('a');
      item.className = 'search-result-item';
      item.href = result.href;
      item.dataset.index = i;

      var icon = document.createElement('span');
      icon.className = 'search-result-icon';
      if (result.type === 'agent') {
        icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
      } else {
        icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg>';
      }
      item.appendChild(icon);

      var text = document.createElement('span');
      text.className = 'search-result-text';
      text.textContent = result.text;
      item.appendChild(text);

      var section = document.createElement('span');
      section.className = 'search-result-section';
      section.textContent = result.section;
      item.appendChild(section);

      container.appendChild(item);
    });

    container.classList.add('visible');
  }

  function updateActiveResult(container) {
    var items = container.querySelectorAll('.search-result-item');
    items.forEach(function (item, i) {
      if (i === activeIndex) {
        item.classList.add('active');
        item.scrollIntoView({ block: 'nearest' });
      } else {
        item.classList.remove('active');
      }
    });
  }

  function initGlobalSearch() {
    var input = document.getElementById('globalSearchInput');
    var results = document.getElementById('globalSearchResults');
    var shortcutHint = document.getElementById('searchShortcutHint');

    if (!input || !results) return;

    // Detect platform for shortcut hint
    if (shortcutHint) {
      var isMac = navigator.platform.indexOf('Mac') !== -1;
      shortcutHint.textContent = isMac ? '\u2318K' : 'Ctrl+K';
    }

    // Debounced input handler
    input.addEventListener('input', function () {
      clearTimeout(debounceTimer);
      var val = input.value.trim();
      if (val.length === 0) {
        results.classList.remove('visible');
        results.innerHTML = '';
        currentResults = [];
        return;
      }
      debounceTimer = setTimeout(function () {
        var matches = search(val);
        renderResults(matches, results);
      }, 200);
    });

    // Keyboard navigation
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (activeIndex < currentResults.length - 1) {
          activeIndex++;
          updateActiveResult(results);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (activeIndex > 0) {
          activeIndex--;
          updateActiveResult(results);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (activeIndex >= 0 && currentResults[activeIndex]) {
          window.location.href = currentResults[activeIndex].href;
        }
      } else if (e.key === 'Escape') {
        input.blur();
        results.classList.remove('visible');
      }
    });

    // Close dropdown when clicking outside
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.global-search')) {
        results.classList.remove('visible');
      }
    });

    // Reopen on focus if there's text
    input.addEventListener('focus', function () {
      if (input.value.trim().length > 0) {
        var matches = search(input.value.trim());
        renderResults(matches, results);
      }
    });

    // Cmd/Ctrl+K shortcut
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initGlobalSearch);
  } else {
    initGlobalSearch();
  }
})();
