// ============================================================================
// Dashboard Agent Framework — Chat Controller (Phase 2)
// Replaces batch task UI with real-time SSE-streamed chat interface
// ============================================================================

var agentDid = null;
var activeEventSource = null;
var activeWsConnection = null;
var agentRefreshInterval = null;

document.addEventListener('DOMContentLoaded', function () {
  DAT_API.init();
  loadAgentData();
  loadChatHistory();
  loadBridgeActivity();

  // Auto-refresh stat cards every 30s
  agentRefreshInterval = setInterval(function () { refreshStatCards(); }, 30000);

  // Wire up chat input
  var input = document.getElementById('agentChatInput');
  var sendBtn = document.getElementById('agentChatSend');

  if (sendBtn) {
    sendBtn.addEventListener('click', handleSend);
  }

  if (input) {
    // Auto-resize textarea
    input.addEventListener('input', function () {
      this.style.height = 'auto';
      this.style.height = Math.min(this.scrollHeight, 120) + 'px';
    });

    // Enter to send, Shift+Enter for newline
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    });
  }
});

// ============================================================================
// Data Loading
// ============================================================================

async function loadAgentData() {
  try {
    var results = await Promise.allSettled([
      DAT_API.agent.getIdentity(),
      DAT_API.agent.getTools(),
    ]);

    var identity = results[0].status === 'fulfilled' ? results[0].value : null;
    var tools = results[1].status === 'fulfilled' ? results[1].value : null;

    if (identity && identity.success) {
      renderIdentityCards(identity.data);
    } else {
      renderIdentityError();
    }

    if (tools && tools.success) {
      renderContextTools(tools.data);
    }
  } catch (err) {
    console.error('Failed to load agent data:', err);
  }
}

async function refreshStatCards() {
  try {
    var res = await DAT_API.agent.getIdentity();
    if (res && res.success) renderIdentityCards(res.data);
  } catch (e) {
    // silent
  }
}

// ============================================================================
// Identity Cards
// ============================================================================

function renderIdentityCards(data) {
  agentDid = data.did;

  // -- Agent Status card --
  var didEl = document.getElementById('agentDid');
  if (didEl) {
    didEl.textContent = data.did ? truncateDid(data.did) : 'Not registered';
    didEl.title = data.did || '';
  }
  var metaEl = document.getElementById('agentStatusMeta');
  if (metaEl) {
    var statusColor = data.ready ? '#22c55e' : '#f59e0b';
    var statusText = data.verificationStatus || (data.ready ? 'Ready' : 'Initializing');
    metaEl.innerHTML = '<span style="color:' + statusColor + ';font-weight:500;">' + escapeHtml(statusText) + '</span>';
  }

  // -- Trust Score card --
  var trustEl = document.getElementById('trustScore');
  if (trustEl) {
    var score = parseFloat(data.trustScore) || 0;
    trustEl.textContent = score.toFixed(1);
    trustEl.style.color = getTrustColor(score);
  }
  var barEl = document.getElementById('trustBar');
  if (barEl) {
    var score2 = parseFloat(data.trustScore) || 0;
    barEl.style.width = score2 + '%';
    barEl.style.background = getTrustGradient(score2);
  }

  // -- Sandbox Level card --
  var sandboxEl = document.getElementById('sandboxLevel');
  if (sandboxEl) {
    var level = data.sandboxLevel || 'STRICT';
    sandboxEl.textContent = level;
    sandboxEl.className = 'summary-value sandbox-' + level.toLowerCase();
  }
  var sandboxMeta = document.getElementById('sandboxMeta');
  if (sandboxMeta) {
    var ranges = { STRICT: '0-30', ADAPTIVE: '30-70', OPEN: '70-100' };
    sandboxMeta.textContent = 'Score range: ' + (ranges[data.sandboxLevel] || '--');
  }

  // -- Context panel identity card --
  var ctxDid = document.getElementById('contextAgentDid');
  if (ctxDid) {
    ctxDid.textContent = data.did ? truncateDid(data.did) : 'Not registered';
    ctxDid.title = data.did || '';
  }
  var ctxStatus = document.getElementById('contextAgentStatus');
  if (ctxStatus) {
    var dot = ctxStatus.querySelector('.ctx-status-dot');
    if (dot) {
      dot.className = 'ctx-status-dot ' + (data.ready ? 'online' : 'offline');
      dot.title = data.ready ? 'Online' : 'Offline';
    }
  }

  // -- Chat Banner updates --
  var bannerDot = document.querySelector('.chat-banner-status-dot');
  if (bannerDot) {
    bannerDot.className = 'chat-banner-status-dot ' + (data.ready ? 'online' : 'offline');
  }
  var bannerStatusText = document.querySelector('.chat-banner-status-text');
  if (bannerStatusText) {
    bannerStatusText.textContent = data.ready ? 'Online' : 'Offline';
    bannerStatusText.style.color = data.ready ? '#22c55e' : '#ef4444';
  }
  var bannerTrust = document.getElementById('chatBannerTrustValue');
  if (bannerTrust) {
    var ts = parseFloat(data.trustScore) || 0;
    bannerTrust.textContent = ts.toFixed(1);
  }

  // -- LLM Provider badge --
  var llmEl = document.getElementById('llmProviderMeta');
  if (llmEl && data.llmProvider) {
    var lp = data.llmProvider;
    var isByok = lp.source === 'byok';
    var keyIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>';
    var providerLabel = (lp.provider || 'anthropic').charAt(0).toUpperCase() + (lp.provider || 'anthropic').slice(1);
    var modelLabel = lp.model ? ' · ' + escapeHtml(lp.model.split('/').pop().split('-').slice(0, 2).join('-')) : '';
    llmEl.innerHTML = '<span class="llm-badge ' + (isByok ? 'byok' : 'platform') + '">' +
      keyIcon + (isByok ? 'Your Key' : 'Platform Key') + ' · ' + escapeHtml(providerLabel) + modelLabel + '</span>';
  }
}

function renderIdentityError() {
  var didEl = document.getElementById('agentDid');
  if (didEl) didEl.textContent = 'Service unavailable';
  var metaEl = document.getElementById('agentStatusMeta');
  if (metaEl) metaEl.innerHTML = '<span style="color:#ef4444;">Offline</span>';
  var bannerDot = document.querySelector('.chat-banner-status-dot');
  if (bannerDot) bannerDot.className = 'chat-banner-status-dot offline';
  var bannerStatusText = document.querySelector('.chat-banner-status-text');
  if (bannerStatusText) { bannerStatusText.textContent = 'Offline'; bannerStatusText.style.color = '#ef4444'; }
}

// ============================================================================
// Context Panel — Tools
// ============================================================================

var SERVER_ICONS = {
  filesystem: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>',
  shell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  web: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>',
  http: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg>',
  email: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>',
};

