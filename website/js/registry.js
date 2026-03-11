// ============================================================================
// DAT Trust Registry — Public Agent Registry JavaScript
// ============================================================================

(function () {
  'use strict';

  const API_BASE = '/api/v1/registry';
  let currentSort = 'trustScore';
  let currentOffset = 0;
  const PAGE_SIZE = 50;

  // ========================================================================
  // Init
  // ========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    loadOverview();
    loadAgents();
    loadRising();
    initSortTabs();

    // Deep-link: ?agent=did:dat:... auto-opens modal
    const params = new URLSearchParams(window.location.search);
    const deepLinkAgent = params.get('agent');
    if (deepLinkAgent) viewAgent(deepLinkAgent);
  });

  // ========================================================================
  // Sort Tabs
  // ========================================================================
  function initSortTabs() {
    const tabs = document.getElementById('sortTabs');
    if (!tabs) return;
    tabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.sort-tab');
      if (!tab) return;
      tabs.querySelectorAll('.sort-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentSort = tab.dataset.sort;
      currentOffset = 0;
      loadAgents();
    });
  }

  // ========================================================================
  // Load Overview Stats
  // ========================================================================
  async function loadOverview() {
    try {
      const res = await fetch(`${API_BASE}`);
      if (!res.ok) return;
      const data = await res.json();

      setText('statTotalAgents', data.platform.totalAgents);
      setText('statAvgTrust', data.platform.avgTrustScore.toFixed(1));
      setText('statHighest', data.platform.highestTrust.toFixed(1));
    } catch (err) {
      console.error('Failed to load overview:', err);
    }
  }

  // ========================================================================
  // Load Agent List
  // ========================================================================
  async function loadAgents() {
    try {
      const res = await fetch(`${API_BASE}/agents?sort=${currentSort}&limit=${PAGE_SIZE}&offset=${currentOffset}`);
      if (!res.ok) return;
      const data = await res.json();

      renderAgentTable(data.agents);
      renderPagination(data.pagination);

      const countEl = document.getElementById('registryCount');
      if (countEl) countEl.textContent = `${data.pagination.total} agents`;
    } catch (err) {
      console.error('Failed to load agents:', err);
      const body = document.getElementById('registryBody');
      if (body) body.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--color-text-secondary)">Failed to load agents</td></tr>';
    }
  }

  // ========================================================================
  // Render Agent Table
  // ========================================================================
  function renderAgentTable(agents) {
    const body = document.getElementById('registryBody');
    if (!body) return;

    if (!agents.length) {
      body.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--color-text-secondary)">No agents found</td></tr>';
      return;
    }

    body.innerHTML = agents.map(agent => {
      const rankClass = agent.rank <= 3 ? ` top-${agent.rank}` : '';
      const color = scoreColor(agent.trustScore);
      const shortDid = formatDid(agent.agentDid);
      const p = agent.pillars;

      // Pillar mini bars (5 bars)
      const pillarBars = [
        { val: p.reliability, color: '#6366f1' },
        { val: p.performance, color: '#8b5cf6' },
        { val: p.compliance, color: '#22d3ee' },
        { val: p.security, color: '#22c55e' },
        { val: p.reportingFidelity, color: '#f59e0b' },
      ].map(pb => `<div class="pillar-bar" style="height:${Math.max(3, pb.val / 100 * 20)}px;background:${pb.color}" title="${pb.val.toFixed(1)}"></div>`).join('');

      // Badges
      const badgeHtml = agent.badges.slice(0, 2).map(b =>
        `<span class="badge-pill ${b.tier}">${b.name}</span>`
      ).join('');

      return `<tr onclick="viewAgent('${agent.agentDid}')">
        <td class="agent-rank${rankClass}">${agent.rank}</td>
        <td><span class="agent-did">${shortDid}</span></td>
        <td>
          <div class="trust-score-cell">
            <span class="trust-value" style="color:${color}">${agent.trustScore.toFixed(1)}</span>
            <div class="trust-bar-bg">
              <div class="trust-bar-fill" style="width:${agent.trustScore}%;background:${color}"></div>
            </div>
          </div>
        </td>
        <td><div class="pillar-mini">${pillarBars}</div></td>
        <td><div class="badge-pills">${badgeHtml || '<span style="color:var(--color-text-secondary);font-size:0.75rem">--</span>'}</div></td>
        <td><span class="activity-dot ${agent.activityTier}"></span>${capitalize(agent.activityTier)}</td>
      </tr>`;
    }).join('');
  }

  // ========================================================================
  // Render Pagination
  // ========================================================================
  function renderPagination(pag) {
    const el = document.getElementById('pagination');
    if (!el) return;

    const totalPages = Math.ceil(pag.total / pag.limit);
    const currentPage = Math.floor(pag.offset / pag.limit) + 1;

    if (totalPages <= 1) { el.innerHTML = ''; return; }

    let html = '';
    html += `<button class="page-btn" ${currentPage === 1 ? 'disabled' : ''} onclick="goPage(${currentPage - 1})">Prev</button>`;

    for (let i = 1; i <= Math.min(totalPages, 7); i++) {
      html += `<button class="page-btn${i === currentPage ? ' active' : ''}" onclick="goPage(${i})">${i}</button>`;
    }

    if (totalPages > 7) {
      html += `<button class="page-btn" disabled>...</button>`;
      html += `<button class="page-btn${totalPages === currentPage ? ' active' : ''}" onclick="goPage(${totalPages})">${totalPages}</button>`;
    }

    html += `<button class="page-btn" ${currentPage === totalPages ? 'disabled' : ''} onclick="goPage(${currentPage + 1})">Next</button>`;
    el.innerHTML = html;
  }

  // ========================================================================
  // Load Rising Agents
  // ========================================================================
  async function loadRising() {
    try {
      const res = await fetch(`${API_BASE}/rising?limit=8`);
      if (!res.ok) return;
      const data = await res.json();

      const el = document.getElementById('risingList');
      if (!el) return;

      if (!data.rising.length) {
        el.innerHTML = '<div style="padding:0.5rem 0;text-align:center;color:var(--color-text-secondary);font-size:0.85rem">No rising agents this week</div>';
        return;
      }

      el.innerHTML = data.rising.map(r => `
        <div class="rising-item" onclick="viewAgent('${r.agentDid}')" style="cursor:pointer">
          <div>
            <div class="rising-did">${formatDid(r.agentDid)}</div>
            <div class="rising-score">${r.currentScore.toFixed(1)}</div>
          </div>
          <div class="rising-change">+${r.improvement.toFixed(1)}</div>
        </div>
      `).join('');
    } catch (err) {
      console.error('Failed to load rising:', err);
    }
  }

  // ========================================================================
  // Agent Detail Modal
  // ========================================================================
  async function viewAgent(agentDid) {
    const overlay = document.getElementById('agentModal');
    const content = document.getElementById('modalContent');
    const title = document.getElementById('modalTitle');
    if (!overlay || !content) return;

    overlay.classList.add('active');
    content.innerHTML = '<p style="text-align:center;color:var(--color-text-secondary);padding:2rem">Loading agent details...</p>';
    const agentLabel = agentDid.split(':').pop() || agentDid;
    if (title) title.textContent = agentLabel;

    // Update URL for shareable deep-link
    history.replaceState(null, '', `?agent=${encodeURIComponent(agentDid)}`);

    try {
      const res = await fetch(`${API_BASE}/agents/${encodeURIComponent(agentDid)}`);
      if (!res.ok) throw new Error('Failed to load');
      const agent = await res.json();

      const color = scoreColor(agent.trustScore);
      const p = agent.pillars;

      // Pillar rows
      const pillarRows = [
        { label: 'Reliability', val: p.reliability, color: '#6366f1' },
        { label: 'Performance', val: p.performance, color: '#8b5cf6' },
        { label: 'Compliance', val: p.compliance, color: '#22d3ee' },
        { label: 'Security', val: p.security, color: '#22c55e' },
        { label: 'Report Fidelity', val: p.reportingFidelity, color: '#f59e0b' },
      ].map(pr => `
        <div class="pillar-row">
          <span class="pillar-label">${pr.label}</span>
          <div class="pillar-bar-bg">
            <div class="pillar-bar-fill" style="width:${pr.val}%;background:${pr.color}"></div>
          </div>
          <span class="pillar-val" style="color:${pr.color}">${pr.val.toFixed(1)}</span>
        </div>
      `).join('');

      // History sparkline
      let sparklineHtml = '';
      if (agent.history && agent.history.length > 0) {
        const maxScore = Math.max(...agent.history.map(h => h.trustScore), 1);
        sparklineHtml = `
          <div class="modal-history">
            <h4>7-Day Trust Trend</h4>
            <div class="sparkline-container">
              ${agent.history.map(h => {
                const height = (h.trustScore / maxScore) * 50;
                const day = new Date(h.date).toLocaleDateString('en-US', { weekday: 'short' });
                return `<div class="sparkline-bar" style="height:${Math.max(4, height)}px" title="${day}: ${h.trustScore.toFixed(1)}"></div>`;
              }).join('')}
            </div>
          </div>`;
      }

      // Badges
      const badgesHtml = agent.badges.length > 0
        ? `<div style="margin-bottom:1rem">${agent.badges.map(b => `<span class="badge-pill ${b.tier}" style="margin:0.15rem">${b.name}</span>`).join('')}</div>`
        : '';

      content.innerHTML = `
        <div class="modal-trust-score">
          <div class="modal-trust-value" style="color:${color}">${agent.trustScore.toFixed(1)}</div>
          <div class="modal-trust-label">Trust Score</div>
          <div class="modal-rank-badge">Rank #${agent.rank} of ${agent.totalAgents} &middot; Top ${agent.percentile.toFixed(0)}%</div>
        </div>

        ${badgesHtml}

        <div class="pillar-list">${pillarRows}</div>

        <div class="modal-stats-grid">
          <div class="modal-stat-item">
            <div class="ms-value">${agent.stats.totalInteractions.toLocaleString()}</div>
            <div class="ms-label">Total Interactions</div>
          </div>
          <div class="modal-stat-item">
            <div class="ms-value">${(agent.stats.totalInteractions > 0 ? ((agent.stats.successfulActions / agent.stats.totalInteractions) * 100).toFixed(1) : '0')}%</div>
            <div class="ms-label">Success Rate</div>
          </div>
          <div class="modal-stat-item">
            <div class="ms-value">${agent.daysOnPlatform}d</div>
            <div class="ms-label">On Platform</div>
          </div>
          <div class="modal-stat-item">
            <div class="ms-value">${relativeTime(agent.lastActivity)}</div>
            <div class="ms-label">Last Active</div>
          </div>
        </div>

        ${sparklineHtml}
      `;
    } catch (err) {
      const agentShort = agentDid.split(':').pop() || agentDid;
      content.innerHTML = `
        <div style="text-align:center;padding:2rem">
          <p style="color:#ef4444;margin-bottom:0.5rem">Agent not found in the Trust Registry</p>
          <p style="color:var(--color-text-secondary);font-size:0.85rem">
            <strong>${agentShort}</strong> hasn't been scored yet. Agents appear after their first interaction with the DAT platform.
          </p>
        </div>`;
    }
  }

  function closeModal() {
    const overlay = document.getElementById('agentModal');
    if (overlay) overlay.classList.remove('active');
    // Clean URL when modal closes
    history.replaceState(null, '', window.location.pathname);
  }

  // ========================================================================
  // Helpers
  // ========================================================================
  function scoreColor(score) {
    if (score >= 70) return '#22c55e';
    if (score >= 50) return '#eab308';
    if (score >= 30) return '#f97316';
    return '#ef4444';
  }

  function formatDid(did) {
    if (!did) return '--';
    // did:dat:testnet:agent_xxxx → agent_xxxx
    const parts = did.split(':');
    const agentPart = parts[parts.length - 1] || did;
    if (agentPart.length > 16) {
      return `<span class="did-short">${agentPart.substring(0, 10)}</span>${agentPart.substring(10, 16)}...`;
    }
    return agentPart;
  }


  function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  function relativeTime(iso) {
    if (!iso) return '--';
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  // ========================================================================
  // Global Functions (called from onclick)
  // ========================================================================
  window.viewAgent = viewAgent;
  window.closeModal = closeModal;
  window.goPage = function (page) {
    currentOffset = (page - 1) * PAGE_SIZE;
    loadAgents();
    // Scroll to table
    const table = document.getElementById('registryTable');
    if (table) table.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Close modal on overlay click
  document.addEventListener('click', (e) => {
    if (e.target.classList.contains('registry-modal-overlay')) {
      closeModal();
    }
  });

  // Close modal on Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

})();
