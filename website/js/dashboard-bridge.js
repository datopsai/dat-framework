// ============================================================================
// Dashboard Bridge Page — ERC-8004 Bridge Management
// ============================================================================

let currentMappingsPage = 1;
let currentTxPage = 1;
const PAGE_LIMIT = 20;
let bridgeChainId = null; // Set from loadStatus(), used for Etherscan URLs

/**
 * Get block explorer URL for a given chain ID.
 */
function getExplorerTxUrl(txHash) {
  if (bridgeChainId === 11155111) return `https://sepolia.etherscan.io/tx/${txHash}`;
  if (bridgeChainId === 1) return `https://etherscan.io/tx/${txHash}`;
  if (bridgeChainId === 84532) return `https://sepolia.basescan.org/tx/${txHash}`;
  return `https://etherscan.io/tx/${txHash}`; // fallback
}

function getExplorerAddressUrl(address) {
  if (bridgeChainId === 11155111) return `https://sepolia.etherscan.io/address/${address}`;
  if (bridgeChainId === 1) return `https://etherscan.io/address/${address}`;
  if (bridgeChainId === 84532) return `https://sepolia.basescan.org/address/${address}`;
  return `https://etherscan.io/address/${address}`; // fallback
}

/**
 * Map bridge sync/tx statuses to shared status-badge classes from dashboard-components.css.
 * synced/confirmed → verified (green), pending → pending (yellow),
 * failed → revoked (red), submitted → active (blue), paused → frozen (blue).
 */
function statusBadgeClass(status) {
  switch ((status || '').toLowerCase()) {
    case 'synced': case 'confirmed': return 'verified';
    case 'pending': return 'pending';
    case 'failed': return 'revoked';
    case 'submitted': return 'active';
    case 'paused': return 'frozen';
    default: return 'pending';
  }
}

// ============================================================================
// Init
// ============================================================================

let isAdmin = false;

document.addEventListener('DOMContentLoaded', () => {
  // Detect admin role (same pattern as dashboard-investigations.js)
  try {
    const userData = JSON.parse(localStorage.getItem('dat_user') || 'null');
    isAdmin = !!(userData && userData.role === 'admin');
  } catch (e) { /* ignore */ }

  // Hide admin-only buttons for non-admin users
  if (!isAdmin) {
    const batchBtn = document.getElementById('batchSyncBtn');
    if (batchBtn) batchBtn.style.display = 'none';
  }

  // Tab switching
  document.querySelectorAll('.bridge-tab').forEach(function(tab) {
    tab.addEventListener('click', function() {
      document.querySelectorAll('.bridge-tab').forEach(function(t) { t.classList.remove('active'); });
      document.querySelectorAll('.bridge-tab-panel').forEach(function(p) { p.classList.remove('active'); });
      tab.classList.add('active');
      var panel = document.getElementById('tab-' + tab.dataset.tab);
      if (panel) panel.classList.add('active');
    });
  });

  loadBridgeData();
  // Auto-refresh every 30 seconds
  setInterval(loadBridgeData, 30000);
});

// ============================================================================
// Load All Data
// ============================================================================

async function loadBridgeData(showFeedback) {
  var refreshBtn = document.getElementById('refreshBtn');
  if (showFeedback && refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.classList.add('refreshing');
  }
  try {
    // loadStatus() must complete first — it sets bridgeChainId used by Etherscan URLs
    await loadStatus();
    await Promise.allSettled([
      loadGasEstimates(),
      loadMappings(),
      loadTransactions(),
    ]);
    if (showFeedback && typeof showNotification === 'function') {
      showNotification('Bridge data refreshed', 'success');
    }
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.classList.remove('refreshing');
    }
  }
}

// ============================================================================
// Status — compact stat-bar
// ============================================================================