function renderContextTools(data) {
  var container = document.getElementById('contextToolsList');
  var countEl = document.getElementById('contextToolCount');
  var toolCountEl = document.getElementById('toolCount');
  if (!container) return;

  var servers = data.servers || {};
  var totalTools = 0;
  var serverCount = Object.keys(servers).length;

  // Handle both formats: flat array (legacy) or { external, tools } (current)
  Object.keys(servers).forEach(function (s) {
    var entry = servers[s];
    var tools = Array.isArray(entry) ? entry : (entry.tools || []);
    totalTools += tools.length;
  });

  if (toolCountEl) toolCountEl.textContent = totalTools;
  if (countEl) countEl.textContent = totalTools;
  var metaTools = document.getElementById('toolsMeta');
  if (metaTools) metaTools.textContent = serverCount + ' server' + (serverCount !== 1 ? 's' : '');

  if (totalTools === 0) {
    container.innerHTML = '<div style="font-size:0.75rem;color:var(--color-text-tertiary);padding:8px 0;text-align:center;">No tools at current trust level</div>';
    return;
  }

  var html = '';
  Object.keys(servers).forEach(function (serverName) {
    var entry = servers[serverName];
    var isExternal = !Array.isArray(entry) && entry.external;
    var tools = Array.isArray(entry) ? entry : (entry.tools || []);
    var icon = SERVER_ICONS[serverName] || (isExternal ? SERVER_ICONS.http : SERVER_ICONS.filesystem);
    html += '<div class="ctx-server-group">';
    html += '<div class="ctx-server-header">' + icon + ' ' + escapeHtml(serverName);
    if (isExternal) html += ' <span class="ctx-external-badge">External</span>';
    html += '</div>';
    tools.forEach(function (tool) {
      var riskClass = (tool.riskLevel || 'low').toLowerCase();
      html += '<div class="ctx-tool">';
      html += '<span class="ctx-tool-name">' + escapeHtml(tool.name) + '</span>';
      html += '<span class="ctx-tool-risk ' + riskClass + '">' + escapeHtml(tool.riskLevel || 'low') + '</span>';
      html += '</div>';
    });
    html += '</div>';
  });
  container.innerHTML = html;
}

function toggleContextSection(section) {
  var el;
  if (section === 'tools') {
    el = document.getElementById('contextToolsBody')?.closest('.context-section');
  } else if (section === 'bridge') {
    el = document.getElementById('contextBridgeBody')?.closest('.context-section');
  } else {
    el = document.getElementById('contextHistoryBody')?.closest('.context-section');
  }
  if (el) el.classList.toggle('collapsed');
}

// ============================================================================
// Context Panel — History
// ============================================================================

async function loadChatHistory() {
  try {
    var res = await DAT_API.agent.listTasks({ limit: 20 });
    if (!res || !res.success) return;

    var tasks = res.data || [];
    renderContextHistory(tasks);

    // Render completed tasks as past conversations in chat
    var messagesEl = document.getElementById('agentChatMessages');
    if (!messagesEl) return;

    // Render in reverse order (oldest first) — skip first system welcome
    tasks.slice().reverse().forEach(function (task) {
      if (['completed', 'failed'].includes(task.status)) {
        renderHistoryBubbles(task);
      }
    });
  } catch (err) {
    console.error('Failed to load chat history:', err);
  }
}

function renderContextHistory(tasks) {
  var container = document.getElementById('contextHistoryList');
  var countEl = document.getElementById('contextHistoryCount');
  if (!container) return;

  if (countEl) countEl.textContent = tasks.length;

  if (!tasks || tasks.length === 0) {
    container.innerHTML = '<div class="ctx-empty-state">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="24" height="24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>' +
      '<span>No tasks yet</span></div>';
    return;
  }

  var html = '';
  tasks.forEach(function (task) {
    var statusClass = (task.status || 'pending');
    var goal = (task.goal || '').slice(0, 35);
    if ((task.goal || '').length > 35) goal += '...';
    var time = formatRelativeTime(task.createdAt);
    var steps = task.stepCount || task.currentIteration || 0;

    html += '<div class="ctx-history-item" onclick="openTaskDetail(\'' + escapeHtml(task.id) + '\')">';
    html += '<span class="ctx-history-status ' + statusClass + '"></span>';
    html += '<div class="ctx-history-body">';
    html += '<span class="ctx-history-goal">' + escapeHtml(goal) + '</span>';
    html += '<span class="ctx-history-meta">' + steps + ' steps &middot; ' + time + '</span>';
    html += '</div>';
    html += '</div>';
  });
  container.innerHTML = html;
}

function renderHistoryBubbles(task) {
  var messagesEl = document.getElementById('agentChatMessages');
  if (!messagesEl) return;

  // User bubble
  addUserBubble(task.goal || 'Unknown task');

  // Agent bubble (compact summary)
  var bubble = document.createElement('div');
  bubble.className = 'chat-bubble agent';
  var steps = task.stepCount || task.currentIteration || 0;
  var statusText = task.status === 'completed' ? 'Completed' : 'Failed';
  var duration = task.completedAt && task.createdAt
    ? formatDuration(new Date(task.completedAt).getTime() - new Date(task.createdAt).getTime())
    : '--';

  var resultSnippet = '';
  if (task.result) {
    var text = task.result.slice(0, 200);
    if (task.result.length > 200) text += '...';
    resultSnippet = '<div class="chat-answer">' + escapeHtml(text) + '</div>';
  } else if (task.error) {
    var errText = (task.error || '').slice(0, 150);
    resultSnippet = '<div class="chat-error">' + escapeHtml(errText) + '</div>';
  }

  bubble.innerHTML =
    '<div class="chat-bubble-icon"><svg viewBox="0 0 36 36" fill="none"><line x1="18" y1="18" x2="8" y2="9" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><line x1="18" y1="18" x2="28" y2="9" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><line x1="18" y1="18" x2="8" y2="27" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><line x1="18" y1="18" x2="28" y2="27" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><circle cx="8" cy="9" r="2.5" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8"/><circle cx="28" cy="9" r="2.5" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8"/><circle cx="8" cy="27" r="2" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.8"/><circle cx="28" cy="27" r="2" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.8"/><polygon points="18,12.5 22.8,15.3 22.8,20.7 18,23.5 13.2,20.7 13.2,15.3" fill="rgba(255,255,255,0.12)" stroke="white" stroke-width="1.2"/><circle cx="18" cy="18" r="2.5" fill="white" opacity="0.9"/></svg></div>' +
    '<div class="chat-bubble-content">' +
    '<div class="chat-trust-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> ' + parseFloat(task.trustScoreAtStart || 0).toFixed(1) + ' ' + escapeHtml(task.sandboxLevel || '') + '</div>' +
    resultSnippet +
    '<div class="chat-bubble-footer">' +
    '<span>' + statusText + '</span>' +
    '<span>' + steps + ' steps</span>' +
    '<span>' + duration + '</span>' +
    '<span style="cursor:pointer;color:#818cf8;" onclick="openTaskDetail(\'' + escapeHtml(task.id) + '\')">details</span>' +
    '</div></div>';

  messagesEl.appendChild(bubble);
}

