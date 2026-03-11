(function() {
  'use strict';

  // ============================================================================
  // State
  // ============================================================================
  var approvals = [];
  var currentFilter = 'pending';
  var autoRefreshTimer = null;
  var AUTO_REFRESH_INTERVAL = 10000;

  // ============================================================================
  // Init
  // ============================================================================
  async function init() {
    await loadApprovals();
    startAutoRefresh();
  }

  // ============================================================================
  // Data Loading
  // ============================================================================
  async function loadApprovals() {
    try {
      var result = await DAT_API.approvals.list({ status: currentFilter, limit: '50' });
      if (!result || !result.success) {
        console.error('Failed to load approvals:', result);
        renderEmpty();
        return;
      }

      approvals = result.data.approvals || [];
      updateStatCards(result.data);
      renderApprovals();
    } catch (err) {
      console.error('Error loading approvals:', err);
      renderEmpty();
    }
  }

  function updateStatCards(data) {
    setText('statPending', data.pendingCount || 0);
    setText('statApproved', data.approvedToday || 0);
    setText('statRejected', data.rejectedToday || 0);
    setText('statAvgResponse', formatDuration(data.avgResponseTimeMs));
  }

  function setText(id, val) {
    var el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  // ============================================================================
  // Rendering
  // ============================================================================
  function renderApprovals() {
    var tbody = document.getElementById('approvalsTableBody');
    var emptyState = document.getElementById('emptyState');
    var card = document.getElementById('approvalsCard');
    var footer = document.getElementById('approvalsFooter');
    var paginationInfo = document.getElementById('approvalsPaginationInfo');

    if (!tbody) return;

    if (approvals.length === 0) {
      renderEmpty();
      return;
    }

    card.style.display = '';
    emptyState.style.display = 'none';

    // Show footer
    if (footer) {
      footer.style.display = '';
      if (paginationInfo) paginationInfo.textContent = 'Showing ' + approvals.length + ' approval' + (approvals.length !== 1 ? 's' : '');
    }

    tbody.innerHTML = approvals.map(function(a) {
      var toolName = a.actionTool || 'unknown';
      var serverName = a.actionServer || '';
      var toolDisplay = serverName ? serverName + '/' + toolName : toolName;
      var goalTrunc = a.task ? truncateText(a.task.goal || '', 55) : 'Unknown task';
      var riskCls = a.riskLevel || getRiskClass(toolName);
      var riskLabel = riskCls.charAt(0).toUpperCase() + riskCls.slice(1);
      var timeAgo = formatRelativeTime(a.createdAt);
      var argsJson = formatArgs(a.actionArgs);
      var rowId = 'approval-' + a.id;

      // Multi-sig progress
      var required = a.requiredApprovals || 1;
      var approvedCount = a.approvalCount || 0;
      var rejectedCount = a.rejectionCount || 0;
      var requiredRoles = a.requiredRoles || [];
      var progressHtml = renderProgressDots(required, approvedCount, rejectedCount, requiredRoles);

      // Action buttons or responded time
      var actionsHtml = '';
      // Check if current user already voted on this approval
      var currentUserId = '';
      try { currentUserId = JSON.parse(localStorage.getItem('dat_user') || '{}').id || ''; } catch (e) {}
      var userAlreadyVoted = (a.votes || []).some(function(v) { return v.userId === currentUserId; });

      if (a.status === 'pending' && !userAlreadyVoted) {
        actionsHtml =
          '<div class="approval-actions">' +
            '<button class="approval-btn approve" onclick="handleApproval(\'' + a.taskId + '\', \'' + a.id + '\', \'approved\')">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>' +
              'Approve' +
            '</button>' +
            '<button class="approval-btn reject" onclick="handleApproval(\'' + a.taskId + '\', \'' + a.id + '\', \'rejected\')">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
              'Reject' +
            '</button>' +
          '</div>';
      } else if (a.status === 'pending' && userAlreadyVoted) {
        // User already voted but approval still pending (multi-sig — needs more votes)
        var myVote = (a.votes || []).find(function(v) { return v.userId === currentUserId; });
        var myDecision = myVote ? myVote.decision : '';
        var voteIcon = myDecision === 'approved'
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px;height:14px;vertical-align:middle"><polyline points="20 6 9 17 4 12"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px;height:14px;vertical-align:middle"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        actionsHtml = '<span class="responded-time" style="opacity:0.7">' + voteIcon + ' You voted ' + myDecision + '</span>';
      } else {
        var respondedTime = a.respondedAt ? formatRelativeTime(a.respondedAt) : '';
        var respondedBy = a.respondedBy || '';
        actionsHtml = '<span class="responded-time">' + respondedTime + (respondedBy ? ' by ' + escapeHtml(respondedBy) : '') + '</span>';
      }

      // Risk icon
      var riskIcon = '';
      if (riskCls === 'high') {
        riskIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
      } else if (riskCls === 'medium') {
        riskIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
      } else {
        riskIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
      }

      // Status icon
      var statusIcons = {
        pending: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
        approved: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>',
        rejected: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
      };
      var statusLabel = a.status.charAt(0).toUpperCase() + a.status.slice(1);

      // Vote list HTML for expanded row
      var votesHtml = renderVotesList(a.votes || []);

      return '<tr id="' + rowId + '" onclick="toggleArgs(\'' + a.id + '\')">' +
        '<td class="timestamp-cell" title="' + new Date(a.createdAt).toLocaleString() + '">' + timeAgo + '</td>' +
        '<td>' +
          '<div class="task-goal">' + escapeHtml(goalTrunc) + '</div>' +
          '<div class="task-meta">Step ' + (a.stepIteration || 0) + (a.task ? ' &middot; ' + escapeHtml(truncateText(a.task.id || '', 8)) : '') + '</div>' +
        '</td>' +
        '<td><span class="tool-badge" title="' + escapeHtml(toolDisplay) + '">' + escapeHtml(toolDisplay) + '</span></td>' +
        '<td><span class="risk-badge ' + riskCls + '">' + riskIcon + riskLabel + '</span></td>' +
        '<td>' + progressHtml + '</td>' +
        '<td><span class="status-badge ' + a.status + '">' + (statusIcons[a.status] || '') + statusLabel + '</span>' + (a.zkCredentialId ? ' <span class="zk-proof-badge" title="ZK-bound proof: ' + escapeHtml(a.zkCredentialId) + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;vertical-align:middle"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg> ZK</span>' : '') + '</td>' +
        '<td onclick="event.stopPropagation()">' + actionsHtml + '</td>' +
      '</tr>' +
      '<tr id="args-' + a.id + '" class="args-row" style="display: none;">' +
        '<td colspan="7">' +
          '<div class="args-content">' +
            '<div class="args-section-label">Reason</div>' +
            '<div class="args-reason">' + escapeHtml(a.reason || 'No reason provided') + '</div>' +
            '<div class="args-section-label">Tool Arguments</div>' +
            '<pre class="args-json">' + escapeHtml(argsJson) + '</pre>' +
            votesHtml +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');
  }

  function renderEmpty() {
    var card = document.getElementById('approvalsCard');
    var emptyState = document.getElementById('emptyState');
    var footer = document.getElementById('approvalsFooter');
    var emptyText = document.getElementById('emptyStateText');

    if (card) card.style.display = 'none';
    if (emptyState) emptyState.style.display = '';
    if (footer) footer.style.display = 'none';

    if (emptyText) {
      var msgs = {
        pending: 'No pending approval requests at this time. High-risk tool calls will appear here for review.',
        approved: 'No approved requests found in the current period.',
        rejected: 'No rejected requests found in the current period.',
        all: 'No approval requests found. They will appear when the agent requests permission for high-risk actions.',
      };
      emptyText.textContent = msgs[currentFilter] || msgs.all;
    }
  }

  // ============================================================================
  // Actions
  // ============================================================================
  async function handleApproval(taskId, approvalId, status) {
    var row = document.getElementById('approval-' + approvalId);
    if (row) {
      var buttons = row.querySelectorAll('.approval-btn');
      buttons.forEach(function(b) { b.disabled = true; });
    }

    try {
      var result = await DAT_API.approvals.respond(taskId, approvalId, status);
      if (result && result.success) {
        var data = result.data || {};
        if (data.resolved) {
          showNotification('Approval ' + data.status + ' (' + data.approvalCount + '/' + data.requiredApprovals + ')', status === 'approved' ? 'success' : 'info');
        } else {
          showNotification('Vote recorded (' + data.approvalCount + '/' + data.requiredApprovals + ' approvals)', 'info');
        }
        await loadApprovals();
      } else {
        var errMsg = (result && result.error) || 'Unknown error';
        // Handle "already voted" gracefully
        if (errMsg.toLowerCase().indexOf('already voted') !== -1) {
          showNotification('You have already voted on this approval', 'info');
          await loadApprovals();
        } else {
          showNotification('Failed: ' + errMsg, 'error');
          if (row) {
            row.querySelectorAll('.approval-btn').forEach(function(b) { b.disabled = false; });
          }
        }
      }
    } catch (err) {
      var msg = err.message || '';
      if (msg.toLowerCase().indexOf('already voted') !== -1) {
        showNotification('You have already voted on this approval', 'info');
        await loadApprovals();
      } else {
        showNotification('Error: ' + msg, 'error');
        if (row) {
          row.querySelectorAll('.approval-btn').forEach(function(b) { b.disabled = false; });
        }
      }
    }
  }

  function toggleArgs(approvalId) {
    var argsRow = document.getElementById('args-' + approvalId);
    if (argsRow) {
      argsRow.style.display = argsRow.style.display === 'none' ? '' : 'none';
    }
  }

  function filterApprovals() {
    var select = document.getElementById('filterStatus');
    if (select) {
      currentFilter = select.value;
      loadApprovals();
    }
  }

  async function refreshApprovals() {
    // Spin the refresh icon for visual feedback
    var btn = document.querySelector('.refresh-btn');
    if (btn) {
      var svg = btn.querySelector('svg');
      if (svg) svg.style.animation = 'spin 0.6s linear';
      btn.disabled = true;
    }
    await loadApprovals();
    if (btn) {
      btn.disabled = false;
      var svg = btn.querySelector('svg');
      if (svg) {
        setTimeout(function() { svg.style.animation = ''; }, 600);
      }
    }
  }

  // ============================================================================
  // Auto-refresh
  // ============================================================================
  function startAutoRefresh() {
    if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    autoRefreshTimer = setInterval(function() {
      loadApprovals();
    }, AUTO_REFRESH_INTERVAL);
  }

  // ============================================================================
  // Multi-sig rendering helpers
  // ============================================================================
  function renderProgressDots(required, approvedCount, rejectedCount, requiredRoles) {
    var rolesHtml = '';
    if (requiredRoles && requiredRoles.length > 0) {
      rolesHtml = '<div class="required-roles">' +
        requiredRoles.map(function(r) {
          return '<span class="role-badge">' + escapeHtml(r) + '</span>';
        }).join('') +
      '</div>';
    }
    if (required <= 1 && approvedCount === 0 && rejectedCount === 0) {
      return '<span class="progress-count single">1 required</span>' + rolesHtml;
    }
    var dots = '';
    for (var i = 0; i < required; i++) {
      if (i < approvedCount) {
        dots += '<span class="dot approved"></span>';
      } else if (i < approvedCount + rejectedCount) {
        dots += '<span class="dot rejected"></span>';
      } else {
        dots += '<span class="dot"></span>';
      }
    }
    var label = approvedCount + '/' + required;
    return '<div class="progress-dots">' + dots + '<span class="progress-count">' + label + '</span></div>' + rolesHtml;
  }

  function renderVotesList(votes) {
    if (!votes || votes.length === 0) return '';
    var html = '<div class="votes-section">' +
      '<div class="args-section-label">Votes</div>';
    votes.forEach(function(v) {
      var decCls = v.decision === 'approved' ? 'approved' : 'rejected';
      var decLabel = v.decision === 'approved' ? '\u2713 Approved' : '\u2717 Rejected';
      var userName = v.userName || v.userId || 'Unknown';
      var timeStr = v.createdAt ? formatRelativeTime(v.createdAt) : '';
      var sourceHtml = v.source && v.source !== 'dashboard' ? ' <span class="vote-source">' + escapeHtml(v.source) + '</span>' : '';
      var roleHtml = v.voterRole ? ' <span class="role-badge small">' + escapeHtml(v.voterRole) + '</span>' : '';
      html += '<div class="vote-item">' +
        '<span class="vote-decision ' + decCls + '">' + decLabel + '</span>' +
        '<span class="vote-user">' + escapeHtml(userName) + '</span>' +
        roleHtml +
        sourceHtml +
        '<span class="vote-time">' + timeStr + '</span>' +
      '</div>';
      if (v.comment) {
        html += '<div class="vote-comment">"' + escapeHtml(v.comment) + '"</div>';
      }
    });
    html += '</div>';
    return html;
  }

  // ============================================================================
  // Helpers
  // ============================================================================
  function formatDuration(ms) {
    if (!ms || ms <= 0) return '--';
    var seconds = Math.floor(ms / 1000);
    if (seconds < 60) return seconds + 's';
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + 'm';
    var hours = Math.floor(minutes / 60);
    return hours + 'h';
  }

  function formatRelativeTime(dateStr) {
    if (!dateStr) return '';
    var now = Date.now();
    var then = new Date(dateStr).getTime();
    var diff = Math.floor((now - then) / 1000);

    if (diff < 60) return diff + 's ago';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  }

  function truncateText(text, maxLen) {
    if (!text || text.length <= maxLen) return text || '';
    return text.slice(0, maxLen) + '\u2026';
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function formatArgs(args) {
    if (!args) return '{}';
    try {
      return JSON.stringify(args, null, 2);
    } catch (e) {
      return String(args);
    }
  }

  // Tool risk classification
  var HIGH_RISK_TOOLS = [
    'send_message', 'send_email', 'send_formatted_email',
    'click_element', 'fill_form',
    'delegate_task', 'delegate_with_agreement',
    'build_skill', 'remove_skill',
    'organize_event'
  ];
  var MEDIUM_RISK_TOOLS = [
    'http_request', 'execute_command',
    'negotiate_task', 'respond_to_offer',
    'request_credential', 'present_credential',
    'register_service', 'remember', 'forget',
    'test_skill', 'schedule_event'
  ];

  function getRiskClass(tool) {
    if (HIGH_RISK_TOOLS.indexOf(tool) !== -1) return 'high';
    if (MEDIUM_RISK_TOOLS.indexOf(tool) !== -1) return 'medium';
    return 'low';
  }

  function showNotification(message, type) {
    var toast = document.getElementById('notificationToast');
    if (!toast) return;
    toast.textContent = message;
    toast.className = 'notification-toast ' + (type || 'info') + ' visible';
    setTimeout(function() {
      toast.classList.remove('visible');
    }, 3000);
  }

  // ============================================================================
  // Expose globals for inline onclick handlers
  // ============================================================================
  window.handleApproval = handleApproval;
  window.toggleArgs = toggleArgs;
  window.filterApprovals = filterApprovals;
  window.refreshApprovals = refreshApprovals;

  document.addEventListener('DOMContentLoaded', init);
})();