async function loadStatus() {
  try {
    const response = await DAT_API.bridge.getStatus();
    const data = response.data || response;

    // Ethereum status
    const ethStatusEl = document.getElementById('ethStatus');
    const ethNetworkEl = document.getElementById('ethNetwork');
    if (data.ethereum && data.ethereum.configured !== undefined) {
      const eth = data.ethereum;
      if (eth.configured) {
        ethStatusEl.innerHTML = '<span class="eth-configured">Connected</span>';
        const networkLabel = eth.network || 'Unknown';
        ethNetworkEl.textContent = networkLabel;
        if (data.chainId) bridgeChainId = Number(data.chainId);
        else if (networkLabel.includes('11155111')) bridgeChainId = 11155111;
        else if (networkLabel.includes('sepolia')) bridgeChainId = 11155111;

        // Show contract link inside network span
        if (eth.registryAddress && eth.registryAddress !== 'not set') {
          const contractLink = getExplorerAddressUrl(eth.registryAddress);
          ethNetworkEl.innerHTML = `${networkLabel} &middot; <a href="${contractLink}" target="_blank" rel="noopener" style="color:rgba(139,92,246,0.8)">Contract</a>`;
        }
      } else {
        ethStatusEl.innerHTML = '<span class="eth-not-configured">Not Configured</span>';
        ethNetworkEl.textContent = 'Set ETHEREUM_RPC_URL to enable';
      }
    } else if (data.ethereumConfigured) {
      ethStatusEl.innerHTML = '<span class="eth-configured">Connected</span>';
      ethNetworkEl.textContent = `Chain ID: ${data.chainId || 'Unknown'}`;
      if (data.chainId) bridgeChainId = Number(data.chainId);
    } else {
      ethStatusEl.innerHTML = '<span class="eth-not-configured">Not Configured</span>';
      ethNetworkEl.textContent = 'Set ETHEREUM_RPC_URL to enable';
    }

    // Mapping counts — handle both flat and nested response formats
    const mappings = data.mappings || data;
    document.getElementById('totalMappings').textContent = mappings.total ?? data.totalMappings ?? '--';
    document.getElementById('mappingsMeta').textContent =
      `${mappings.pending ?? data.pendingMappings ?? 0} pending, ${mappings.failed ?? data.failedMappings ?? 0} failed`;

    // Synced count
    document.getElementById('syncedCount').textContent = mappings.synced ?? data.syncedMappings ?? '--';

  } catch (err) {
    console.error('[Bridge] Failed to load status:', err);
    document.getElementById('ethStatus').innerHTML = '<span class="eth-not-configured">Error</span>';
  }
}

// ============================================================================
// Gas Estimates — rendered into summary cards
// ============================================================================

async function loadGasEstimates() {
  try {
    const response = await DAT_API.bridge.getGas();
    const data = response.data || response;

    if (!data.configured) {
      document.getElementById('gasPrice').textContent = 'N/A';
      document.getElementById('gasRegister').textContent = 'N/A';
      document.getElementById('gasUpdate').textContent = 'N/A';
      document.getElementById('gasBatch10').textContent = 'N/A';
      document.getElementById('gasWallet').textContent = 'N/A';
      return;
    }

    // Update gas price in summary card
    const gasPrice = data.currentGas?.gasPrice || '--';
    document.getElementById('gasPrice').textContent = gasPrice;

    // Render gas cost values into summary cards
    const costs = data.estimatedCosts || {};
    document.getElementById('gasRegister').textContent = costs.register || costs.registerAgent || '--';
    document.getElementById('gasUpdate').textContent = costs.singleUpdate || costs.updateScore || '--';
    document.getElementById('gasBatch10').textContent = costs.batch10 || costs.batchUpdate10 || '--';

    // Wallet balance
    var walletBal = '--';
    if (data.currentGas?.walletBalance) {
      walletBal = Number(data.currentGas.walletBalance).toFixed(4) + ' ETH';
    } else if (costs.walletBalance) {
      walletBal = costs.walletBalance;
    }
    document.getElementById('gasWallet').textContent = walletBal;
  } catch (err) {
    console.error('[Bridge] Failed to load gas estimates:', err);
    document.getElementById('gasPrice').textContent = '--';
  }
}

// ============================================================================
// Mappings Table — .audit-table with shared status badges
// ============================================================================