// ============================================================================
// Chat — Send Message
// ============================================================================

async function handleSend() {
  var input = document.getElementById('agentChatInput');
  var sendBtn = document.getElementById('agentChatSend');
  var goal = input ? input.value.trim() : '';
  if (!goal) return;

  // Disable input
  if (input) { input.value = ''; input.style.height = 'auto'; }
  if (sendBtn) sendBtn.disabled = true;

  // Add user bubble
  addUserBubble(goal);

  // Create agent bubble with thinking state
  var bubbleEl = addAgentBubble();

  try {
    var res = await DAT_API.agent.createTask({ goal: goal });

    if (!res || !res.success) {
      showBubbleError(bubbleEl, 'Failed to create task: ' + (res?.error || 'Unknown error'));
      if (sendBtn) sendBtn.disabled = false;
      return;
    }

    var taskId = res.data.id;
    bubbleEl.dataset.taskId = taskId;

    // Set trust badge from task creation response
    var trustBadge = bubbleEl.querySelector('.chat-trust-badge');
    if (trustBadge) {
      trustBadge.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> ' +
        parseFloat(res.data.trustScoreAtStart || 0).toFixed(1) + ' ' + escapeHtml(res.data.sandboxLevel || '');
    }

    // Open SSE stream
    openStream(taskId, bubbleEl);

  } catch (err) {
    showBubbleError(bubbleEl, err.message || 'Failed to create task');
    if (sendBtn) sendBtn.disabled = false;
  }
}

// ============================================================================
// Chat — Bubble Creation
// ============================================================================

function addUserBubble(text) {
  var messagesEl = document.getElementById('agentChatMessages');
  if (!messagesEl) return;

  // Remove welcome message on first send
  var welcome = messagesEl.querySelector('.chat-welcome');
  if (welcome) welcome.remove();

  var bubble = document.createElement('div');
  bubble.className = 'chat-bubble user';
  bubble.innerHTML =
    '<div class="chat-bubble-content">' + escapeHtml(text) + '</div>';

  messagesEl.appendChild(bubble);
  scrollToBottom();
}

function addAgentBubble() {
  var messagesEl = document.getElementById('agentChatMessages');
  if (!messagesEl) return null;

  var bubble = document.createElement('div');
  bubble.className = 'chat-bubble agent';
  bubble.innerHTML =
    '<div class="chat-bubble-icon"><svg viewBox="0 0 36 36" fill="none"><line x1="18" y1="18" x2="8" y2="9" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><line x1="18" y1="18" x2="28" y2="9" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><line x1="18" y1="18" x2="8" y2="27" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><line x1="18" y1="18" x2="28" y2="27" stroke="rgba(255,255,255,0.35)" stroke-width="1"/><circle cx="8" cy="9" r="2.5" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8"/><circle cx="28" cy="9" r="2.5" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8"/><circle cx="8" cy="27" r="2" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.8"/><circle cx="28" cy="27" r="2" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.8"/><polygon points="18,12.5 22.8,15.3 22.8,20.7 18,23.5 13.2,20.7 13.2,15.3" fill="rgba(255,255,255,0.12)" stroke="white" stroke-width="1.2"/><circle cx="18" cy="18" r="2.5" fill="white" opacity="0.9"/></svg></div>' +
    '<div class="chat-bubble-content">' +
    '<div class="chat-trust-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> ...</div>' +
    '<div class="chat-steps-container"></div>' +
    '<div class="chat-thinking"><span>Thinking</span><span class="chat-thinking-dots"><span></span><span></span><span></span></span></div>' +
    '</div>';

  messagesEl.appendChild(bubble);
  scrollToBottom();
  return bubble;
}

// ============================================================================
// Chat — Stream Handler (WebSocket primary, SSE fallback)
// ============================================================================

/**
 * Shared event handler for both WebSocket and SSE transports.
 */
function handleStreamEvent(event, bubbleEl, ctx) {
  switch (event.type) {
    case 'init':
      // Render any catch-up steps from init event
      if (event.steps && event.steps.length > 0) {
        event.steps.forEach(function (step) {
          renderStepInBubble(bubbleEl, step);
          ctx.stepCount = step.iteration;
        });
      }
      // Check if already complete (late joiner)
      if (['completed', 'failed', 'cancelled'].includes(event.status)) {
        hideThinking(bubbleEl);
        if (event.result) showBubbleAnswer(bubbleEl, event.result);
        if (event.error) showBubbleError(bubbleEl, event.error);
        finalizeBubble(bubbleEl, ctx.stepCount, ctx.startTime);
      }
      break;

    case 'step':
      ctx.stepCount = event.step.iteration;
      renderStepInBubble(bubbleEl, event.step);
      // If step has answer, it's the final step
      if (event.step.answer) {
        hideThinking(bubbleEl);
        showBubbleAnswer(bubbleEl, event.step.answer);
      }
      // Refresh trust score on each step
      refreshStatCards();
      scrollToBottom();
      break;

    case 'status':
      if (['completed', 'failed', 'cancelled'].includes(event.status)) {
        hideThinking(bubbleEl);
        if (event.result) showBubbleAnswer(bubbleEl, event.result);
        if (event.error) showBubbleError(bubbleEl, event.error);
        finalizeBubble(bubbleEl, ctx.stepCount, ctx.startTime);
      }
      break;

    case 'complete':
      hideThinking(bubbleEl);
      if (event.result) showBubbleAnswer(bubbleEl, event.result);
      if (event.error) showBubbleError(bubbleEl, event.error);
      finalizeBubble(bubbleEl, ctx.stepCount, ctx.startTime);
      break;

    case 'approval_requested':
      renderApprovalCard(bubbleEl, event);
      scrollToBottom();
      break;

    case 'approval_resolved':
      updateApprovalCard(bubbleEl, event);
      scrollToBottom();
      break;

    case 'delegation_started':
      renderDelegationStarted(bubbleEl, event.data);
      scrollToBottom();
      break;

    case 'delegation_completed':
    case 'delegation_result':
      renderDelegationResult(bubbleEl, event.data || event, false);
      scrollToBottom();
      break;

    case 'delegation_failed':
      renderDelegationResult(bubbleEl, event.data || event, true);
      scrollToBottom();
      break;

    case 'error':
      hideThinking(bubbleEl);
      showBubbleError(bubbleEl, event.message || 'Stream connection lost');
      finalizeBubble(bubbleEl, ctx.stepCount, ctx.startTime);
      break;
  }
}

