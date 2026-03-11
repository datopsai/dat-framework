/**
 * Dashboard Roles & Permissions — Custom Roles CRUD + Org API Key Management
 */
(function () {
  'use strict';

  var permissionsCatalog = null;  // { permissions: [], grouped: {}, total: 0 }
  var currentTab = 'roles';

  // ============================================================================
  // Tab Switching
  // ============================================================================

  window.switchTab = function (tab) {
    currentTab = tab;
    var rolesSection = document.getElementById('rolesSection');
    var apiKeysSection = document.getElementById('apiKeysSection');
    var tabRoles = document.getElementById('tabRoles');
    var tabApiKeys = document.getElementById('tabApiKeys');

    if (tab === 'roles') {
      rolesSection.style.display = '';
      apiKeysSection.style.display = 'none';
      tabRoles.classList.add('active');
      tabApiKeys.classList.remove('active');
    } else {
      rolesSection.style.display = 'none';
      apiKeysSection.style.display = '';
      tabRoles.classList.remove('active');
      tabApiKeys.classList.add('active');
    }
  };

  // ============================================================================
  // Load Data
  // ============================================================================

  function loadRoles() {
    DAT_API.roles.list().then(function (res) {
      if (!res.success) return;
      var data = res.data;

      document.getElementById('totalRoles').textContent = data.total || 0;
      document.getElementById('customRoles').textContent = data.customRoles || 0;
      document.getElementById('systemRoles').textContent = data.systemRoles || 0;

      var totalUsers = 0;
      (data.roles || []).forEach(function (r) { totalUsers += r.userCount || 0; });
      document.getElementById('totalUsers').textContent = totalUsers;

      renderRolesTable(data.roles || []);
    }).catch(function (err) {
      console.error('Failed to load roles:', err);
    });
  }

  function loadApiKeys() {
    DAT_API.orgKeys.list().then(function (res) {
      if (!res.success) return;
      var data = res.data;

      document.getElementById('totalKeys').textContent = data.total || 0;
      document.getElementById('activeKeys').textContent = data.active || 0;
      document.getElementById('revokedKeys').textContent = data.revoked || 0;

      var expiring = 0;
      (data.keys || []).forEach(function (k) {
        if (k.status === 'active' && k.expiresAt) {
          var daysLeft = Math.ceil((new Date(k.expiresAt) - Date.now()) / 86400000);
          if (daysLeft > 0 && daysLeft <= 30) expiring++;
        }
      });
      document.getElementById('expiringKeys').textContent = expiring;

      renderApiKeysTable(data.keys || []);
    }).catch(function (err) {
      console.error('Failed to load API keys:', err);
    });
  }

  function loadPermissionsCatalog() {
    DAT_API.roles.listPermissions().then(function (res) {
      if (res.success) {
        permissionsCatalog = res.data;
      }
    }).catch(function (err) {
      console.error('Failed to load permissions catalog:', err);
    });
  }

  // ============================================================================
  // Render Tables
  // ============================================================================

  function renderRolesTable(roles) {
    var tbody = document.getElementById('rolesTableBody');
    if (!roles.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:32px;color:rgba(255,255,255,0.4);">No roles found</td></tr>';
      return;
    }

    tbody.innerHTML = roles.map(function (role) {
      var permsHtml = '';
      if (role.permissions && role.permissions.length) {
        if (role.permissions.includes('*')) {
          permsHtml = '<span class="perm-badge wildcard">* (all)</span>';
        } else {
          var shown = role.permissions.slice(0, 4);
          permsHtml = shown.map(function (p) {
            return '<span class="perm-badge">' + escapeHtml(p) + '</span>';
          }).join('');
          if (role.permissions.length > 4) {
            permsHtml += '<span class="perm-badge">+' + (role.permissions.length - 4) + ' more</span>';
          }
        }
      }

      var typeHtml = role.isSystem
        ? '<span class="role-system-badge system">System</span>'
        : '<span class="role-system-badge custom">Custom</span>';

      var actionsHtml = '';
      if (!role.isSystem) {
        actionsHtml = '<button class="btn btn-outline btn-sm" onclick="openEditRoleModal(\'' + escapeAttr(role.name) + '\')" style="margin-right:4px;">Edit</button>' +
          '<button class="btn btn-danger btn-sm" onclick="openDeleteRoleModal(\'' + escapeAttr(role.name) + '\', \'' + escapeAttr(role.displayName) + '\', ' + (role.userCount || 0) + ')">Delete</button>';
      } else {
        actionsHtml = '<button class="btn btn-outline btn-sm" onclick="openEditRoleModal(\'' + escapeAttr(role.name) + '\')">Edit Permissions</button>';
      }

      return '<tr>' +
        '<td><strong>' + escapeHtml(role.name) + '</strong></td>' +
        '<td>' + escapeHtml(role.displayName) + '</td>' +
        '<td>' + role.priority + '</td>' +
        '<td>' + permsHtml + '</td>' +
        '<td>' + (role.userCount || 0) + '</td>' +
        '<td>' + typeHtml + '</td>' +
        '<td>' + actionsHtml + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderApiKeysTable(keys) {
    var tbody = document.getElementById('apiKeysTableBody');
    if (!keys.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:32px;color:rgba(255,255,255,0.4);">No API keys found</td></tr>';
      return;
    }

    tbody.innerHTML = keys.map(function (key) {
      var permsHtml = '';
      if (key.permissions && key.permissions.length) {
        if (key.permissions.includes('*')) {
          permsHtml = '<span class="perm-badge wildcard">* (all)</span>';
        } else {
          var shown = key.permissions.slice(0, 3);
          permsHtml = shown.map(function (p) {
            return '<span class="perm-badge">' + escapeHtml(p) + '</span>';
          }).join('');
          if (key.permissions.length > 3) {
            permsHtml += '<span class="perm-badge">+' + (key.permissions.length - 3) + ' more</span>';
          }
        }
      }

      var expiresHtml = key.expiresAt ? formatDate(key.expiresAt) : 'Never';
      var lastUsedHtml = key.lastUsedAt ? formatDate(key.lastUsedAt) : 'Never';

      var statusClass = key.status || 'active';
      var statusHtml = '<span class="key-status ' + statusClass + '">' + capitalize(statusClass) + '</span>';

      var actionsHtml = '';
      if (key.status === 'active') {
        actionsHtml = '<button class="btn btn-danger btn-sm" onclick="openRevokeKeyModal(\'' + escapeAttr(key.id) + '\', \'' + escapeAttr(key.name) + '\')">Revoke</button>';
      }

      return '<tr>' +
        '<td>' + escapeHtml(key.name) + '</td>' +
        '<td><span class="key-prefix">' + escapeHtml(key.keyPrefix || '') + '...</span></td>' +
        '<td>' + permsHtml + '</td>' +
        '<td>' + expiresHtml + '</td>' +
        '<td>' + lastUsedHtml + '</td>' +
        '<td>' + statusHtml + '</td>' +
        '<td>' + actionsHtml + '</td>' +
        '</tr>';
    }).join('');
  }

  // ============================================================================
  // Permission Checkboxes
  // ============================================================================

  function renderPermissionCheckboxes(container, grouped, selected) {
    if (!grouped) {
      container.innerHTML = '<p style="color:rgba(255,255,255,0.4);font-size:13px;">Loading permissions...</p>';
      return;
    }

    var selectedSet = {};
    (selected || []).forEach(function (p) { selectedSet[p] = true; });

    var html = '';
    var resources = Object.keys(grouped).sort();
    resources.forEach(function (resource) {
      html += '<div class="permission-group">';
      html += '<div class="permission-group-title">' + escapeHtml(resource) + '</div>';
      grouped[resource].forEach(function (perm) {
        var id = 'perm_' + perm.key.replace(/[^a-zA-Z0-9]/g, '_');
        var checked = selectedSet[perm.key] ? ' checked' : '';
        html += '<div class="permission-item">';
        html += '<input type="checkbox" id="' + id + '" value="' + escapeAttr(perm.key) + '"' + checked + '>';
        html += '<label for="' + id + '">' + escapeHtml(perm.key) + '</label>';
        if (perm.description) {
          html += '<span class="perm-desc">' + escapeHtml(perm.description) + '</span>';
        }
        html += '</div>';
      });
      html += '</div>';
    });

    container.innerHTML = html;
  }

  function getSelectedPermissions(container) {
    var checkboxes = container.querySelectorAll('input[type="checkbox"]:checked');
    var perms = [];
    for (var i = 0; i < checkboxes.length; i++) {
      perms.push(checkboxes[i].value);
    }
    return perms;
  }

  // ============================================================================
  // Role Modal — Create / Edit
  // ============================================================================

  window.openCreateRoleModal = function () {
    document.getElementById('roleModalTitle').textContent = 'Create Custom Role';
    document.getElementById('roleModalMode').value = 'create';
    document.getElementById('roleModalOriginalName').value = '';
    document.getElementById('roleDisplayName').value = '';
    document.getElementById('roleName').value = '';
    document.getElementById('roleName').readOnly = false;
    document.getElementById('roleDescription').value = '';
    document.getElementById('rolePriority').value = 50;
    document.getElementById('rolePriorityValue').textContent = '50';
    document.getElementById('saveRoleBtn').textContent = 'Create Role';

    var container = document.getElementById('permissionsContainer');
    renderPermissionCheckboxes(container, permissionsCatalog ? permissionsCatalog.grouped : null, []);

    var modal = document.getElementById('roleModal');
    modal.classList.add('active');
  };

  window.openEditRoleModal = function (name) {
    DAT_API.roles.get(name).then(function (res) {
      if (!res.success) return;
      var role = res.data;

      document.getElementById('roleModalTitle').textContent = role.isSystem ? 'Edit System Role' : 'Edit Role';
      document.getElementById('roleModalMode').value = 'edit';
      document.getElementById('roleModalOriginalName').value = role.name;
      document.getElementById('roleDisplayName').value = role.displayName || '';
      document.getElementById('roleName').value = role.name;
      document.getElementById('roleName').readOnly = true;
      document.getElementById('roleDescription').value = role.description || '';
      document.getElementById('rolePriority').value = role.priority;
      document.getElementById('rolePriorityValue').textContent = role.priority;
      document.getElementById('saveRoleBtn').textContent = 'Save Changes';

      // System roles: disable displayName
      document.getElementById('roleDisplayName').readOnly = !!role.isSystem;
      document.getElementById('rolePriority').disabled = !!role.isSystem;

      var container = document.getElementById('permissionsContainer');
      renderPermissionCheckboxes(container, permissionsCatalog ? permissionsCatalog.grouped : null, role.permissions || []);

      var modal = document.getElementById('roleModal');
      modal.classList.add('active');
    }).catch(function (err) {
      console.error('Failed to load role:', err);
      showNotification('Failed to load role details', 'error');
    });
  };

  window.closeRoleModal = function () {
    document.getElementById('roleModal').classList.remove('active');
  };

  window.autoGenerateSlug = function () {
    var mode = document.getElementById('roleModalMode').value;
    if (mode === 'edit') return;

    var displayName = document.getElementById('roleDisplayName').value;
    var slug = displayName.toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');

    document.getElementById('roleName').value = slug;
  };

  window.saveRole = function () {
    var mode = document.getElementById('roleModalMode').value;
    var container = document.getElementById('permissionsContainer');
    var permissions = getSelectedPermissions(container);

    if (permissions.length === 0) {
      showNotification('Select at least one permission', 'error');
      return;
    }

    if (mode === 'create') {
      var name = document.getElementById('roleName').value.trim();
      var displayName = document.getElementById('roleDisplayName').value.trim();
      var description = document.getElementById('roleDescription').value.trim();
      var priority = parseInt(document.getElementById('rolePriority').value);

      if (!name || !displayName) {
        showNotification('Name and display name are required', 'error');
        return;
      }

      DAT_API.roles.create({
        name: name,
        displayName: displayName,
        description: description || undefined,
        permissions: permissions,
        priority: priority,
      }).then(function (res) {
        if (res.success) {
          showNotification('Role "' + displayName + '" created', 'success');
          closeRoleModal();
          loadRoles();
        } else {
          showNotification(res.error || 'Failed to create role', 'error');
        }
      }).catch(function (err) {
        showNotification(err.message || 'Failed to create role', 'error');
      });
    } else {
      var originalName = document.getElementById('roleModalOriginalName').value;
      var editData = { permissions: permissions };

      var dn = document.getElementById('roleDisplayName').value.trim();
      if (dn) editData.displayName = dn;

      var desc = document.getElementById('roleDescription').value;
      editData.description = desc || null;

      DAT_API.roles.update(originalName, editData).then(function (res) {
        if (res.success) {
          showNotification('Role updated', 'success');
          closeRoleModal();
          loadRoles();
        } else {
          showNotification(res.error || 'Failed to update role', 'error');
        }
      }).catch(function (err) {
        showNotification(err.message || 'Failed to update role', 'error');
      });
    }
  };

  // ============================================================================
  // Delete Role Modal
  // ============================================================================

  window.openDeleteRoleModal = function (name, displayName, userCount) {
    document.getElementById('deleteRoleName').value = name;
    document.getElementById('deleteRoleDisplayName').textContent = displayName;

    var warning = document.getElementById('deleteRoleWarning');
    if (userCount > 0) {
      warning.innerHTML = '<strong>' + userCount + ' user(s)</strong> currently have this role and will be reassigned to <strong>member</strong>.';
      warning.style.display = '';
    } else {
      warning.style.display = 'none';
    }

    document.getElementById('deleteRoleModal').classList.add('active');
  };

  window.closeDeleteRoleModal = function () {
    document.getElementById('deleteRoleModal').classList.remove('active');
  };

  window.confirmDeleteRole = function () {
    var name = document.getElementById('deleteRoleName').value;
    DAT_API.roles.remove(name).then(function (res) {
      if (res.success) {
        var reassigned = (res.data && res.data.reassignedUsers) || 0;
        var msg = 'Role deleted';
        if (reassigned > 0) msg += '. ' + reassigned + ' user(s) reassigned to member.';
        showNotification(msg, 'success');
        closeDeleteRoleModal();
        loadRoles();
      } else {
        showNotification(res.error || 'Failed to delete role', 'error');
      }
    }).catch(function (err) {
      showNotification(err.message || 'Failed to delete role', 'error');
    });
  };

  // ============================================================================
  // Create Key Modal
  // ============================================================================

  window.openCreateKeyModal = function () {
    document.getElementById('keyName').value = '';
    document.getElementById('keyExpiry').value = '90';

    var container = document.getElementById('keyPermissionsContainer');
    renderPermissionCheckboxes(container, permissionsCatalog ? permissionsCatalog.grouped : null, []);

    document.getElementById('createKeyModal').classList.add('active');
  };

  window.closeCreateKeyModal = function () {
    document.getElementById('createKeyModal').classList.remove('active');
  };

  window.createApiKey = function () {
    var name = document.getElementById('keyName').value.trim();
    if (!name) {
      showNotification('Key name is required', 'error');
      return;
    }

    var container = document.getElementById('keyPermissionsContainer');
    var permissions = getSelectedPermissions(container);
    if (permissions.length === 0) {
      showNotification('Select at least one permission', 'error');
      return;
    }

    var expiryVal = document.getElementById('keyExpiry').value;
    var payload = {
      name: name,
      permissions: permissions,
    };
    if (expiryVal) {
      payload.expiresInDays = parseInt(expiryVal);
    }

    DAT_API.orgKeys.create(payload).then(function (res) {
      if (res.success) {
        closeCreateKeyModal();

        // Show the created key
        document.getElementById('createdKeyValue').value = res.data.apiKey;
        document.getElementById('keyCreatedModal').classList.add('active');

        loadApiKeys();
      } else {
        showNotification(res.error || 'Failed to create key', 'error');
      }
    }).catch(function (err) {
      showNotification(err.message || 'Failed to create key', 'error');
    });
  };

  // ============================================================================
  // Key Created Modal
  // ============================================================================

  window.closeKeyCreatedModal = function () {
    document.getElementById('keyCreatedModal').classList.remove('active');
  };

  window.copyCreatedKey = function () {
    var input = document.getElementById('createdKeyValue');
    input.select();
    input.setSelectionRange(0, 99999);

    navigator.clipboard.writeText(input.value).then(function () {
      var btn = document.getElementById('copyKeyBtn');
      btn.textContent = 'Copied!';
      setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
    }).catch(function () {
      document.execCommand('copy');
      var btn = document.getElementById('copyKeyBtn');
      btn.textContent = 'Copied!';
      setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
    });
  };

  // ============================================================================
  // Revoke Key Modal
  // ============================================================================

  window.openRevokeKeyModal = function (id, name) {
    document.getElementById('revokeKeyId').value = id;
    document.getElementById('revokeKeyName').textContent = name;
    document.getElementById('revokeKeyModal').classList.add('active');
  };

  window.closeRevokeKeyModal = function () {
    document.getElementById('revokeKeyModal').classList.remove('active');
  };

  window.confirmRevokeKey = function () {
    var id = document.getElementById('revokeKeyId').value;
    DAT_API.orgKeys.revoke(id).then(function (res) {
      if (res.success) {
        showNotification('API key revoked', 'success');
        closeRevokeKeyModal();
        loadApiKeys();
      } else {
        showNotification(res.error || 'Failed to revoke key', 'error');
      }
    }).catch(function (err) {
      showNotification(err.message || 'Failed to revoke key', 'error');
    });
  };

  // ============================================================================
  // Priority Slider
  // ============================================================================

  function initPrioritySlider() {
    var slider = document.getElementById('rolePriority');
    var display = document.getElementById('rolePriorityValue');
    if (slider && display) {
      slider.addEventListener('input', function () {
        display.textContent = this.value;
      });
    }
  }

  // ============================================================================
  // Notification Helper
  // ============================================================================

  function showNotification(message, type) {
    // Use global showNotification if available (from dashboard.js)
    if (window.showNotification && window.showNotification !== showNotification) {
      window.showNotification(message, type);
      return;
    }

    var existing = document.querySelector('.dat-notification');
    if (existing) existing.remove();

    var div = document.createElement('div');
    div.className = 'dat-notification';
    div.style.cssText = 'position:fixed;top:20px;right:20px;padding:12px 20px;border-radius:8px;font-size:13px;z-index:10000;animation:fadeIn 0.3s ease;';
    if (type === 'error') {
      div.style.background = 'rgba(239,68,68,0.9)';
      div.style.color = '#fff';
    } else {
      div.style.background = 'rgba(34,197,94,0.9)';
      div.style.color = '#fff';
    }
    div.textContent = message;
    document.body.appendChild(div);
    setTimeout(function () { div.remove(); }, 4000);
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escapeAttr(str) {
    if (!str) return '';
    return String(str).replace(/'/g, "\\'").replace(/"/g, '&quot;');
  }

  function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function formatDate(dateStr) {
    if (!dateStr) return '';
    var d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // ============================================================================
  // Init
  // ============================================================================

  document.addEventListener('DOMContentLoaded', function () {
    loadRoles();
    loadApiKeys();
    loadPermissionsCatalog();
    initPrioritySlider();
  });
})();