async function loadMappings() {
  try {
    const status = document.getElementById('mappingStatusFilter')?.value || '';
    const params = { page: currentMappingsPage, limit: PAGE_LIMIT };
    if (status) params.status = status;

    const response = await DAT_API.bridge.listMappings(params);
    const mappings = response.data || [];
    const pagination = response.pagination || {};

    const tbody = document.getElementById('mappingsTableBody');
    const infoEl = document.getElementById('mappingsInfo');

    if (!mappings.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="padding:32px;text-align:center;color:var(--color-text-tertiary)">No bridge mappings found</td></tr>';
      document.getElementById('mappingsPagination').innerHTML = '';
      if (infoEl) infoEl.textContent = 'No mappings';
      return;
    }

    tbody.innerHTML = mappings.map(m => {
      // Agent hex icon based on sync status
      var _icon = '';
      var _charts = window.DATCharts;
      if (_charts && _charts.createAgentIcon) {
        var _iconState = m.syncStatus === 'synced' ? 'active'
          : m.syncStatus === 'failed' ? 'blacklisted'
          : 'quarantine'; // pending, paused
        var _trust = m.lastSyncedScore != null ? Number(m.lastSyncedScore) : 50;
        _icon = _charts.createAgentIcon(_iconState, 28, { trustScore: _trust });
      }
      var _shortDid = escapeHtml(m.agentDid).replace(/^did:dat:testnet:/, '').replace(/^did:dat:/, '');
      if (_shortDid.length > 18) _shortDid = _shortDid.slice(0, 16) + '\u2026';

      var _badgeCls = statusBadgeClass(m.syncStatus);

      return '<tr>' +
        '<td title="' + escapeHtml(m.agentDid) + '"><div style="display:flex;align-items:center;gap:8px;">' + _icon + '<code style="font-family:JetBrains Mono,monospace;font-size:0.8rem;color:var(--color-text-secondary, rgba(255,255,255,0.7));">' + _shortDid + '</code></div></td>' +
        '<td>' + (m.nftTokenId ? '<span class="tx-hash">' + escapeHtml(String(m.nftTokenId)) + '</span>' : '<span style="color:var(--color-text-tertiary)">Not yet</span>') + '</td>' +
        '<td><span class="status-badge ' + _badgeCls + '">' + m.syncStatus + '</span></td>' +
        '<td>' + (m.lastSyncedScore !== null && m.lastSyncedScore !== undefined ? Number(m.lastSyncedScore).toFixed(1) : '--') + '</td>' +
        '<td>' + (m.lastSyncedAt ? formatRelativeTime(m.lastSyncedAt) : 'Never') + '</td>' +
        '<td>' + (isAdmin ? '<button class="bridge-sync-btn" onclick="syncAgent(\'' + escapeHtml(m.agentDid) + '\')">Sync</button>' : '') + '</td>' +
      '</tr>';
    }).join('');

    // Update pagination info + tab count
    var total = pagination.total || mappings.length;
    var showing = mappings.length;
    if (infoEl) infoEl.textContent = 'Showing ' + showing + ' of ' + total + ' mappings';
    var mappingsCountEl = document.getElementById('mappingsTabCount');
    if (mappingsCountEl) mappingsCountEl.textContent = total > 0 ? total : '';

    renderPagination('mappingsPagination', pagination, (page) => {
      currentMappingsPage = page;
      loadMappings();
    });

  } catch (err) {
    console.error('[Bridge] Failed to load mappings:', err);
    document.getElementById('mappingsTableBody').innerHTML =
      '<tr><td colspan="6" style="padding:32px;text-align:center;color:rgba(239,68,68,0.8)">Failed to load mappings</td></tr>';
  }
}

// ============================================================================
// Transactions Table — .audit-table with shared status badges
// ============================================================================

async function loadTransactions() {
  try {
    const response = await DAT_API.bridge.listTransactions({ page: currentTxPage, limit: PAGE_LIMIT });
    const txs = response.data || [];
    const pagination = response.pagination || {};

    const tbody = document.getElementById('txTableBody');
    const infoEl = document.getElementById('txInfo');

    if (!txs.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="padding:32px;text-align:center;color:var(--color-text-tertiary)">No transactions yet</td></tr>';
      document.getElementById('txPagination').innerHTML = '';
      if (infoEl) infoEl.textContent = 'No transactions';
      return;
    }

    tbody.innerHTML = txs.map(tx => {
      var _badgeCls = statusBadgeClass(tx.status);
      return '<tr>' +
        '<td>' + (tx.txHash
          ? '<span class="tx-hash"><a href="' + getExplorerTxUrl(escapeHtml(tx.txHash)) + '" target="_blank" rel="noopener">' + truncateHash(tx.txHash) + '</a></span>'
          : '<span style="color:var(--color-text-tertiary)">Pending</span>'
        ) + '</td>' +
        '<td>' + escapeHtml(tx.txType || '--') + '</td>' +
        '<td><span class="status-badge ' + _badgeCls + '">' + (tx.status || '--') + '</span></td>' +
        '<td>' + (tx.trustScore !== null && tx.trustScore !== undefined ? Number(tx.trustScore).toFixed(1) : '--') + '</td>' +
        '<td>' + (tx.gasUsed || '--') + '</td>' +
        '<td>' + formatRelativeTime(tx.createdAt) + '</td>' +
      '</tr>';
    }).join('');

    // Update pagination info + tab count
    var total = pagination.total || txs.length;
    var showing = txs.length;
    if (infoEl) infoEl.textContent = 'Showing ' + showing + ' of ' + total + ' transactions';
    var txCountEl = document.getElementById('txTabCount');
    if (txCountEl) txCountEl.textContent = total > 0 ? total : '';

    renderPagination('txPagination', pagination, (page) => {
      currentTxPage = page;
      loadTransactions();
    });

  } catch (err) {
    console.error('[Bridge] Failed to load transactions:', err);
    document.getElementById('txTableBody').innerHTML =
      '<tr><td colspan="6" style="padding:32px;text-align:center;color:rgba(239,68,68,0.8)">Failed to load transactions</td></tr>';
  }
}