/**
 * Open a stream for a task — tries WebSocket first, falls back to SSE.
 */
function openStream(taskId, bubbleEl) {
  // Close any existing stream
  closeActiveStream();

  var ctx = { startTime: Date.now(), stepCount: 0 };

  // Try WebSocket first
  if (typeof WebSocket !== 'undefined') {
    try {
      var wsConn = DAT_API.agent.connectWebSocket(
        function onEvent(event) {
          handleStreamEvent(event, bubbleEl, ctx);
        },
        function onFallback() {
          // WebSocket failed — fall back to SSE
          openSSEStream(taskId, bubbleEl, ctx);
        }
      );

      if (wsConn.isWs && wsConn.ws) {
        activeWsConnection = wsConn;

        // Wait for WebSocket open before subscribing
        var origOnOpen = wsConn.ws.onopen;
        wsConn.ws.onopen = function() {
          if (origOnOpen) origOnOpen();
          wsConn.subscribe(taskId);
        };

        // If already open (unlikely but safe)
        if (wsConn.ws.readyState === WebSocket.OPEN) {
          wsConn.subscribe(taskId);
        }
        return;
      }
    } catch (e) {
      // WebSocket construction failed — SSE fallback below
    }
  }

  // Fallback: SSE
  openSSEStream(taskId, bubbleEl, ctx);
}

/**
 * Open SSE stream (used as fallback or primary when WS unavailable).
 */
function openSSEStream(taskId, bubbleEl, ctx) {
  activeEventSource = DAT_API.agent.streamTask(taskId, function (event) {
    handleStreamEvent(event, bubbleEl, ctx);
  });
}

/**
 * Close whichever active stream transport is open.
 */
function closeActiveStream() {
  if (activeWsConnection) {
    activeWsConnection.close();
    activeWsConnection = null;
  }
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
}

// ============================================================================
// Chat — Step Rendering
// ============================================================================

function renderStepInBubble(bubbleEl, step) {
  if (!bubbleEl) return;
  var container = bubbleEl.querySelector('.chat-steps-container');
  if (!container) return;

  // Check if step already rendered (catch-up dedup)
  var existingStep = container.querySelector('[data-iteration="' + step.iteration + '"]');
  if (existingStep) return;

  var stepEl = document.createElement('div');
  stepEl.className = 'chat-step';
  stepEl.dataset.iteration = step.iteration;

  var headerHtml = '<div class="chat-step-header" onclick="this.parentElement.classList.toggle(\'expanded\')">';
  headerHtml += '<span class="chat-step-num">' + step.iteration + '</span>';

  // Thinking text (truncated)
  var thought = (step.thought || 'Processing...').slice(0, 60);
  if ((step.thought || '').length > 60) thought += '...';
  headerHtml += '<span class="chat-step-thinking">' + escapeHtml(thought) + '</span>';

  // Action badge
  if (step.action) {
    headerHtml += '<span class="chat-step-action-badge">' + escapeHtml(step.action.tool || '') + '</span>';

    // Auth result
    if (step.authorization) {
      if (step.authorization.allowed) {
        headerHtml += '<span class="chat-step-auth allowed">&#10003;</span>';
      } else {
        headerHtml += '<span class="chat-step-auth denied">&#10007;</span>';
      }
    }
  }

  headerHtml += '</div>';

  // Expandable detail (observation)
  var detailHtml = '';
  if (step.observation) {
    var obs = step.observation.length > 1000 ? step.observation.slice(0, 1000) + '\n... (truncated)' : step.observation;
    detailHtml = '<div class="chat-step-detail">' + escapeHtml(obs) + '</div>';
  } else if (step.thought) {
    detailHtml = '<div class="chat-step-detail">' + escapeHtml(step.thought) + '</div>';
  }

  stepEl.innerHTML = headerHtml + detailHtml;
  container.appendChild(stepEl);

  scrollToBottom();
}

// ============================================================================
// Chat — Bubble Updates
// ============================================================================

function hideThinking(bubbleEl) {
  if (!bubbleEl) return;
  var thinking = bubbleEl.querySelector('.chat-thinking');
  if (thinking) thinking.remove();
}

function showBubbleAnswer(bubbleEl, answer) {
  if (!bubbleEl) return;
  var content = bubbleEl.querySelector('.chat-bubble-content');
  if (!content) return;

  // Don't duplicate answer
  if (content.querySelector('.chat-answer')) return;

  var answerEl = document.createElement('div');
  answerEl.className = 'chat-answer';
  answerEl.textContent = answer;
  content.appendChild(answerEl);
  scrollToBottom();
}

function showBubbleError(bubbleEl, errorMsg) {
  if (!bubbleEl) return;
  hideThinking(bubbleEl);
  var content = bubbleEl.querySelector('.chat-bubble-content');
  if (!content) return;

  // Don't duplicate error
  if (content.querySelector('.chat-error')) return;

  var errorEl = document.createElement('div');
  errorEl.className = 'chat-error';
  errorEl.textContent = errorMsg;
  content.appendChild(errorEl);
  scrollToBottom();
}

function finalizeBubble(bubbleEl, stepCount, startTime) {
  if (!bubbleEl) return;
  var content = bubbleEl.querySelector('.chat-bubble-content');
  if (!content) return;

  // Don't duplicate footer
  if (content.querySelector('.chat-bubble-footer')) return;

  var duration = formatDuration(Date.now() - startTime);
  var taskId = bubbleEl.dataset.taskId;

  var footer = document.createElement('div');
  footer.className = 'chat-bubble-footer';
  footer.innerHTML =
    '<span>' + stepCount + ' step' + (stepCount !== 1 ? 's' : '') + '</span>' +
    '<span>' + duration + '</span>' +
    (taskId ? '<span style="cursor:pointer;color:#818cf8;" onclick="openTaskDetail(\'' + escapeHtml(taskId) + '\')">details</span>' : '');

  content.appendChild(footer);

  // Re-enable send button
  var sendBtn = document.getElementById('agentChatSend');
  if (sendBtn) sendBtn.disabled = false;

  // Close the event source
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }

  // Refresh stat cards and history
  refreshStatCards();
  refreshHistory();

  scrollToBottom();
}

async function refreshHistory() {
  try {
    var res = await DAT_API.agent.listTasks({ limit: 20 });
    if (res && res.success) renderContextHistory(res.data || []);
  } catch (e) {
    // silent
  }
}

// ============================================================================
// Task Detail Modal (kept for history/details)
// ============================================================================

