// ============================================================================
// DAT Browser Extension — Popup UI
// ============================================================================

const DEFAULT_WS_URL = 'ws://localhost:7077/ws';
const MAX_LOG_ENTRIES = 20;

const statusDot = document.getElementById('statusDot');
const statusMessage = document.getElementById('statusMessage');
const wsUrlInput = document.getElementById('wsUrl');
const saveUrlBtn = document.getElementById('saveUrlBtn');
const connectBtn = document.getElementById('connectBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const activityLog = document.getElementById('activityLog');
const clearLogBtn = document.getElementById('clearLogBtn');

let activityEntries = [];

// ============================================================================
// Initialize
// ============================================================================

async function init() {
  // Load saved URL and persisted connection status
  const stored = await chrome.storage.local.get(['wsUrl', 'activityLog', 'connectionStatus']);
  wsUrlInput.value = stored.wsUrl || DEFAULT_WS_URL;
  activityEntries = stored.activityLog || [];
  renderLog();

  // Show persisted status immediately (may be stale but better than blank)
  if (stored.connectionStatus !== undefined) {
    updateUI(stored.connectionStatus);
  }

  // Then get live status from background — retry if service worker is waking up
  pollStatus(3);
}

function pollStatus(retries) {
  chrome.runtime.sendMessage({ type: 'get_status' }, (response) => {
    if (chrome.runtime.lastError) {
      // Service worker may be waking up, retry
      if (retries > 0) {
        setTimeout(() => pollStatus(retries - 1), 500);
      }
      return;
    }
    if (response) {
      updateUI(response.connected);
    } else if (retries > 0) {
      setTimeout(() => pollStatus(retries - 1), 500);
    }
  });
}

// ============================================================================
// UI Updates
// ============================================================================

function updateUI(connected) {
  if (connected) {
    statusDot.className = 'status-dot connected';
    statusDot.title = 'Connected';
    statusMessage.textContent = 'Connected to companion server';
    statusMessage.className = 'status-message connected';
    connectBtn.style.display = 'none';
    disconnectBtn.style.display = 'block';
  } else {
    statusDot.className = 'status-dot disconnected';
    statusDot.title = 'Disconnected';
    statusMessage.textContent = 'Not connected';
    statusMessage.className = 'status-message';
    connectBtn.style.display = 'block';
    disconnectBtn.style.display = 'none';
  }
}

function renderLog() {
  if (activityEntries.length === 0) {
    activityLog.innerHTML = '<div class="log-empty">No activity yet</div>';
    return;
  }

  activityLog.innerHTML = activityEntries.map(entry => {
    const time = new Date(entry.timestamp).toLocaleTimeString();
    const statusClass = entry.success === false ? 'error' : 'success';
    const statusText = entry.type === 'tool_start' ? '...'
      : entry.success === false ? 'error' : 'ok';

    return `<div class="log-entry">
      <span class="log-tool">${entry.tool || entry.type}</span>
      <span class="log-time">${time}</span>
      <div class="log-status ${statusClass}">${statusText}${entry.durationMs ? ` (${entry.durationMs}ms)` : ''}</div>
    </div>`;
  }).join('');

  activityLog.scrollTop = activityLog.scrollHeight;
}

function addLogEntry(entry) {
  activityEntries.push(entry);
  if (activityEntries.length > MAX_LOG_ENTRIES) {
    activityEntries = activityEntries.slice(-MAX_LOG_ENTRIES);
  }
  renderLog();
  chrome.storage.local.set({ activityLog: activityEntries });
}

// ============================================================================
// Event Handlers
// ============================================================================

connectBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'connect' });
  statusMessage.textContent = 'Connecting...';
  statusMessage.className = 'status-message';
});

disconnectBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'disconnect' });
  updateUI(false);
});

saveUrlBtn.addEventListener('click', () => {
  const url = wsUrlInput.value.trim();
  if (url) {
    chrome.runtime.sendMessage({ type: 'set_ws_url', url });
    statusMessage.textContent = 'Reconnecting with new URL...';
    statusMessage.className = 'status-message';
  }
});

clearLogBtn.addEventListener('click', () => {
  activityEntries = [];
  renderLog();
  chrome.storage.local.set({ activityLog: [] });
});

// Listen for status updates from background
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'status_update') {
    updateUI(message.connected);
  }

  if (message.type === 'tool_activity') {
    addLogEntry(message);
  }
});

// ============================================================================
// Start
// ============================================================================

init();