// ============================================================================
// Actions
// ============================================================================

async function syncAgent(agentDid) {
  try {
    const btn = event?.target;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Syncing...';
    }

    await DAT_API.bridge.syncAgent(agentDid);

    if (btn) {
      btn.textContent = 'Done';
      btn.style.borderColor = 'rgba(34, 197, 94, 0.5)';
      btn.style.color = '#22c55e';
    }

    // Refresh after short delay
    setTimeout(() => {
      loadBridgeData();
    }, 2000);

  } catch (err) {
    console.error('[Bridge] Sync failed:', err);
    const btn = event?.target;
    if (btn) {
      btn.textContent = 'Failed';
      btn.style.borderColor = 'rgba(239, 68, 68, 0.5)';
      btn.style.color = '#ef4444';
      btn.disabled = false;
      setTimeout(() => {
        btn.textContent = 'Sync';
        btn.style.borderColor = '';
        btn.style.color = '';
      }, 3000);
    }
  }
}

async function triggerBatchSync() {
  try {
    const btn = document.getElementById('batchSyncBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = 'Syncing...';
    }

    await DAT_API.bridge.syncBatch();

    if (btn) {
      btn.innerHTML = 'Triggered!';
      setTimeout(() => {
        btn.disabled = false;
        btn.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;">
            <path d="M21 2v6h-6"/>
            <path d="M3 12a9 9 0 0115-6.7L21 8"/>
            <path d="M3 22v-6h6"/>
            <path d="M21 12a9 9 0 01-15 6.7L3 16"/>
          </svg>
          Batch Sync
        `;
      }, 3000);
    }

    // Refresh after delay to see progress
    setTimeout(loadBridgeData, 5000);

  } catch (err) {
    console.error('[Bridge] Batch sync failed:', err);
    const btn = document.getElementById('batchSyncBtn');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = 'Batch Sync (Failed)';
    }
  }
}

// ============================================================================
// Utilities
// ============================================================================

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = String(str);
  return div.innerHTML;
}

function truncateHash(hash) {
  if (!hash || hash.length < 14) return hash || '';
  return hash.slice(0, 8) + '...' + hash.slice(-6);
}

function formatRelativeTime(dateStr) {
  if (!dateStr) return '--';
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now - date;
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHr = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHr / 24);

    if (diffSec < 60) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffHr < 24) return `${diffHr}h ago`;
    if (diffDay < 30) return `${diffDay}d ago`;
    return date.toLocaleDateString();
  } catch {
    return dateStr;
  }
}

/**
 * Render pagination controls using shared btn btn-outline btn-sm classes.
 * Matches the audit/security page pattern.
 */
function renderPagination(containerId, pagination, onPageClick) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const { page = 1, totalPages = 1 } = pagination;
  if (totalPages <= 1) {
    container.innerHTML = '';
    return;
  }

  let html = '';
  html += `<button class="btn btn-outline btn-sm" ${page <= 1 ? 'disabled' : ''}>Prev</button>`;

  const start = Math.max(1, page - 2);
  const end = Math.min(totalPages, page + 2);

  for (let i = start; i <= end; i++) {
    html += `<button class="btn btn-outline btn-sm${i === page ? ' active' : ''}">${i}</button>`;
  }

  html += `<button class="btn btn-outline btn-sm" ${page >= totalPages ? 'disabled' : ''}>Next</button>`;
  container.innerHTML = html;

  // Attach click handlers
  const buttons = container.querySelectorAll('.btn');
  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      const text = btn.textContent.trim();
      if (text === 'Prev' && page > 1) onPageClick(page - 1);
      else if (text === 'Next' && page < totalPages) onPageClick(page + 1);
      else {
        const num = parseInt(text);
        if (!isNaN(num)) onPageClick(num);
      }
    });
  });
}