async function openTaskDetail(taskId) {
  var modal = document.getElementById('taskDetailModal');
  if (modal) modal.classList.add('active');

  var bodyEl = document.getElementById('taskModalBody');
  if (bodyEl) bodyEl.innerHTML = '<div class="skeleton skeleton-cell w-3-4" style="height:200px;"></div>';

  try {
    var res = await DAT_API.agent.getTask(taskId);
    if (!res || !res.success) {
      bodyEl.innerHTML = '<p style="color:#f87171;">Failed to load task details</p>';
      return;
    }
    var task = res.data;

    var titleEl = document.getElementById('taskModalTitle');
    if (titleEl) titleEl.textContent = 'Task: ' + (task.goal || '').slice(0, 50) + ((task.goal || '').length > 50 ? '...' : '');

    var html = '';

    // Meta row
    html += '<div class="task-meta-row">';
    html += renderMetaItem('Status', '<span class="task-status ' + (task.status || 'pending') + '"><span class="task-status-dot"></span>' + formatStatus(task.status) + '</span>');
    html += renderMetaItem('Sandbox', '<span class="sandbox-' + (task.sandboxLevel || 'strict').toLowerCase() + '">' + escapeHtml(task.sandboxLevel || '--') + '</span>');
    html += renderMetaItem('Trust at Start', parseFloat(task.trustScoreAtStart || 0).toFixed(1));
    html += renderMetaItem('Steps', (task.currentIteration || (task.steps ? task.steps.length : 0)) + '/' + (task.maxIterations || '?'));
    if (task.completedAt && task.createdAt) {
      html += renderMetaItem('Duration', formatDuration(new Date(task.completedAt).getTime() - new Date(task.createdAt).getTime()));
    }
    html += renderMetaItem('Created', formatRelativeTime(task.createdAt));
    html += '</div>';

    // Goal
    html += '<div class="task-goal-text">' + escapeHtml(task.goal || '') + '</div>';

    // Step timeline
    if (task.steps && task.steps.length > 0) {
      html += '<h3 style="font-size:0.875rem;font-weight:600;margin-bottom:var(--space-md);color:var(--color-text);">Execution Trace</h3>';
      html += '<div class="step-timeline">';

      task.steps.forEach(function (step, i) {
        var isComplete = step.isComplete || false;
        html += '<div class="step-item' + (isComplete ? ' step-complete' : '') + '">';
        html += '<div class="step-number">' + (step.iteration || (i + 1)) + '</div>';
        if (step.thought) {
          html += '<div class="step-section"><div class="step-label">Thought</div><div class="step-thought">' + escapeHtml(step.thought) + '</div></div>';
        }
        if (step.action) {
          html += '<div class="step-section"><div class="step-label">Action</div>';
          html += '<span class="step-action">' + escapeHtml(step.action.tool || '--') + '</span>';
          if (step.authorization) {
            if (step.authorization.allowed) {
              html += '<span class="step-auth allowed">&#10003; allowed</span>';
            } else {
              html += '<span class="step-auth denied">&#10007; denied' + (step.authorization.reason ? ': ' + escapeHtml(step.authorization.reason) : '') + '</span>';
            }
          }
          if (step.action.arguments) {
            html += '<div style="margin-top:4px;"><code style="font-size:0.7rem;color:var(--color-text-tertiary);word-break:break-all;">' + escapeHtml(JSON.stringify(step.action.arguments)) + '</code></div>';
          }
          html += '</div>';
        }
        if (step.observation) {
          var obs = step.observation.length > 2000 ? step.observation.slice(0, 2000) + '\n... (truncated)' : step.observation;
          html += '<div class="step-section"><div class="step-label">Observation</div><div class="step-observation">' + escapeHtml(obs) + '</div></div>';
        }
        if (step.answer) {
          html += '<div class="step-section"><div class="step-label">Answer</div><div class="step-answer">' + escapeHtml(step.answer) + '</div></div>';
        }
        if (step.durationMs) {
          html += '<div class="step-duration">' + formatDuration(step.durationMs) + '</div>';
        }
        html += '</div>';
      });
      html += '</div>';
    }

    // Result or Error
    if (task.result) {
      html += '<div class="task-result-section success"><div class="task-result-label">Result</div><div class="task-result-content">' + escapeHtml(task.result) + '</div></div>';
    }
    if (task.error) {
      html += '<div class="task-result-section error"><div class="task-result-label">Error</div><div class="task-result-content">' + escapeHtml(task.error) + '</div></div>';
    }

    bodyEl.innerHTML = html;
  } catch (err) {
    bodyEl.innerHTML = '<p style="color:#f87171;">Error loading task: ' + escapeHtml(err.message || 'Unknown error') + '</p>';
  }
}

function closeTaskModal() {
  var modal = document.getElementById('taskDetailModal');
  if (modal) modal.classList.remove('active');
}

// Close modal on overlay click
document.addEventListener('click', function (e) {
  var modal = document.getElementById('taskDetailModal');
  if (modal && modal.classList.contains('active') && e.target === modal) {
    closeTaskModal();
  }
});

// Close modal on Escape key
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    var modal = document.getElementById('taskDetailModal');
    if (modal && modal.classList.contains('active')) {
      closeTaskModal();
    }
  }
});

function renderMetaItem(label, value) {
  return '<div class="task-meta-item"><span class="task-meta-label">' + label + '</span><span class="task-meta-value">' + value + '</span></div>';
}

// ============================================================================
// Chat — Approval Cards
// ============================================================================

function renderApprovalCard(bubbleEl, event) {
  if (!bubbleEl) return;
  var container = bubbleEl.querySelector('.chat-steps-container');
  if (!container) return;

  // Don't duplicate
  if (container.querySelector('[data-approval-id="' + event.approvalId + '"]')) return;

  var card = document.createElement('div');
  card.className = 'approval-card pending';
  card.dataset.approvalId = event.approvalId;

  var riskClass = (event.riskLevel || 'medium').toLowerCase();
  var argsStr = '';
  try {
    argsStr = JSON.stringify(event.args || {}, null, 2);
    if (argsStr.length > 200) argsStr = argsStr.slice(0, 200) + '\n...';
  } catch (e) { argsStr = '{}'; }

  card.innerHTML =
    '<div class="approval-card-header">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>' +
    '<span class="approval-card-title">Approval Required</span>' +
    '<span class="approval-card-risk ' + riskClass + '">' + escapeHtml(event.riskLevel || 'medium') + '</span>' +
    '</div>' +
    '<div class="approval-card-body">' +
    '<div class="approval-card-tool"><strong>Tool:</strong> ' + escapeHtml(event.tool || '') + '</div>' +
    '<div class="approval-card-reason">' + escapeHtml(event.reason || '') + '</div>' +
    '<div class="approval-card-args"><code>' + escapeHtml(argsStr) + '</code></div>' +
    '</div>' +
    '<div class="approval-card-actions">' +
    '<button class="approval-btn approve" onclick="handleApproval(\'' + escapeHtml(event.taskId) + '\', \'' + escapeHtml(event.approvalId) + '\', \'approved\', this)">Approve</button>' +
    '<button class="approval-btn reject" onclick="handleApproval(\'' + escapeHtml(event.taskId) + '\', \'' + escapeHtml(event.approvalId) + '\', \'rejected\', this)">Reject</button>' +
    '</div>';

  container.appendChild(card);
  scrollToBottom();
}

