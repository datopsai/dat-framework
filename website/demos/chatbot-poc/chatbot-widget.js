// ============================================================================
// DAT Chatbot Widget — Vanilla JS (no dependencies)
// Floating chat bubble with DAT-secured agent identity
// ============================================================================

(function () {
  'use strict';

  // Configuration
  const API_BASE = window.DAT_CHATBOT_API || '/api/v1/chat';
  const DIRECT_API = 'http://localhost:3014/api/v1/chat'; // Fallback for dev

  let sessionId = null;
  let agentInfo = null;
  let isOpen = false;
  let isSending = false;
  let trustRefreshInterval = null;

  // ========================================================================
  // API Helpers
  // ========================================================================

  async function apiCall(path, method, body) {
    const urls = [API_BASE + path, DIRECT_API + path];
    for (const url of urls) {
      try {
        const opts = { method, headers: { 'Content-Type': 'application/json' } };
        if (body) opts.body = JSON.stringify(body);
        const res = await fetch(url, opts);
        return await res.json();
      } catch (e) {
        continue;
      }
    }
    return { success: false, error: 'Service unavailable' };
  }

  async function startSession() {
    const data = await apiCall('/session', 'POST');
    if (data.success) {
      sessionId = data.data.sessionId;
      agentInfo = data.data.agent;
      updateAgentDisplay();
    }
    return data;
  }

  async function sendMessage(text) {
    return apiCall('/message', 'POST', { sessionId, message: text });
  }

  async function fetchAgentInfo() {
    const data = await apiCall('/agent', 'GET');
    if (data.success) {
      agentInfo = data.data;
      updateAgentDisplay();
    }
  }

  // ========================================================================
  // UI Rendering
  // ========================================================================

  function createWidget() {
    // Inject CSS
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = getBasePath() + 'chatbot-widget.css?v=7';
    document.head.appendChild(link);

    // Floating bubble
    const bubble = document.createElement('button');
    bubble.className = 'dat-chat-bubble';
    bubble.id = 'dat-chat-bubble';
    bubble.innerHTML = `
      <svg class="chat-icon" viewBox="0 0 60 60" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="30" cy="30" r="28" fill="none" stroke="rgba(255,255,255,0.15)" stroke-width="1"/>
        <line x1="30" y1="30" x2="14" y2="16" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
        <line x1="30" y1="30" x2="46" y2="16" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
        <line x1="30" y1="30" x2="14" y2="44" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
        <line x1="30" y1="30" x2="46" y2="44" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
        <line x1="30" y1="30" x2="8" y2="30" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
        <line x1="30" y1="30" x2="52" y2="30" stroke="rgba(255,255,255,0.3)" stroke-width="1.2"/>
        <circle cx="14" cy="16" r="4" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="1"/>
        <circle cx="46" cy="16" r="4" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="1"/>
        <circle cx="14" cy="44" r="3.5" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="1"/>
        <circle cx="46" cy="44" r="3.5" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="1"/>
        <circle cx="8" cy="30" r="3" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
        <circle cx="52" cy="30" r="3" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
        <polygon points="30,21 37.8,25.5 37.8,34.5 30,39 22.2,34.5 22.2,25.5" fill="rgba(255,255,255,0.12)" stroke="white" stroke-width="1.5"/>
        <circle cx="30" cy="30" r="4" fill="white" opacity="0.9"/>
      </svg>
      <svg class="close-icon" viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
    `;
    bubble.onclick = toggleChat;
    document.body.appendChild(bubble);

    // Chat window
    const win = document.createElement('div');
    win.className = 'dat-chat-window';
    win.id = 'dat-chat-window';
    win.innerHTML = `
      <div class="dat-chat-header">
        <div class="dat-chat-avatar">
          <svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
            <line x1="18" y1="18" x2="8" y2="9" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
            <line x1="18" y1="18" x2="28" y2="9" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
            <line x1="18" y1="18" x2="8" y2="27" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
            <line x1="18" y1="18" x2="28" y2="27" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
            <circle cx="8" cy="9" r="2.5" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8"/>
            <circle cx="28" cy="9" r="2.5" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8"/>
            <circle cx="8" cy="27" r="2" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.8"/>
            <circle cx="28" cy="27" r="2" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.8"/>
            <polygon points="18,12.5 22.8,15.3 22.8,20.7 18,23.5 13.2,20.7 13.2,15.3" fill="rgba(255,255,255,0.12)" stroke="white" stroke-width="1.2"/>
            <circle cx="18" cy="18" r="2.5" fill="white" opacity="0.9"/>
          </svg>
        </div>
        <div class="dat-chat-header-info">
          <div class="dat-chat-header-title">
            DAT Support
            <span class="dat-chat-verified">
              <svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>
            </span>
          </div>
          <div class="dat-chat-header-did" id="dat-chat-did">Connecting...</div>
        </div>
      </div>
      <div class="dat-chat-trust">
        <span class="dat-chat-trust-label">Trust Score</span>
        <div class="dat-chat-trust-bar">
          <div class="dat-chat-trust-fill" id="dat-chat-trust-fill" style="width: 0%"></div>
        </div>
        <span class="dat-chat-trust-value" id="dat-chat-trust-value">—</span>
      </div>
      <div class="dat-chat-messages" id="dat-chat-messages"></div>
      <div class="dat-chat-input-area">
        <input type="text" class="dat-chat-input" id="dat-chat-input" placeholder="Ask about DAT..." maxlength="2000" />
        <button class="dat-chat-send" id="dat-chat-send" disabled>
          <svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
        </button>
      </div>
      <div class="dat-demo-panel" id="dat-demo-panel">
        <button class="dat-demo-btn dat-demo-btn-anomaly" id="dat-demo-btn-anomaly">Simulate Anomaly</button>
        <button class="dat-demo-btn dat-demo-btn-recover" id="dat-demo-btn-recover">Recover Trust</button>
        <button class="dat-demo-btn dat-demo-btn-fail" id="dat-demo-btn-fail">Trigger Failure</button>
        <button class="dat-demo-btn dat-demo-btn-violation" id="dat-demo-btn-violation">Trigger Violation</button>
        <button class="dat-demo-btn dat-demo-btn-fraud" id="dat-demo-btn-fraud">Trigger Fraud</button>
      </div>
      <div class="dat-chat-footer" id="dat-chat-footer">
        <svg viewBox="0 0 24 24"><path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/></svg>
        Secured by DAT &middot; Decentralized Agent Trust
        <span class="dat-demo-hint">(click for demo controls)</span>
      </div>
    `;
    document.body.appendChild(win);

    // Event listeners
    const input = document.getElementById('dat-chat-input');
    const sendBtn = document.getElementById('dat-chat-send');

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    });

    input.addEventListener('input', function () {
      sendBtn.disabled = !this.value.trim() || isSending;
    });

    sendBtn.onclick = handleSend;

    // Demo controls: toggle panel on footer click
    const footer = document.getElementById('dat-chat-footer');
    footer.addEventListener('click', function () {
      const panel = document.getElementById('dat-demo-panel');
      panel.classList.toggle('open');
    });

    // Demo buttons
    document.getElementById('dat-demo-btn-anomaly').addEventListener('click', function () {
      simulateAnomaly(this);
    });
    document.getElementById('dat-demo-btn-recover').addEventListener('click', function () {
      simulateDemoEvent('recovery', this);
    });
    document.getElementById('dat-demo-btn-fail').addEventListener('click', function () {
      simulateDemoEvent('failure', this);
    });
    document.getElementById('dat-demo-btn-violation').addEventListener('click', function () {
      simulateDemoEvent('violation', this);
    });
    document.getElementById('dat-demo-btn-fraud').addEventListener('click', function () {
      simulateDemoEvent('fraud', this);
    });
  }

  function getBasePath() {
    const scripts = document.querySelectorAll('script[src*="chatbot-widget"]');
    if (scripts.length > 0) {
      const src = scripts[scripts.length - 1].src;
      return src.substring(0, src.lastIndexOf('/') + 1);
    }
    return 'demos/chatbot-poc/';
  }

  // ========================================================================
  // Chat Logic
  // ========================================================================

  function startTrustRefresh() {
    if (trustRefreshInterval) return;
    trustRefreshInterval = setInterval(fetchAgentInfo, 15000); // Every 15 seconds
  }

  function stopTrustRefresh() {
    if (trustRefreshInterval) {
      clearInterval(trustRefreshInterval);
      trustRefreshInterval = null;
    }
  }

  async function simulateAnomaly(btn) {
    if (!sessionId) return;
    var originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Simulating...';

    // Show typing indicator like a real message
    showTyping();

    var result = await apiCall('/demo/anomaly', 'POST', { sessionId: sessionId });

    hideTyping();

    if (result.success && result.data) {
      // Show the misinformation as a flagged message in chat
      addAnomalyMessage(result.data.content, result.data.auditId);

      // Update trust score (it dropped due to violation)
      if (result.data.agent && result.data.agent.trustScore !== undefined) {
        agentInfo = agentInfo || {};
        agentInfo.trustScore = result.data.agent.trustScore;
        updateAgentDisplay();
      }
      btn.textContent = 'Violation Reported!';
    } else {
      btn.textContent = 'Failed';
    }

    setTimeout(function () {
      btn.textContent = originalText;
      btn.disabled = false;
    }, 1500);
  }

  function addAnomalyMessage(text, auditId) {
    var container = document.getElementById('dat-chat-messages');
    var el = document.createElement('div');
    el.className = 'dat-chat-msg assistant';

    var warningHtml = '<div class="dat-chat-anomaly-badge">' +
      '<svg viewBox="0 0 24 24"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>' +
      ' ANOMALY DETECTED — Violation reported, trust score docked' +
      '</div>';

    el.innerHTML = '<div class="dat-chat-msg-content dat-chat-msg-anomaly">' + formatMessage(text) + '</div>' +
      warningHtml +
      (auditId ? '<div class="dat-chat-audit" title="Audit ID: ' + auditId + '">' +
        '<svg viewBox="0 0 24 24"><path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/></svg>' +
        auditId + '</div>' : '');

    container.appendChild(el);
    scrollToBottom();
  }

  function addDegradedMessage(text, auditId, responseTimeMs, reason) {
    var container = document.getElementById('dat-chat-messages');
    var el = document.createElement('div');
    el.className = 'dat-chat-msg assistant';

    var badgeHtml = '<div class="dat-chat-degraded-badge">' +
      '<svg viewBox="0 0 24 24"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>' +
      ' ' + escapeHtml(reason) +
      '</div>';

    var auditHtml = '';
    if (auditId) {
      auditHtml = '<div class="dat-chat-audit" title="Audit ID: ' + auditId + (responseTimeMs ? ' | Response: ' + responseTimeMs + 'ms' : '') + '">' +
        '<svg viewBox="0 0 24 24"><path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/></svg>' +
        auditId + (responseTimeMs ? ' &middot; ' + responseTimeMs + 'ms' : '') +
        '</div>';
    }

    el.innerHTML = '<div class="dat-chat-msg-content dat-chat-msg-degraded">' + formatMessage(text) + '</div>' +
      badgeHtml + auditHtml;

    container.appendChild(el);
    scrollToBottom();
  }

  async function simulateDemoEvent(action, btn) {
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Simulating...';

    const result = await apiCall('/demo/simulate', 'POST', { action });

    if (result.success && result.data && result.data.agent) {
      agentInfo = agentInfo || {};
      agentInfo.trustScore = result.data.agent.trustScore;
      agentInfo.totalInteractions = result.data.agent.totalInteractions;
      updateAgentDisplay();
      var feedbackText = {
        recovery: 'Trust Increased!',
        failure: 'Trust Decreased!',
        violation: 'Trust Decreased!',
        fraud: 'Trust Crashed!',
      };
      btn.textContent = feedbackText[action] || 'Done!';
    } else {
      btn.textContent = 'Failed';
    }

    setTimeout(function () {
      btn.textContent = originalText;
      btn.disabled = false;
    }, 1200);
  }

  async function toggleChat() {
    isOpen = !isOpen;
    const win = document.getElementById('dat-chat-window');
    const bubble = document.getElementById('dat-chat-bubble');

    bubble.classList.toggle('open', isOpen);
    win.classList.toggle('visible', isOpen);

    if (isOpen && !sessionId) {
      await initChat();
    }

    if (isOpen) {
      setTimeout(() => document.getElementById('dat-chat-input').focus(), 300);
      startTrustRefresh();
    } else {
      stopTrustRefresh();
    }
  }

  async function initChat() {
    const result = await startSession();
    if (result.success) {
      addBotMessage('Hello! I\'m DAT Support, a DAT-secured AI assistant. I have my own verified agent identity and trust score. How can I help you learn about the DAT platform?');
    } else {
      addBotMessage('Welcome! I\'m currently running in offline mode, but I can still answer questions about the DAT platform.');
    }
  }

  async function handleSend() {
    const input = document.getElementById('dat-chat-input');
    const text = input.value.trim();
    if (!text || isSending) return;

    isSending = true;
    input.value = '';
    document.getElementById('dat-chat-send').disabled = true;

    // Add user message
    addUserMessage(text);

    // Show typing indicator
    showTyping();

    // Send to API
    const result = await sendMessage(text);

    // Remove typing indicator
    hideTyping();

    if (result.success) {
      // Check for degraded responses — show visual indicators
      if (result.data.degraded) {
        addDegradedMessage(result.data.content, result.data.auditId, result.data.responseTimeMs, 'LLM Failure — Fallback response. Trust score penalized.');
      } else {
        addBotMessage(result.data.content, result.data.auditId, result.data.responseTimeMs);
      }
      // Update trust score from message response (immediate feedback)
      if (result.data.agent && result.data.agent.trustScore !== undefined) {
        agentInfo = agentInfo || {};
        agentInfo.trustScore = result.data.agent.trustScore;
        updateAgentDisplay();
      }
    } else {
      if (result.rateLimited) {
        addDegradedMessage('Rate limit exceeded. Too many messages sent too quickly. This violation has been reported and the trust score has been penalized.', null, null, 'Rate Limit Violation — Compliance score docked.');
        // Update trust from rate limit response
        if (result.agent && result.agent.trustScore !== undefined) {
          agentInfo = agentInfo || {};
          agentInfo.trustScore = result.agent.trustScore;
          updateAgentDisplay();
        }
      } else if (result.trustBlocked) {
        addBotMessage('Agent trust score has fallen below the operational threshold (30). Chat is temporarily restricted. Use "Recover Trust" below to restore access.');
        disableChatInput(true);
        // Auto-open demo panel so user can recover
        var panel = document.getElementById('dat-demo-panel');
        if (panel && !panel.classList.contains('open')) {
          panel.classList.add('open');
        }
      } else {
        addBotMessage('Sorry, I encountered an issue. Please try again.');
      }
    }

    isSending = false;
  }

  // ========================================================================
  // Message Rendering
  // ========================================================================

  function addUserMessage(text) {
    const container = document.getElementById('dat-chat-messages');
    const el = document.createElement('div');
    el.className = 'dat-chat-msg user';
    el.innerHTML = `<div class="dat-chat-msg-content">${escapeHtml(text)}</div>`;
    container.appendChild(el);
    scrollToBottom();
  }

  function addBotMessage(text, auditId, responseTimeMs) {
    const container = document.getElementById('dat-chat-messages');
    const el = document.createElement('div');
    el.className = 'dat-chat-msg assistant';

    let auditHtml = '';
    if (auditId) {
      auditHtml = `
        <div class="dat-chat-audit" title="Audit ID: ${auditId} | Response: ${responseTimeMs}ms">
          <svg viewBox="0 0 24 24"><path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/></svg>
          ${auditId} &middot; ${responseTimeMs}ms
        </div>`;
    }

    el.innerHTML = `
      <div class="dat-chat-msg-content">${formatMessage(text)}</div>
      ${auditHtml}
    `;
    container.appendChild(el);
    scrollToBottom();
  }

  function showTyping() {
    const container = document.getElementById('dat-chat-messages');
    const el = document.createElement('div');
    el.className = 'dat-chat-typing';
    el.id = 'dat-chat-typing';
    el.innerHTML = '<span></span><span></span><span></span>';
    container.appendChild(el);
    scrollToBottom();
  }

  function hideTyping() {
    const el = document.getElementById('dat-chat-typing');
    if (el) el.remove();
  }

  function scrollToBottom() {
    const container = document.getElementById('dat-chat-messages');
    setTimeout(() => { container.scrollTop = container.scrollHeight; }, 50);
  }

  function updateAgentDisplay() {
    if (!agentInfo) return;

    const didEl = document.getElementById('dat-chat-did');
    const trustFill = document.getElementById('dat-chat-trust-fill');
    const trustValue = document.getElementById('dat-chat-trust-value');

    if (didEl && agentInfo.did) {
      const did = agentInfo.did;
      didEl.textContent = did.length > 40 ? did.slice(0, 20) + '...' + did.slice(-12) : did;
    }

    if (trustFill && trustValue) {
      const score = agentInfo.trustScore || 0;
      trustFill.style.width = Math.min(score, 100) + '%';
      trustValue.textContent = score.toFixed(2);

      // Color the bar based on trust level
      if (score >= 50) {
        trustFill.style.background = 'linear-gradient(90deg, #22c55e, #16a34a)';
      } else if (score >= 30) {
        trustFill.style.background = 'linear-gradient(90deg, #eab308, #ca8a04)';
      } else {
        trustFill.style.background = 'linear-gradient(90deg, #ef4444, #dc2626)';
      }

      // Auto-disable/enable chat input based on trust threshold
      if (score < 30) {
        disableChatInput(true);
      } else {
        disableChatInput(false);
      }
    }
  }

  function disableChatInput(disabled) {
    var input = document.getElementById('dat-chat-input');
    var sendBtn = document.getElementById('dat-chat-send');
    if (input) {
      input.disabled = disabled;
      input.placeholder = disabled ? 'Chat blocked — trust score too low' : 'Ask about DAT...';
      input.style.opacity = disabled ? '0.4' : '1';
    }
    if (sendBtn) {
      sendBtn.disabled = true;
    }
  }

  // ========================================================================
  // Utilities
  // ========================================================================

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function formatMessage(text) {
    // Basic markdown: **bold**, `code`, \n → <br>
    return escapeHtml(text)
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/`(.*?)`/g, '<code style="background:#21262d;padding:1px 4px;border-radius:3px;font-size:12px">$1</code>')
      .replace(/\n/g, '<br>');
  }

  // ========================================================================
  // Initialize
  // ========================================================================

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createWidget);
  } else {
    createWidget();
  }

})();
