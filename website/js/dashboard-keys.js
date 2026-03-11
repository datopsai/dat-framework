// ============================================================================
// Dashboard API Keys — Real SDK Key CRUD via agent-registry
// ============================================================================

(function () {
  'use strict';

  let sdkKeys = [];
  let currentSnippetTab = 'typescript';
  let currentPage = 1;
  const PAGE_SIZE = 25;

  document.addEventListener('DOMContentLoaded', () => {
    loadSdkKeys();
  });

  // ============================================================================
  // Data Loading
  // ============================================================================

  async function loadSdkKeys() {
    const container = document.getElementById('keysList');
    const statsContainer = document.getElementById('statsCards');

    // Show loading skeleton
    if (container) {
      container.innerHTML = `
        <tr class="skeleton-row"><td><div class="skeleton skeleton-cell w-3-4"></div></td><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-1-3"></div></td><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-1-4"></div></td></tr>
        <tr class="skeleton-row"><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-3-4"></div></td><td><div class="skeleton skeleton-cell w-1-3"></div></td><td><div class="skeleton skeleton-cell w-1-4"></div></td><td><div class="skeleton skeleton-cell w-1-3"></div></td><td><div class="skeleton skeleton-cell w-1-4"></div></td></tr>
        <tr class="skeleton-row"><td><div class="skeleton skeleton-cell w-3-4"></div></td><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-1-4"></div></td><td><div class="skeleton skeleton-cell w-half"></div></td><td><div class="skeleton skeleton-cell w-1-3"></div></td></tr>
      `;
    }

    try {
      const res = await DAT_API.sdkKeys.list();
      if (res.success && Array.isArray(res.data)) {
        sdkKeys = res.data;
      } else {
        sdkKeys = [];
      }
    } catch (err) {
      console.error('Failed to load SDK keys:', err);
      sdkKeys = [];
    }

    currentPage = 1;
    renderStats();
    renderKeys();
    renderPagination();
  }

  // ============================================================================
  // Stats Cards
  // ============================================================================

  function renderStats() {
    const container = document.getElementById('statsCards');
    if (!container) return;

    const total = sdkKeys.length;
    const active = sdkKeys.filter(k => !k.revoked).length;
    const lastCreated = sdkKeys.length > 0
      ? formatRelativeTime(sdkKeys[0].createdAt)
      : 'Never';

    container.innerHTML = `
      <div class="stat-bar-item blue">
        <div class="stat-bar-dot"></div>
        <div class="stat-bar-content">
          <span class="stat-value">${total}</span>
          <span class="stat-label">Total Keys</span>
        </div>
      </div>
      <div class="stat-bar-item green">
        <div class="stat-bar-dot"></div>
        <div class="stat-bar-content">
          <span class="stat-value">${active}</span>
          <span class="stat-label">Active Keys</span>
        </div>
      </div>
      <div class="stat-bar-item purple">
        <div class="stat-bar-dot"></div>
        <div class="stat-bar-content">
          <span class="stat-value">${escapeHtml(lastCreated)}</span>
          <span class="stat-label">Last Created</span>
        </div>
      </div>
    `;
  }

  // ============================================================================
  // Key List Rendering
  // ============================================================================

  function renderKeys() {
    const container = document.getElementById('keysList');
    if (!container) return;

    if (sdkKeys.length === 0) {
      container.innerHTML = `
        <tr>
          <td colspan="6" style="padding:0;border:none;">
            <div class="empty-state">
              <div class="empty-state-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 11-7.778 7.778 5.5 5.5 0 017.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>
                </svg>
              </div>
              <h3>No SDK Keys</h3>
              <p>Generate your first SDK key to start building with the DAT Agent SDK.</p>
              <button class="btn btn-primary" data-action="open-generate-modal">Generate First Key</button>
            </div>
          </td>
        </tr>
      `;
      return;
    }

    const startIdx = (currentPage - 1) * PAGE_SIZE;
    const pageKeys = sdkKeys.slice(startIdx, startIdx + PAGE_SIZE);

    container.innerHTML = pageKeys.map(key => {
      const isRevoked = key.revoked;
      const isExpired = key.expiresAt && new Date(key.expiresAt) < new Date();
      const statusClass = isRevoked ? 'revoked' : isExpired ? 'expired' : 'active';
      const statusLabel = isRevoked ? 'Revoked' : isExpired ? 'Expired' : 'Active';
      const isActive = !isRevoked && !isExpired;
      const badgeUrl = key.agentDid ? `https://www.datops.ai/api/v1/badge/${encodeURIComponent(key.agentDid)}.svg` : '';
      const profileUrl = key.agentDid ? `https://www.datops.ai/pages/registry?agent=${encodeURIComponent(key.agentDid)}` : '';
      const badgeMarkdown = key.agentDid ? `[![DAT Trust](${badgeUrl})](${profileUrl})` : '';

      return `
        <tr class="${!isActive ? 'row-inactive' : ''}">
          <td>${escapeHtml(key.agentName || 'Unnamed Key')}</td>
          <td><span class="key-prefix">${escapeHtml(key.keyPrefix || 'dat_••••••••')}</span></td>
          <td>
            ${isActive && key.agentDid ? `
              <div class="key-badge-inline">
                <img src="${escapeHtml(badgeUrl)}" alt="Trust Badge" height="20" onerror="this.style.display='none'">
                <button class="key-badge-copy" data-action="copy-badge" data-badge="${escapeHtml(badgeMarkdown)}" title="Copy badge markdown">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                  </svg>
                  Copy
                </button>
              </div>
            ` : '<span style="color:var(--color-text-tertiary);font-size:0.75rem;">—</span>'}
          </td>
          <td><span class="key-status ${statusClass}"><span class="dot"></span> ${statusLabel}</span></td>
          <td><span class="key-date">${formatDate(key.createdAt)}</span></td>
          <td>
            ${isActive ? `
              <button class="key-btn-revoke" data-action="revoke-key" data-key-id="${escapeHtml(key.keyId)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="15" y1="9" x2="9" y2="15"/>
                  <line x1="9" y1="9" x2="15" y2="15"/>
                </svg>
                Revoke
              </button>
            ` : ''}
          </td>
        </tr>
      `;
    }).join('');
  }

  // ============================================================================
  // Pagination
  // ============================================================================

  function renderPagination() {
    const el = document.getElementById('keysPagination');
    if (!el) return;

    const totalPages = Math.ceil(sdkKeys.length / PAGE_SIZE);

    if (totalPages <= 1) { el.innerHTML = ''; return; }

    let html = '';
    html += `<button class="page-btn" ${currentPage === 1 ? 'disabled' : ''} data-action="keys-page" data-page="${currentPage - 1}">Prev</button>`;

    for (let i = 1; i <= Math.min(totalPages, 7); i++) {
      html += `<button class="page-btn${i === currentPage ? ' active' : ''}" data-action="keys-page" data-page="${i}">${i}</button>`;
    }

    if (totalPages > 7) {
      html += `<button class="page-btn" disabled>...</button>`;
      html += `<button class="page-btn${totalPages === currentPage ? ' active' : ''}" data-action="keys-page" data-page="${totalPages}">${totalPages}</button>`;
    }

    html += `<button class="page-btn" ${currentPage === totalPages ? 'disabled' : ''} data-action="keys-page" data-page="${currentPage + 1}">Next</button>`;
    el.innerHTML = html;
  }

  function goKeysPage(page) {
    const totalPages = Math.ceil(sdkKeys.length / PAGE_SIZE);
    if (page < 1 || page > totalPages) return;
    currentPage = page;
    renderKeys();
    renderPagination();
    const table = document.getElementById('keysTableContainer');
    if (table) table.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ============================================================================
  // Generate Key Modal
  // ============================================================================

  function openGenerateModal() {
    const modal = document.getElementById('generateModal');
    if (!modal) return;

    // Reset to form state
    const form = document.getElementById('generateKeyForm');
    const keyDisplay = document.getElementById('newKeyDisplay');
    const snippetPanel = document.getElementById('snippetPanel');
    const generateBtn = document.getElementById('generateBtn');
    const modalTitle = modal.querySelector('.modal-header h2');

    if (form) { form.style.display = 'flex'; form.reset(); }
    if (keyDisplay) keyDisplay.style.display = 'none';
    if (snippetPanel) snippetPanel.style.display = 'none';
    if (generateBtn) generateBtn.style.display = 'block';
    if (modalTitle) modalTitle.textContent = 'Generate New SDK Key';

    modal.classList.add('active');
  }

  function closeGenerateModal() {
    const modal = document.getElementById('generateModal');
    if (!modal) return;
    modal.classList.remove('active');
  }

  async function generateKey() {
    const nameInput = document.getElementById('keyName');
    const expirySelect = document.getElementById('keyExpiry');
    const generateBtn = document.getElementById('generateBtn');

    const name = nameInput ? nameInput.value.trim() : '';
    if (!name) {
      showNotification('Please enter a key name.', 'warning');
      return;
    }

    // Disable button during request
    if (generateBtn) {
      generateBtn.disabled = true;
      generateBtn.textContent = 'Generating...';
    }

    try {
      const data = { name };
      const expiryVal = expirySelect ? expirySelect.value : 'never';
      if (expiryVal !== 'never') {
        data.expiry = parseInt(expiryVal, 10);
      }

      const res = await DAT_API.sdkKeys.create(data);

      if (!res.success) {
        throw new Error(res.message || res.error || 'Failed to generate key');
      }

      const { apiKey, agentDid } = res.data;

      // Show key + snippet panel, hide form
      const form = document.getElementById('generateKeyForm');
      const keyDisplay = document.getElementById('newKeyDisplay');
      const snippetPanel = document.getElementById('snippetPanel');
      const modalTitle = document.getElementById('generateModal').querySelector('.modal-header h2');

      if (form) form.style.display = 'none';
      if (generateBtn) generateBtn.style.display = 'none';
      if (modalTitle) modalTitle.textContent = 'Your SDK Key is Ready!';

      // Populate key display
      const keyInput = document.getElementById('newKeyValue');
      if (keyInput) keyInput.value = apiKey;
      if (keyDisplay) keyDisplay.style.display = 'block';

      // Render snippet panel
      if (snippetPanel) {
        renderSnippet(apiKey);
        snippetPanel.style.display = 'block';
      }

      // Reload list in background
      loadSdkKeys();

      showNotification('SDK key generated successfully!', 'success');
    } catch (err) {
      console.error('Failed to generate SDK key:', err);
      showNotification(err.message || 'Failed to generate key. Please try again.', 'error');
    } finally {
      if (generateBtn) {
        generateBtn.disabled = false;
        generateBtn.textContent = 'Generate Key';
      }
    }
  }

  // ============================================================================
  // Copy-Paste Snippet Panel (The PLG Hook)
  // ============================================================================

  function renderSnippet(apiKey) {
    const panel = document.getElementById('snippetPanel');
    if (!panel) return;

    const maskedKey = apiKey.substring(0, 12) + '...';

    const tsSnippet = `import { DatOps } from '@datplatform/agent-sdk';

const datops = new DatOps({
  apiKey: '${apiKey}',
});

await datops.ready();
console.log('Agent DID:', datops.did);
console.log('Trust Score:', datops.trustScore);`;

    const pySnippet = `from datops_agent import DatOps

datops = DatOps(api_key="${apiKey}")
print(f"Agent DID: {datops.did}")
print(f"Trust Score: {datops.trust_score}")
print(f"Sandbox: {datops.sandbox_level}")`;

    panel.innerHTML = `
      <div class="snippet-header">
        <h4>Quick Start</h4>
        <p>Copy this snippet into your project to get started:</p>
      </div>
      <div class="snippet-tabs">
        <button class="snippet-tab active" data-lang="typescript">TypeScript</button>
        <button class="snippet-tab" data-lang="python">Python</button>
      </div>
      <div class="snippet-code-wrapper">
        <div class="snippet-code" id="snippetTs" data-lang="typescript">
          <button class="snippet-copy-btn" data-action="copy-snippet" data-lang="typescript" title="Copy to clipboard">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          </button>
          <pre><code>${escapeHtml(tsSnippet)}</code></pre>
        </div>
        <div class="snippet-code" id="snippetPy" data-lang="python" style="display:none;">
          <button class="snippet-copy-btn" data-action="copy-snippet" data-lang="python" title="Copy to clipboard">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          </button>
          <pre><code>${escapeHtml(pySnippet)}</code></pre>
        </div>
      </div>
      <div class="snippet-install">
        <span class="snippet-install-label">Install:</span>
        <code id="installCmd" class="snippet-install-cmd">npm install @datplatform/agent-sdk</code>
        <button class="snippet-copy-btn-inline" data-action="copy-install" title="Copy install command">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
        </button>
      </div>
    `;

    // Store snippets for copy
    panel._snippets = { typescript: tsSnippet, python: pySnippet };
    currentSnippetTab = 'typescript';
  }

  function switchSnippetTab(lang) {
    currentSnippetTab = lang;
    const panel = document.getElementById('snippetPanel');
    if (!panel) return;

    // Toggle tab active state
    panel.querySelectorAll('.snippet-tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.lang === lang);
    });

    // Toggle code visibility
    panel.querySelectorAll('.snippet-code').forEach(code => {
      code.style.display = code.dataset.lang === lang ? 'block' : 'none';
    });

    // Update install command
    const installCmd = document.getElementById('installCmd');
    if (installCmd) {
      installCmd.textContent = lang === 'typescript'
        ? 'npm install @datplatform/agent-sdk'
        : 'pip install datops-agent-sdk';
    }
  }

  function copySnippet(lang) {
    const panel = document.getElementById('snippetPanel');
    if (!panel || !panel._snippets) return;
    const text = panel._snippets[lang] || '';
    navigator.clipboard.writeText(text).then(() => {
      showNotification('Snippet copied to clipboard!', 'success');
    });
  }

  function copyInstall() {
    const cmd = document.getElementById('installCmd');
    if (!cmd) return;
    navigator.clipboard.writeText(cmd.textContent).then(() => {
      showNotification('Install command copied!', 'success');
    });
  }

  function copyBadge(markdown) {
    if (!markdown) return;
    navigator.clipboard.writeText(markdown).then(() => {
      showNotification('Badge markdown copied! Paste it into your README.', 'success');
    });
  }

  // ============================================================================
  // Revoke Key
  // ============================================================================

  async function revokeKey(keyId) {
    if (!keyId) return;

    const confirmed = confirm('Are you sure you want to revoke this key? This action cannot be undone. Any applications using this key will stop working.');
    if (!confirmed) return;

    try {
      const res = await DAT_API.sdkKeys.revoke(keyId);
      if (!res.success) {
        throw new Error(res.message || 'Failed to revoke key');
      }
      showNotification('Key revoked successfully.', 'success');
      loadSdkKeys();
    } catch (err) {
      console.error('Failed to revoke key:', err);
      showNotification(err.message || 'Failed to revoke key.', 'error');
    }
  }

  // ============================================================================
  // Copy Key
  // ============================================================================

  function copyNewKey() {
    const keyInput = document.getElementById('newKeyValue');
    if (!keyInput) return;
    navigator.clipboard.writeText(keyInput.value).then(() => {
      showNotification('API key copied to clipboard!', 'success');
    });
  }

  // ============================================================================
  // Utilities
  // ============================================================================

  function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function formatDate(dateString) {
    if (!dateString) return 'Unknown';
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric'
    });
  }

  function formatRelativeTime(dateString) {
    if (!dateString) return 'Unknown';
    const now = new Date();
    const date = new Date(dateString);
    const diffMs = now - date;
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    if (diffSec < 60) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffHour < 24) return `${diffHour}h ago`;
    if (diffDay < 7) return `${diffDay}d ago`;
    return formatDate(dateString);
  }

  function truncateDid(did) {
    if (!did) return '';
    if (did.length <= 30) return did;
    return did.substring(0, 20) + '...' + did.substring(did.length - 8);
  }

  // ============================================================================
  // Event Delegation
  // ============================================================================

  document.addEventListener('DOMContentLoaded', () => {
    // Modal close on overlay click
    const modal = document.getElementById('generateModal');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeGenerateModal();
      });
    }

    // Button bindings
    var openGenerateBtn = document.getElementById('openGenerateBtn');
    if (openGenerateBtn) openGenerateBtn.addEventListener('click', openGenerateModal);

    var generateBtn = document.getElementById('generateBtn');
    if (generateBtn) generateBtn.addEventListener('click', generateKey);

    var copyNewKeyBtn = document.getElementById('copyNewKeyBtn');
    if (copyNewKeyBtn) copyNewKeyBtn.addEventListener('click', copyNewKey);

    // Global event delegation
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.dataset.action;

      if (action === 'close-generate-modal') closeGenerateModal();
      else if (action === 'open-generate-modal') openGenerateModal();
      else if (action === 'revoke-key') revokeKey(btn.dataset.keyId);
      else if (action === 'copy-snippet') copySnippet(btn.dataset.lang);
      else if (action === 'copy-install') copyInstall();
      else if (action === 'copy-badge') copyBadge(btn.dataset.badge);
      else if (action === 'keys-page') goKeysPage(parseInt(btn.dataset.page, 10));
    });

    // Snippet tab switching
    document.addEventListener('click', function (e) {
      var tab = e.target.closest('.snippet-tab');
      if (tab && tab.dataset.lang) {
        switchSnippetTab(tab.dataset.lang);
      }
    });
  });
})();