function updateApprovalCard(bubbleEl, event) {
  if (!bubbleEl) return;
  var card = bubbleEl.querySelector('[data-approval-id="' + event.approvalId + '"]');
  if (!card) return;

  // Update card state
  card.className = 'approval-card ' + (event.status === 'approved' ? 'approved' : 'rejected');

  // Replace actions with result
  var actions = card.querySelector('.approval-card-actions');
  if (actions) {
    var label = event.status === 'approved' ? 'Approved' : 'Rejected';
    var reasonExtra = event.reason === 'timeout' ? ' (timed out)' : '';
    actions.innerHTML =
      '<span class="approval-result ' + event.status + '">' + label + reasonExtra + '</span>';
  }
}

async function handleApproval(taskId, approvalId, status, btnEl) {
  // Disable both buttons in the card
  var card = btnEl ? btnEl.closest('.approval-card') : null;
  if (card) {
    var btns = card.querySelectorAll('.approval-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].disabled = true;
      btns[i].style.opacity = '0.5';
    }
  }

  try {
    // Try WebSocket first for lower latency, fall back to HTTP
    var sentViaWs = false;
    if (activeWsConnection && activeWsConnection.isWs) {
      if (status === 'approved') {
        sentViaWs = activeWsConnection.approve(taskId, approvalId);
      } else {
        sentViaWs = activeWsConnection.reject(taskId, approvalId);
      }
    }

    if (!sentViaWs) {
      await DAT_API.agent.respondToApproval(taskId, approvalId, status);
    }

    // Update card immediately (stream event will also arrive but this is instant feedback)
    if (card) {
      card.className = 'approval-card ' + (status === 'approved' ? 'approved' : 'rejected');
      var actions = card.querySelector('.approval-card-actions');
      if (actions) {
        actions.innerHTML =
          '<span class="approval-result ' + status + '">' + (status === 'approved' ? 'Approved' : 'Rejected') + '</span>';
      }
    }
  } catch (err) {
    showNotification('Failed to respond: ' + (err.message || 'Unknown error'), 'error');
    // Re-enable buttons
    if (card) {
      var btns2 = card.querySelectorAll('.approval-btn');
      for (var j = 0; j < btns2.length; j++) {
        btns2[j].disabled = false;
        btns2[j].style.opacity = '1';
      }
    }
  }
}

// ============================================================================
// Chat — Delegation Rendering (Phase 4/4B)
// ============================================================================

function renderDelegationStarted(bubbleEl, data) {
  if (!bubbleEl) return;
  var container = bubbleEl.querySelector('.chat-steps-container');
  if (!container) return;

  var card = document.createElement('div');
  var delegId = (data && data.delegationId) ? data.delegationId.slice(0, 8) : '???';
  card.className = 'delegation-card started';
  card.setAttribute('data-delegation-id', (data && data.delegationId) || '');
  card.style.cssText = 'margin:8px 0;padding:12px 16px;border-radius:10px;font-size:13px;' +
    'border:1px solid rgba(99,102,241,0.3);background:rgba(99,102,241,0.08);';

  var html = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">' +
    '<span class="delegation-spinner" style="display:inline-block;width:14px;height:14px;border:2px solid rgba(99,102,241,0.3);' +
    'border-top-color:#6366f1;border-radius:50%;animation:spin 1s linear infinite;"></span>' +
    '<span style="color:#6366f1;font-weight:600;">Delegation Started</span>' +
    '<span style="color:#64748b;font-size:11px;">(' + delegId + ')</span></div>';

  if (data && data.effectiveTrust) {
    html += '<div style="color:#94a3b8;font-size:12px;">Effective Trust: ' + data.effectiveTrust + '</div>';
  }
  html += '<div style="color:#94a3b8;font-size:12px;margin-top:2px;">Running in background — agent continues working</div>';

  card.innerHTML = html;
  container.appendChild(card);
}

function renderDelegationResult(bubbleEl, data, isError) {
  if (!bubbleEl) return;
  var container = bubbleEl.querySelector('.chat-steps-container');
  if (!container) return;

  // Phase 4B: Update existing started card if delegation ID matches
  var delegationId = data && data.delegationId;
  if (delegationId) {
    var existingCard = container.querySelector('.delegation-card[data-delegation-id="' + delegationId + '"]');
    if (existingCard) {
      container.removeChild(existingCard);
    }
  }

  var card = document.createElement('div');
  card.className = 'delegation-card ' + (isError ? 'failed' : 'completed');
  if (delegationId) card.setAttribute('data-delegation-id', delegationId);
  card.style.cssText = 'margin:8px 0;padding:12px 16px;border-radius:10px;font-size:13px;' +
    'border:1px solid ' + (isError ? 'rgba(239,68,68,0.3)' : 'rgba(139,92,246,0.3)') + ';' +
    'background:' + (isError ? 'rgba(239,68,68,0.08)' : 'rgba(139,92,246,0.08)') + ';';

  var icon = isError ? '✗' : '✓';
  var title = isError ? 'Delegation Failed' : 'Delegation Completed';
  var color = isError ? '#ef4444' : '#8b5cf6';

  var html = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">' +
    '<span style="color:' + color + ';font-weight:600;">' + icon + ' ' + title + '</span></div>';

  if (data) {
    if (data.effectiveTrust) {
      html += '<div style="color:#94a3b8;font-size:12px;">Effective Trust: ' + data.effectiveTrust + ' | Steps: ' + (data.stepsUsed || 0) + '</div>';
    }
    if (data.result) {
      html += '<div style="margin-top:6px;color:#e2e8f0;font-size:12px;white-space:pre-wrap;">' + escapeHtml((data.result || '').slice(0, 500)) + '</div>';
    }
    if (data.error) {
      html += '<div style="margin-top:6px;color:#ef4444;font-size:12px;">' + escapeHtml(data.error) + '</div>';
    }
    if (data.durationMs) {
      html += '<div style="color:#64748b;font-size:11px;margin-top:4px;">' + (data.durationMs / 1000).toFixed(1) + 's</div>';
    }
  }

  card.innerHTML = html;
  container.appendChild(card);
}

// ============================================================================
// Utilities
// ============================================================================

function fillPrompt(text) {
  var input = document.getElementById('agentChatInput');
  if (input) {
    input.value = text;
    input.focus();
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }
}

