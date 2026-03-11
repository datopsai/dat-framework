// Shared Modal Utility — replaces browser confirm()/alert() dialogs
// Usage:
//   const confirmed = await showConfirmModal({ title, message, confirmText, danger });
//   await showAlertModal({ title, message, type });

(function() {
  'use strict';

  var TYPE_COLORS = {
    success: '#10b981',
    error: '#ef4444',
    warning: '#f59e0b',
    info: '#6366f1'
  };

  var TYPE_ICONS = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="24" height="24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
  };

  function escapeHtml(str) {
    var div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function createOverlay() {
    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.display = 'flex';
    document.body.appendChild(overlay);
    // Trigger reflow then activate for CSS transition
    overlay.offsetHeight;
    overlay.classList.add('active');
    return overlay;
  }

  function removeOverlay(overlay) {
    overlay.classList.remove('active');
    setTimeout(function() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }, 200);
  }

  // ========================================================================
  // showConfirmModal — replaces confirm()
  // ========================================================================
  window.showConfirmModal = function(options) {
    var title = options.title || 'Confirm';
    var message = options.message || 'Are you sure?';
    var confirmText = options.confirmText || 'Confirm';
    var cancelText = options.cancelText || 'Cancel';
    var danger = options.danger || false;

    return new Promise(function(resolve) {
      var overlay = createOverlay();

      var confirmBtnStyle = danger
        ? 'background:#dc2626;border-color:#dc2626;color:#fff;padding:0.5rem 1.25rem;border-radius:var(--radius-md, 8px);cursor:pointer;font-size:0.875rem;font-weight:500;'
        : 'background:var(--color-primary, #6366f1);border:1px solid var(--color-primary, #6366f1);color:#fff;padding:0.5rem 1.25rem;border-radius:var(--radius-md, 8px);cursor:pointer;font-size:0.875rem;font-weight:500;';

      var modal = document.createElement('div');
      modal.className = 'modal';
      modal.style.maxWidth = '480px';
      modal.innerHTML =
        '<div class="modal-header">' +
          '<h3 style="margin:0;font-size:1.125rem;">' + escapeHtml(title) + '</h3>' +
          '<button class="modal-close" data-role="cancel" style="padding:4px;background:transparent;border:none;color:var(--color-text-tertiary, #6b7280);cursor:pointer;font-size:1.25rem;line-height:1;">&times;</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:1.25rem 1.5rem;">' +
          '<div class="confirm-modal-message">' + message + '</div>' +
        '</div>' +
        '<div class="modal-footer" style="display:flex;gap:0.75rem;justify-content:flex-end;padding:1rem 1.5rem;border-top:1px solid var(--color-border, #2d2d44);">' +
          '<button data-role="cancel" style="background:var(--color-bg-tertiary, #1e1e2e);border:1px solid var(--color-border, #2d2d44);color:var(--color-text, #e0e0e0);padding:0.5rem 1.25rem;border-radius:var(--radius-md, 8px);cursor:pointer;font-size:0.875rem;">' + escapeHtml(cancelText) + '</button>' +
          '<button data-role="confirm" style="' + confirmBtnStyle + '">' + escapeHtml(confirmText) + '</button>' +
        '</div>';

      overlay.appendChild(modal);

      function cleanup(result) {
        removeOverlay(overlay);
        resolve(result);
      }

      // Event delegation
      overlay.addEventListener('click', function(e) {
        if (e.target === overlay) return cleanup(false);
        var role = e.target.closest('[data-role]');
        if (!role) return;
        if (role.dataset.role === 'confirm') cleanup(true);
        else if (role.dataset.role === 'cancel') cleanup(false);
      });

      // Escape key
      function onKey(e) {
        if (e.key === 'Escape') { document.removeEventListener('keydown', onKey); cleanup(false); }
      }
      document.addEventListener('keydown', onKey);

      // Focus confirm button
      var confirmBtn = modal.querySelector('[data-role="confirm"]');
      if (confirmBtn) setTimeout(function() { confirmBtn.focus(); }, 50);
    });
  };

  // ========================================================================
  // showAlertModal — replaces alert()
  // ========================================================================
  window.showAlertModal = function(options) {
    var title = options.title || 'Notice';
    var message = options.message || '';
    var buttonText = options.buttonText || 'OK';
    var type = options.type || 'info';
    var color = TYPE_COLORS[type] || TYPE_COLORS.info;
    var icon = TYPE_ICONS[type] || TYPE_ICONS.info;

    return new Promise(function(resolve) {
      var overlay = createOverlay();

      var modal = document.createElement('div');
      modal.className = 'modal';
      modal.style.maxWidth = '480px';
      modal.innerHTML =
        '<div class="modal-header" style="border-bottom:1px solid var(--color-border, #2d2d44);">' +
          '<div style="display:flex;align-items:center;gap:0.625rem;">' +
            '<span style="color:' + color + ';display:flex;">' + icon + '</span>' +
            '<h3 style="margin:0;font-size:1.125rem;">' + escapeHtml(title) + '</h3>' +
          '</div>' +
          '<button class="modal-close" data-role="dismiss" style="padding:4px;background:transparent;border:none;color:var(--color-text-tertiary, #6b7280);cursor:pointer;font-size:1.25rem;line-height:1;">&times;</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:1.25rem 1.5rem;">' +
          '<div class="alert-modal-message" style="font-size:0.9rem;line-height:1.6;color:var(--color-text-secondary, #a0a0b0);">' + message + '</div>' +
        '</div>' +
        '<div class="modal-footer" style="display:flex;justify-content:flex-end;padding:1rem 1.5rem;border-top:1px solid var(--color-border, #2d2d44);">' +
          '<button data-role="dismiss" style="background:var(--color-primary, #6366f1);border:1px solid var(--color-primary, #6366f1);color:#fff;padding:0.5rem 1.25rem;border-radius:var(--radius-md, 8px);cursor:pointer;font-size:0.875rem;font-weight:500;">' + escapeHtml(buttonText) + '</button>' +
        '</div>';

      overlay.appendChild(modal);

      function cleanup() {
        removeOverlay(overlay);
        resolve();
      }

      overlay.addEventListener('click', function(e) {
        if (e.target === overlay) return cleanup();
        var role = e.target.closest('[data-role]');
        if (role && role.dataset.role === 'dismiss') cleanup();
      });

      function onKey(e) {
        if (e.key === 'Escape' || e.key === 'Enter') { document.removeEventListener('keydown', onKey); cleanup(); }
      }
      document.addEventListener('keydown', onKey);

      var dismissBtn = modal.querySelector('[data-role="dismiss"]');
      if (dismissBtn) setTimeout(function() { dismissBtn.focus(); }, 50);
    });
  };

})();
