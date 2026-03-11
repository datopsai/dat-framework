(function() {
  'use strict';

  // ============================================================================
  // State
  // ============================================================================
  var members = [];
  var invitations = [];
  var currentUser = null; // { role, isOrgCreator }
  var orgRoles = []; // custom roles from backend

  // ============================================================================
  // Init
  // ============================================================================
  async function init() {
    // Load current user's team info
    currentUser = await loadMyTeamInfo();

    // Load team data + custom roles in parallel
    await Promise.all([loadTeam(), loadInvitations(), loadOrgRoles()]);

    // Bind event listeners
    bindEvents();
  }

  async function loadOrgRoles() {
    try {
      var res = await DAT_API.roles.list();
      if (res.success && res.data && res.data.roles) {
        orgRoles = res.data.roles;
        populateRoleDropdowns();
      }
    } catch (e) {
      console.warn('Failed to load custom roles, using defaults:', e);
      // Fallback: leave the hardcoded options in place
    }
  }

  function populateRoleDropdowns() {
    if (orgRoles.length === 0) return;
    var selects = [
      document.getElementById('inviteRole'),
      document.getElementById('newRole'),
    ];
    // Sort: highest priority first
    var sorted = orgRoles.slice().sort(function(a, b) { return b.priority - a.priority; });

    selects.forEach(function(sel) {
      if (!sel) return;
      var currentVal = sel.value;
      sel.innerHTML = '';
      sorted.forEach(function(role) {
        var opt = document.createElement('option');
        opt.value = role.name;
        opt.textContent = role.displayName || (role.name.charAt(0).toUpperCase() + role.name.slice(1));
        if (role.isSystem) opt.textContent += ' (System)';
        sel.appendChild(opt);
      });
      // Restore previous value if still valid, else default to 'member'
      var validNames = sorted.map(function(r) { return r.name; });
      if (validNames.indexOf(currentVal) !== -1) {
        sel.value = currentVal;
      } else if (validNames.indexOf('member') !== -1) {
        sel.value = 'member';
      }
    });
  }

  // ============================================================================
  // Data Loading
  // ============================================================================

  async function loadMyTeamInfo() {
    try {
      var res = await DAT_API.team.getMyTeamInfo();
      if (res.success) return res.data;
    } catch (e) { console.error('Failed to load team info:', e); }
    return { role: 'viewer', isOrgCreator: false };
  }

  async function loadTeam() {
    try {
      var res = await DAT_API.team.list();
      if (res.success) {
        members = res.data.members || [];
        renderTeamTable();
        updateStatCards();
        return;
      }
    } catch (e) {
      console.error('Failed to load team:', e);
    }
    // Clear loading state on error
    var tbody = document.getElementById('teamTableBody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#ef4444;padding:32px;">Failed to load team members. Please try refreshing the page.</td></tr>';
    }
  }

  async function loadInvitations() {
    try {
      var res = await DAT_API.team.listInvitations();
      if (res.success) {
        invitations = (res.data.invitations || []).filter(function(inv) {
          return inv.status === 'pending' && !inv.isExpired;
        });
        renderInvitationsTable();
        return;
      }
    } catch (e) {
      console.error('Failed to load invitations:', e);
    }
    // Hide invitations section on error (non-critical)
    var section = document.querySelector('.pending-section');
    if (section) section.style.display = 'none';
  }

  // ============================================================================
  // Rendering
  // ============================================================================

  function updateStatCards() {
    var totalEl = document.getElementById('totalMembers');
    var adminsEl = document.getElementById('totalAdmins');
    var membersEl = document.getElementById('totalMemberRole');
    var viewersEl = document.getElementById('totalViewers');

    if (totalEl) totalEl.textContent = members.length;
    // Count by roleName (handles both system and custom roles)
    if (adminsEl) adminsEl.textContent = members.filter(function(m) { return (m.roleName || m.role) === 'admin'; }).length;
    if (membersEl) membersEl.textContent = members.filter(function(m) { return (m.roleName || m.role) === 'member'; }).length;
    if (viewersEl) viewersEl.textContent = members.filter(function(m) {
      var r = m.roleName || m.role;
      return r === 'viewer';
    }).length;
  }

  function renderTeamTable() {
    var tbody = document.getElementById('teamTableBody');
    if (!tbody) return;

    if (members.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-table-message">No team members found.</td></tr>';
      return;
    }

    var userData = null;
    try { userData = JSON.parse(localStorage.getItem('dat_user') || 'null'); } catch(e) {}
    var isAdmin = currentUser && currentUser.role === 'admin';

    tbody.innerHTML = members.map(function(m) {
      var name = escapeHtml(m.firstName + ' ' + m.lastName);
      var email = escapeHtml(m.email);
      var roleBadge = getRoleBadge(m.roleName || m.role);
      var creatorBadge = m.isOrgCreator ? ' <span class="role-badge" style="background:rgba(245,158,11,0.15);color:#f59e0b;font-size:0.65rem;margin-left:6px;" title="Organization Creator">Creator</span>' : '';
      var joined = formatDate(m.createdAt);
      var statusClass = m.lastLoginAt ? 'active' : 'inactive';
      var statusText = m.lastLoginAt ? 'Active' : 'Never logged in';

      // Approval roles display
      var approvalRoles = m.approvalRoles || [];
      var approvalRolesHtml = '';
      if (approvalRoles.length > 0) {
        approvalRolesHtml = approvalRoles.map(function(r) {
          return '<span class="approval-role-tag">' + escapeHtml(r) + '</span>';
        }).join('');
      } else {
        approvalRolesHtml = '<span class="no-roles">None</span>';
      }
      if (isAdmin) {
        approvalRolesHtml += ' <button class="btn-edit-roles" onclick="window._teamEditApprovalRoles(\'' + m.id + '\',\'' + escapeHtml(m.firstName + ' ' + m.lastName) + '\',' + escapeHtml(JSON.stringify(approvalRoles)) + ')" title="Edit approval roles">✎</button>';
      }

      var actions = '';
      if (isAdmin && !m.isOrgCreator && userData && m.id !== userData.id) {
        actions = '<button class="btn-sm" onclick="window._teamChangeRole(\'' + m.id + '\',\'' + escapeHtml(m.firstName + ' ' + m.lastName) + '\',\'' + (m.roleName || m.role) + '\')">Change Role</button> ' +
                  '<button class="btn-sm btn-remove" onclick="window._teamRemoveMember(\'' + m.id + '\',\'' + escapeHtml(m.firstName + ' ' + m.lastName) + '\')">Remove</button>';
      } else if (m.isOrgCreator) {
        actions = '<span style="color:#64748b;font-size:12px;">Protected</span>';
      }

      return '<tr>' +
        '<td><span class="member-name">' + name + '</span>' + creatorBadge + '</td>' +
        '<td><span class="member-email">' + email + '</span></td>' +
        '<td>' + roleBadge + '</td>' +
        '<td class="approval-roles-cell" data-admin-only>' + approvalRolesHtml + '</td>' +
        '<td><span class="status-badge ' + statusClass + '">' + statusText + '</span></td>' +
        '<td>' + joined + '</td>' +
        '<td class="team-actions" data-admin-only>' + actions + '</td>' +
      '</tr>';
    }).join('');

    // Re-apply admin visibility for dynamically rendered content
    try {
      if (!isAdmin) {
        var adminCells = tbody.querySelectorAll('[data-admin-only]');
        for (var i = 0; i < adminCells.length; i++) {
          adminCells[i].style.display = 'none';
        }
      }
    } catch(e) {}
  }

  function renderInvitationsTable() {
    var tbody = document.getElementById('pendingTableBody');
    if (!tbody) return;

    var section = document.querySelector('.pending-section');
    if (section && invitations.length === 0) {
      // Show section but with "no pending" message
      tbody.innerHTML = '<tr><td colspan="5" class="empty-table-message">No pending invitations</td></tr>';
      return;
    }
    if (section) section.style.display = '';

    tbody.innerHTML = invitations.map(function(inv) {
      var email = escapeHtml(inv.email);
      var roleBadge = getRoleBadge(inv.role);
      var sent = formatDate(inv.createdAt);
      var expires = formatDate(inv.tokenExpiry);

      return '<tr>' +
        '<td>' + email + '</td>' +
        '<td>' + roleBadge + '</td>' +
        '<td>' + sent + '</td>' +
        '<td>' + expires + '</td>' +
        '<td class="team-actions"><button class="btn-sm btn-revoke" onclick="window._teamRevokeInvite(\'' + inv.id + '\')">Revoke</button></td>' +
      '</tr>';
    }).join('');
  }

  function getRoleBadge(role) {
    var displayName = role.charAt(0).toUpperCase() + role.slice(1);
    // Look up displayName from loaded custom roles
    for (var i = 0; i < orgRoles.length; i++) {
      if (orgRoles[i].name === role) {
        displayName = orgRoles[i].displayName || displayName;
        break;
      }
    }
    return '<span class="role-badge ' + role + '">' + escapeHtml(displayName) + '</span>';
  }

  // ============================================================================
  // Actions (exposed globally for onclick handlers in HTML)
  // ============================================================================

  window._teamChangeRole = function(userId, name, currentRole) {
    var modal = document.getElementById('roleModal');
    var currentEl = document.getElementById('currentRoleDisplay');
    var selectEl = document.getElementById('newRole');
    var hiddenId = document.getElementById('roleUserId');

    // Resolve displayName from custom roles
    var displayName = currentRole.charAt(0).toUpperCase() + currentRole.slice(1);
    for (var i = 0; i < orgRoles.length; i++) {
      if (orgRoles[i].name === currentRole) {
        displayName = orgRoles[i].displayName || displayName;
        break;
      }
    }
    if (currentEl) currentEl.textContent = displayName;
    if (selectEl) selectEl.value = currentRole;
    if (hiddenId) hiddenId.value = userId;

    if (modal) modal.classList.add('active');
  };

  window._teamRemoveMember = function(userId, name) {
    var modal = document.getElementById('removeModal');
    var nameEl = document.getElementById('removeMemberName');
    var hiddenId = document.getElementById('removeUserId');

    if (nameEl) nameEl.textContent = name;
    if (hiddenId) hiddenId.value = userId;

    if (modal) modal.classList.add('active');
  };

  // ---- Approval Roles ----
  var PRESET_APPROVAL_ROLES = ['manager', 'security', 'compliance', 'engineering'];

  window._teamEditApprovalRoles = function(userId, name, currentRoles) {
    var modal = document.getElementById('approvalRolesModal');
    var nameEl = document.getElementById('approvalRolesUserName');
    var hiddenId = document.getElementById('approvalRolesUserId');
    var container = document.getElementById('approvalRolesContainer');

    if (nameEl) nameEl.textContent = name;
    if (hiddenId) hiddenId.value = userId;

    // Build tag picker
    if (container) {
      var roles = Array.isArray(currentRoles) ? currentRoles.slice() : [];
      container.innerHTML = '';

      // Preset role toggles
      var presetsHtml = '<div class="role-presets">';
      PRESET_APPROVAL_ROLES.forEach(function(r) {
        var isActive = roles.indexOf(r) !== -1;
        presetsHtml += '<button type="button" class="preset-role-btn' + (isActive ? ' active' : '') + '" data-role="' + r + '" onclick="window._toggleApprovalRole(this)">' + r + '</button>';
      });
      presetsHtml += '</div>';

      // Custom role input
      var customHtml = '<div class="custom-role-input">' +
        '<input type="text" id="customRoleInput" placeholder="Custom role..." maxlength="50" />' +
        '<button type="button" class="btn-sm" onclick="window._addCustomApprovalRole()">Add</button>' +
      '</div>';

      container.innerHTML = presetsHtml + customHtml;
    }

    if (modal) modal.classList.add('active');
  };

  window._toggleApprovalRole = function(btn) {
    btn.classList.toggle('active');
  };

  window._addCustomApprovalRole = function() {
    var input = document.getElementById('customRoleInput');
    if (!input || !input.value.trim()) return;
    var roleName = input.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!roleName || roleName.length < 1) return;

    // Check if preset already covers it
    var container = document.getElementById('approvalRolesContainer');
    var existing = container.querySelector('[data-role="' + roleName + '"]');
    if (existing) {
      existing.classList.add('active');
      input.value = '';
      return;
    }

    // Add as new preset-like button
    var presets = container.querySelector('.role-presets');
    if (presets) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-role-btn active';
      btn.setAttribute('data-role', roleName);
      btn.textContent = roleName;
      btn.onclick = function() { window._toggleApprovalRole(btn); };
      presets.appendChild(btn);
    }
    input.value = '';
  };

  window.closeApprovalRolesModal = function() {
    var modal = document.getElementById('approvalRolesModal');
    if (modal) modal.classList.remove('active');
  };

  window.saveApprovalRoles = async function() {
    var userId = document.getElementById('approvalRolesUserId').value;
    var container = document.getElementById('approvalRolesContainer');
    var btn = document.getElementById('saveApprovalRolesBtn');
    var roles = [];

    // Collect active roles
    var activeBtns = container.querySelectorAll('.preset-role-btn.active');
    for (var i = 0; i < activeBtns.length; i++) {
      roles.push(activeBtns[i].getAttribute('data-role'));
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
    try {
      var res = await DAT_API.team.updateApprovalRoles(userId, roles);
      if (res.success) {
        showNotification('Approval roles updated.', 'success');
        closeApprovalRolesModal();
        await loadTeam();
      } else {
        showNotification((res.error && res.error.message) || 'Failed to update roles.', 'error');
      }
    } catch (e) {
      showNotification(e.message || 'Failed to update roles.', 'error');
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
  };

  window._teamRevokeInvite = async function(inviteId) {
    if (!confirm('Revoke this invitation?')) return;
    try {
      var res = await DAT_API.team.revokeInvitation(inviteId);
      if (res.success) {
        showNotification('Invitation revoked.', 'success');
        await loadInvitations();
      }
    } catch (e) {
      showNotification('Failed to revoke invitation.', 'error');
    }
  };

  // Global functions referenced by onclick handlers in HTML
  window.openInviteModal = function() {
    var modal = document.getElementById('inviteModal');
    if (modal) modal.classList.add('active');
  };

  window.closeInviteModal = function() {
    var modal = document.getElementById('inviteModal');
    if (modal) modal.classList.remove('active');
  };

  window.sendInvite = async function() {
    var email = document.getElementById('inviteEmail').value.trim();
    var role = document.getElementById('inviteRole').value;
    var btn = document.getElementById('sendInviteBtn');

    if (!email) return;

    if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
    try {
      var res = await DAT_API.team.invite(email, role);
      if (res.success) {
        showNotification('Invitation sent to ' + email, 'success');
        closeInviteModal();
        document.getElementById('inviteForm').reset();
        await loadInvitations();
      } else {
        showNotification(res.error?.message || 'Failed to send invitation.', 'error');
      }
    } catch (e) {
      var msg = (e.message || '').includes('already') ? e.message : 'Failed to send invitation.';
      showNotification(msg, 'error');
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Send Invite'; }
  };

  window.openRoleModal = function() {
    var modal = document.getElementById('roleModal');
    if (modal) modal.classList.add('active');
  };

  window.closeRoleModal = function() {
    var modal = document.getElementById('roleModal');
    if (modal) modal.classList.remove('active');
  };

  window.confirmRoleChange = async function() {
    var userId = document.getElementById('roleUserId').value;
    var newRole = document.getElementById('newRole').value;
    var btn = document.getElementById('confirmRoleBtn');

    if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
    try {
      var res = await DAT_API.team.changeRole(userId, newRole);
      if (res.success) {
        showNotification('Role updated.', 'success');
        closeRoleModal();
        await loadTeam();
      } else {
        showNotification(res.error?.message || 'Failed to change role.', 'error');
      }
    } catch (e) {
      showNotification(e.message || 'Failed to change role.', 'error');
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Confirm'; }
  };

  window.closeRemoveModal = function() {
    var modal = document.getElementById('removeModal');
    if (modal) modal.classList.remove('active');
  };

  window.confirmRemove = async function() {
    var userId = document.getElementById('removeUserId').value;
    var btn = document.getElementById('confirmRemoveBtn');

    if (btn) { btn.disabled = true; btn.textContent = 'Removing...'; }
    try {
      var res = await DAT_API.team.removeMember(userId);
      if (res.success) {
        showNotification('Team member removed.', 'success');
        closeRemoveModal();
        await loadTeam();
      } else {
        showNotification(res.error?.message || 'Failed to remove member.', 'error');
      }
    } catch (e) {
      showNotification(e.message || 'Failed to remove member.', 'error');
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Remove'; }
  };

  // ============================================================================
  // Event Binding
  // ============================================================================

  function bindEvents() {
    // Close modal on overlay click
    document.querySelectorAll('.modal-overlay').forEach(function(el) {
      el.addEventListener('click', function(e) {
        if (e.target === el) el.classList.remove('active');
      });
    });
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  function escapeHtml(str) {
    var div = document.createElement('div');
    div.appendChild(document.createTextNode(str || ''));
    return div.innerHTML;
  }

  function formatDate(dateStr) {
    if (!dateStr) return '-';
    var d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function showNotification(message, type) {
    var container = document.getElementById('notification-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'notification-container';
      container.style.cssText = 'position:fixed;top:20px;right:20px;z-index:10000;display:flex;flex-direction:column;gap:8px;';
      document.body.appendChild(container);
    }

    var note = document.createElement('div');
    var bg = type === 'success' ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)';
    var border = type === 'success' ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)';
    var color = type === 'success' ? '#22c55e' : '#ef4444';
    note.style.cssText = 'padding:12px 20px;border-radius:10px;font-size:14px;backdrop-filter:blur(12px);animation:fadeInUp 0.3s ease;background:' + bg + ';border:1px solid ' + border + ';color:' + color + ';';
    note.textContent = message;
    container.appendChild(note);

    setTimeout(function() { note.remove(); }, 4000);
  }

  // ============================================================================
  // Start
  // ============================================================================

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