function scrollToBottom() {
  var messagesEl = document.getElementById('agentChatMessages');
  if (messagesEl) {
    requestAnimationFrame(function () {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function truncateDid(did) {
  if (!did || did.length <= 30) return did || '';
  return did.slice(0, 20) + '...' + did.slice(-8);
}

function formatStatus(status) {
  if (!status) return 'Unknown';
  return status.replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
}

function formatDuration(ms) {
  if (!ms || ms < 0) return '--';
  if (ms < 1000) return ms + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
  if (ms < 3600000) return Math.floor(ms / 60000) + 'm ' + Math.floor((ms % 60000) / 1000) + 's';
  return Math.floor(ms / 3600000) + 'h ' + Math.floor((ms % 3600000) / 60000) + 'm';
}

function formatRelativeTime(dateStr) {
  if (!dateStr) return '--';
  var now = Date.now();
  var then = new Date(dateStr).getTime();
  var diff = now - then;
  if (diff < 0) return 'just now';
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
  if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
  if (diff < 604800000) return Math.floor(diff / 86400000) + 'd ago';
  return new Date(dateStr).toLocaleDateString();
}

function getTrustColor(score) {
  if (score >= 70) return '#22c55e';
  if (score >= 50) return '#f59e0b';
  if (score >= 30) return '#f97316';
  return '#ef4444';
}

function getTrustGradient(score) {
  if (score >= 70) return 'linear-gradient(90deg, #22c55e, #4ade80)';
  if (score >= 50) return 'linear-gradient(90deg, #f59e0b, #fbbf24)';
  if (score >= 30) return 'linear-gradient(90deg, #f97316, #fb923c)';
  return 'linear-gradient(90deg, #ef4444, #f87171)';
}

function showNotification(message, type) {
  var existing = document.querySelector('.agent-notification');
  if (existing) existing.remove();

  var el = document.createElement('div');
  el.className = 'agent-notification ' + (type || 'info');
  el.textContent = message;
  document.body.appendChild(el);

  setTimeout(function () {
    if (el.parentNode) el.remove();
  }, 4000);
}

// ============================================================================
// Bridge Live Activity Stream (SSE)
// ============================================================================

var bridgeLogEntryCount = 0;
var BRIDGE_MAX_LOG_ENTRIES = 50;
var activeBridgeAppId = null;
var activeBridgeAuthHeader = null;

async function loadBridgeActivity() {
  try {
    if (!window.DAT_API || !DAT_API.connectedApps) return;
    var response = await DAT_API.connectedApps.list();
    if (response.success && response.data) {
      initBridgeActivityStream(response.data);
    }
  } catch (e) {
    // Silent — bridge activity is optional
  }
}

function initBridgeActivityStream(apps) {
  var section = document.getElementById('bridgeActivitySection');
  if (!section) return;

  // Find a bridge/connector app — check localStorage first, then fall back to API data
  var bridgeApp = null;
  var BRIDGE_APP_NAMES = ['dat-desktop', 'local-bridge', 'dat-browser'];
  for (var i = 0; i < apps.length; i++) {
    if (!apps[i].enabled) continue;
    var auth = localStorage.getItem('dat_bridge_auth_' + apps[i].id);
    var url = localStorage.getItem('dat_bridge_url_' + apps[i].id);
    if (auth && url) {
      bridgeApp = { id: apps[i].id, serverUrl: url, authHeader: auth };
      break;
    }
    // Fall back to serverUrl from API for auto-registered bridges (SSE doesn't require auth)
    if (BRIDGE_APP_NAMES.indexOf(apps[i].name) !== -1 && apps[i].serverUrl) {
      bridgeApp = { id: apps[i].id, serverUrl: apps[i].serverUrl, authHeader: '' };
      break;
    }
  }

  if (!bridgeApp) {
    section.style.display = 'none';
    closeBridgeStream();
    return;
  }

  activeBridgeAppId = bridgeApp.id;
  activeBridgeAuthHeader = bridgeApp.authHeader;
  section.style.display = '';
  connectBridgeStream(bridgeApp.serverUrl, bridgeApp.authHeader);

  // Wire up clear button
  var clearBtn = document.getElementById('bridgeActivityClear');
  if (clearBtn) {
    clearBtn.onclick = function () {
      var log = document.getElementById('bridgeActivityLog');
      if (log) {
        log.innerHTML = '<div class="bridge-activity-empty">Cleared — waiting for events...</div>';
        bridgeLogEntryCount = 0;
      }
    };
  }

  // Wire up Update URL button
  var updateUrlBtn = document.getElementById('bridgeActivityUpdateUrl');
  var urlEditor = document.getElementById('bridgeUrlEditor');
  var urlInput = document.getElementById('bridgeUrlInput');
  var urlSaveBtn = document.getElementById('bridgeUrlSave');
  var urlCancelBtn = document.getElementById('bridgeUrlCancel');

  if (updateUrlBtn) {
    updateUrlBtn.onclick = function () {
      if (urlEditor) urlEditor.style.display = 'flex';
      if (urlInput) {
        var currentUrl = localStorage.getItem('dat_bridge_url_' + activeBridgeAppId) || '';
        urlInput.value = currentUrl;
        urlInput.select();
      }
    };
  }

  if (urlSaveBtn) {
    urlSaveBtn.onclick = async function () {
      var newUrl = (urlInput.value || '').trim().replace(/\/$/, '');
      if (!newUrl) {
        showAgentNotification('Enter a URL', 'error');
        return;
      }

      // Update localStorage
      localStorage.setItem('dat_bridge_url_' + activeBridgeAppId, newUrl);

      // Update backend so agent uses new URL too
      try {
        urlSaveBtn.textContent = 'Connecting...';
        urlSaveBtn.disabled = true;
        await DAT_API.connectedApps.update(activeBridgeAppId, { serverUrl: newUrl });
      } catch (e) {
        console.warn('Backend URL update failed (SSE will still work):', e.message);
      } finally {
        urlSaveBtn.textContent = 'Connect';
        urlSaveBtn.disabled = false;
      }

      // Hide editor and reconnect
      if (urlEditor) urlEditor.style.display = 'none';
      connectBridgeStream(newUrl, activeBridgeAuthHeader);
      showAgentNotification('Bridge URL updated', 'success');
    };
  }

  if (urlCancelBtn) {
    urlCancelBtn.onclick = function () {
      if (urlEditor) urlEditor.style.display = 'none';
    };
  }
}

// Use fetch()-based SSE instead of native EventSource so we can set custom
// headers. ngrok free tier serves an interstitial HTML page for browser
// requests unless the "ngrok-skip-browser-warning" header is present.
// Native EventSource cannot set custom headers, causing permanent
// "Disconnected — retrying..." on ngrok URLs.

var bridgeAbortController = null;
var bridgeReconnectTimer = null;
var bridgeRetryCount = 0;
var BRIDGE_MAX_RETRIES = 6;

function connectBridgeStream(serverUrl, authHeader) {
  closeBridgeStream();

  var token = authHeader ? authHeader.replace(/^Bearer\s+/i, '') : '';
  var streamUrl = serverUrl.replace(/\/$/, '') + '/events' + (token ? '?token=' + encodeURIComponent(token) : '');

  var dot = document.getElementById('bridgeActivityDot');
  var status = document.getElementById('bridgeActivityStatus');
  if (status) status.textContent = 'Connecting...';
  if (dot) dot.className = 'bridge-activity-dot';

  bridgeAbortController = new AbortController();

  fetch(streamUrl, {
    headers: {
      'Accept': 'text/event-stream',
      'ngrok-skip-browser-warning': '1'
    },
    signal: bridgeAbortController.signal
  }).then(function (response) {
    if (!response.ok || !response.body) {
      throw new Error('HTTP ' + response.status);
    }
    bridgeRetryCount = 0; // Connected — reset retry counter
    var retryBtn = document.getElementById('bridgeRetryBtn');
    if (retryBtn) retryBtn.style.display = 'none';
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';

    function read() {
      reader.read().then(function (result) {
        if (result.done) {
          // Server closed — schedule reconnect
          scheduleReconnect(serverUrl, authHeader, dot, status);
          return;
        }
        buffer += decoder.decode(result.value, { stream: true });
        // Parse SSE: split on double newline, each chunk starts with "data: "
        var parts = buffer.split('\n\n');
        buffer = parts.pop(); // keep incomplete chunk
        for (var i = 0; i < parts.length; i++) {
          var line = parts[i].trim();
          if (line.indexOf('data: ') === 0) {
            try {
              var json = JSON.parse(line.slice(6));
              handleBridgeEvent(json);
            } catch (err) {
              console.error('Bridge SSE parse error:', err);
            }
          }
        }
        read();
      }).catch(function (err) {
        if (err.name !== 'AbortError') {
          scheduleReconnect(serverUrl, authHeader, dot, status);
        }
      });
    }
    read();
  }).catch(function (err) {
    if (err.name !== 'AbortError') {
      if (dot) dot.className = 'bridge-activity-dot error';
      if (status) status.textContent = 'Disconnected — retrying...';
      scheduleReconnect(serverUrl, authHeader, dot, status);
    }
  });
}

function scheduleReconnect(serverUrl, authHeader, dot, status) {
  bridgeRetryCount++;
  if (dot) dot.className = 'bridge-activity-dot error';

  if (bridgeRetryCount > BRIDGE_MAX_RETRIES) {
    // Stop retrying — show actionable message with retry button
    if (status) status.textContent = 'Bridge offline';
    var retryBtn = document.getElementById('bridgeRetryBtn');
    if (retryBtn) {
      retryBtn.style.display = 'inline';
      retryBtn.onclick = function () {
        bridgeRetryCount = 0;
        retryBtn.style.display = 'none';
        connectBridgeStream(serverUrl, authHeader);
      };
    }
    return;
  }

  // Exponential backoff: 5s, 5s, 10s, 15s, 15s, 15s
  var delay = bridgeRetryCount <= 2 ? 5000 : 15000;
  if (status) status.textContent = 'Disconnected — retry ' + bridgeRetryCount + '/' + BRIDGE_MAX_RETRIES + '...';
  bridgeReconnectTimer = setTimeout(function () {
    connectBridgeStream(serverUrl, authHeader);
  }, delay);
}

function closeBridgeStream() {
  if (bridgeAbortController) {
    bridgeAbortController.abort();
    bridgeAbortController = null;
  }
  if (bridgeReconnectTimer) {
    clearTimeout(bridgeReconnectTimer);
    bridgeReconnectTimer = null;
  }
}

function handleBridgeEvent(event) {
  var dot = document.getElementById('bridgeActivityDot');
  var status = document.getElementById('bridgeActivityStatus');

  switch (event.type) {
    case 'connected':
      if (dot) dot.className = 'bridge-activity-dot connected';
      if (status) status.textContent = event.hostname || 'Connected';
      appendBridgeLog(
        '<span class="bridge-entry-icon success">●</span>' +
        '<span class="bridge-entry-text">Connected — ' + event.tools + ' tools, v' + event.version + '</span>'
      , event.timestamp);
      break;

    case 'tool_start':
      appendBridgeLog(
        '<span class="bridge-entry-tool">' + escapeHtml(event.tool) + '</span>' +
        '<span class="bridge-entry-icon running">⏳</span>' +
        '<span class="bridge-entry-text">executing...</span>'
      , event.timestamp);
      break;

    case 'tool_complete':
      appendBridgeLog(
        '<span class="bridge-entry-tool">' + escapeHtml(event.tool) + '</span>' +
        '<span class="bridge-entry-icon success">✓</span>' +
        '<span class="bridge-entry-text">' + escapeHtml((event.preview || '').split('\n')[0]) + '</span>' +
        '<span class="bridge-entry-duration">' + event.durationMs + 'ms</span>'
      , event.timestamp);
      break;

    case 'tool_error':
      appendBridgeLog(
        '<span class="bridge-entry-tool">' + escapeHtml(event.tool) + '</span>' +
        '<span class="bridge-entry-icon error">✗</span>' +
        '<span class="bridge-entry-text">' + escapeHtml(event.error || event.preview || 'Failed') + '</span>' +
        '<span class="bridge-entry-duration">' + event.durationMs + 'ms</span>'
      , event.timestamp);
      break;

    case 'heartbeat':
      // Silent — keeps connection alive
      break;
  }
}

function appendBridgeLog(contentHtml, timestamp) {
  var log = document.getElementById('bridgeActivityLog');
  if (!log) return;

  // Remove "waiting" placeholder
  var empty = log.querySelector('.bridge-activity-empty');
  if (empty) empty.remove();

  // Format time
  var time = '';
  if (timestamp) {
    var d = new Date(timestamp);
    time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  var entry = document.createElement('div');
  entry.className = 'bridge-activity-entry';
  entry.innerHTML = '<span class="bridge-entry-time">' + time + '</span>' + contentHtml;
  log.appendChild(entry);

  // Auto-scroll
  log.scrollTop = log.scrollHeight;

  // Cap entries
  bridgeLogEntryCount++;
  if (bridgeLogEntryCount > BRIDGE_MAX_LOG_ENTRIES) {
    var first = log.querySelector('.bridge-activity-entry');
    if (first) first.remove();
    bridgeLogEntryCount--;
  }
}

// Clean up SSE on page unload
window.addEventListener('beforeunload', closeBridgeStream);
