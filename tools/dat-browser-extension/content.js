// ============================================================================
// DAT Browser Extension — Content Script
// Injected into web pages for DOM interaction and visual feedback
// Most tool execution happens via chrome.scripting.executeScript in background.js
// This content script provides persistent visual feedback overlays
// ============================================================================

(() => {
  // Visual feedback overlay for element highlighting
  let highlightOverlay = null;

  function createHighlightOverlay() {
    if (highlightOverlay) return highlightOverlay;

    highlightOverlay = document.createElement('div');
    highlightOverlay.id = 'dat-highlight-overlay';
    highlightOverlay.style.cssText = `
      position: fixed;
      pointer-events: none;
      z-index: 2147483647;
      border: 3px solid #6366f1;
      border-radius: 4px;
      background: rgba(99, 102, 241, 0.1);
      transition: all 0.2s ease;
      display: none;
    `;
    document.body.appendChild(highlightOverlay);
    return highlightOverlay;
  }

  function showHighlight(rect, color = '#6366f1') {
    const overlay = createHighlightOverlay();
    overlay.style.left = `${rect.x - 4}px`;
    overlay.style.top = `${rect.y - 4}px`;
    overlay.style.width = `${rect.width + 8}px`;
    overlay.style.height = `${rect.height + 8}px`;
    overlay.style.borderColor = color;
    overlay.style.background = color === '#22c55e'
      ? 'rgba(34, 197, 94, 0.1)'
      : color === '#ef4444'
        ? 'rgba(239, 68, 68, 0.1)'
        : 'rgba(99, 102, 241, 0.1)';
    overlay.style.display = 'block';
  }

  function hideHighlight() {
    if (highlightOverlay) {
      highlightOverlay.style.display = 'none';
    }
  }

  function flashHighlight(rect, color, durationMs = 800) {
    showHighlight(rect, color);
    setTimeout(hideHighlight, durationMs);
  }

  // Listen for messages from the service worker
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'highlight_element') {
      try {
        const el = document.querySelector(message.selector);
        if (el) {
          const rect = el.getBoundingClientRect();
          flashHighlight(rect, message.color || '#6366f1', message.duration || 1500);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'Element not found' });
        }
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
      return true;
    }

    if (message.type === 'highlight_success') {
      try {
        const el = document.querySelector(message.selector);
        if (el) {
          const rect = el.getBoundingClientRect();
          flashHighlight(rect, '#22c55e', 500);
        }
      } catch { /* ignore */ }
      return;
    }

    if (message.type === 'highlight_error') {
      try {
        const el = document.querySelector(message.selector);
        if (el) {
          const rect = el.getBoundingClientRect();
          flashHighlight(rect, '#ef4444', 800);
        }
      } catch { /* ignore */ }
      return;
    }
  });

  // Clean up on page unload
  window.addEventListener('beforeunload', () => {
    if (highlightOverlay) {
      highlightOverlay.remove();
      highlightOverlay = null;
    }
  });
})();
