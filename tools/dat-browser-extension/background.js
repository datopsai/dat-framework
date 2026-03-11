// ============================================================================
// DAT Browser Extension — Service Worker (background.js)
// Connects to the companion server via WebSocket and executes Chrome API calls
// ============================================================================

const DEFAULT_WS_URL = 'ws://localhost:7077/ws';
const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30000;

let ws = null;
let reconnectAttempts = 0;
let reconnectTimer = null;
let isConnecting = false;

// ============================================================================
// WebSocket Connection to Companion Server
// ============================================================================

async function getWsUrl() {
  try {
    const result = await chrome.storage.local.get('wsUrl');
    return result.wsUrl || DEFAULT_WS_URL;
  } catch {
    return DEFAULT_WS_URL;
  }
}

async function connect() {
  if (isConnecting || (ws && ws.readyState === WebSocket.OPEN)) return;
  isConnecting = true;

  const wsUrl = await getWsUrl();

  try {
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      console.log('[DAT] Connected to companion server');
      isConnecting = false;
      reconnectAttempts = 0;
      updateBadge('on');
      broadcastStatus({ connected: true });
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        handleMessage(message);
      } catch (err) {
        console.error('[DAT] Failed to parse message:', err);
      }
    };

    ws.onclose = (event) => {
      console.log(`[DAT] Disconnected (code: ${event.code})`);
      ws = null;
      isConnecting = false;
      updateBadge('off');
      broadcastStatus({ connected: false });
      scheduleReconnect();
    };

    ws.onerror = (err) => {
      console.error('[DAT] WebSocket error');
      isConnecting = false;
    };
  } catch (err) {
    console.error('[DAT] Connection failed:', err);
    isConnecting = false;
    scheduleReconnect();
  }
}

function disconnect() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 999; // Prevent auto-reconnect
  if (ws) {
    ws.close(1000, 'User disconnected');
    ws = null;
  }
  updateBadge('off');
  broadcastStatus({ connected: false });
}

function scheduleReconnect() {
  if (reconnectAttempts > 50) return; // Give up after ~50 attempts
  const delay = Math.min(RECONNECT_BASE_MS * Math.pow(1.5, reconnectAttempts), RECONNECT_MAX_MS);
  reconnectAttempts++;
  console.log(`[DAT] Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${reconnectAttempts})`);
  reconnectTimer = setTimeout(connect, delay);
}

function sendToCompanion(message) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

// ============================================================================
// Message Handler — Route tool execution requests
// ============================================================================

async function handleMessage(message) {
  if (message.type === 'handshake') {
    console.log(`[DAT] Handshake from companion v${message.version} (${message.tools.length} tools)`);
    return;
  }

  if (message.type === 'execute_tool') {
    const { requestId, tool, arguments: args } = message;
    console.log(`[DAT] Execute: ${tool}`, args);

    try {
      const result = await executeTool(tool, args || {});
      sendToCompanion({
        type: 'tool_result',
        requestId,
        success: result.success !== false,
        output: result.output || '',
        error: result.error || undefined,
      });
    } catch (err) {
      sendToCompanion({
        type: 'tool_result',
        requestId,
        success: false,
        error: err.message || 'Unknown error',
      });
    }
    return;
  }
}

// ============================================================================
// Tool Execution — Chrome API implementations
// ============================================================================

async function executeTool(tool, args) {
  switch (tool) {
    case 'list_tabs':
      return await toolListTabs(args);
    case 'get_page_info':
      return await toolGetPageInfo(args);
    case 'get_page_content':
      return await toolGetPageContent(args);
    case 'find_elements':
      return await toolFindElements(args);
    case 'take_screenshot':
      return await toolTakeScreenshot(args);
    case 'navigate_url':
      return await toolNavigateUrl(args);
    case 'scroll_page':
      return await toolScrollPage(args);
    case 'click_element':
      return await toolClickElement(args);
    case 'type_text':
      return await toolTypeText(args);
    case 'fill_form':
      return await toolFillForm(args);
    case 'press_key':
      return await toolPressKey(args);
    case 'switch_tab':
      return await toolSwitchTab(args);
    case 'create_tab':
      return await toolCreateTab(args);
    case 'go_back':
      return await toolGoBack(args);
    case 'go_forward':
      return await toolGoForward(args);
    default:
      return { success: false, error: `Unknown tool: ${tool}` };
  }
}

// ---- Helper: Get target tab ----

async function getTargetTab(tabId) {
  if (tabId) {
    return await chrome.tabs.get(tabId);
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('No active tab found');
  return tab;
}

// ---- Helper: Execute script in tab ----

async function executeScript(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  if (results && results[0]) {
    return results[0].result;
  }
  return null;
}

// ---- Phase 1: Read-Only Tools ----

async function toolListTabs(args) {
  const queryOpts = {};
  if (args.windowId) queryOpts.windowId = args.windowId;

  const tabs = await chrome.tabs.query(queryOpts);
  const tabList = tabs.map(t => ({
    id: t.id,
    url: t.url,
    title: t.title,
    active: t.active,
    windowId: t.windowId,
    index: t.index,
    pinned: t.pinned,
    status: t.status,
  }));

  return {
    success: true,
    output: `Found ${tabList.length} tabs:\n\n${tabList.map(t =>
      `[${t.id}] ${t.active ? '→ ' : '  '}${t.title}\n   ${t.url}`
    ).join('\n\n')}\n\nJSON:\n${JSON.stringify(tabList, null, 2)}`,
  };
}

async function toolGetPageInfo(args) {
  const tab = await getTargetTab(args.tabId);

  // Get page metadata from content script
  let meta = {};
  try {
    meta = await executeScript(tab.id, () => {
      const metas = {};
      document.querySelectorAll('meta').forEach(m => {
        const name = m.getAttribute('name') || m.getAttribute('property');
        if (name) metas[name] = m.getAttribute('content');
      });
      return {
        description: metas['description'] || metas['og:description'] || '',
        ogTitle: metas['og:title'] || '',
        ogImage: metas['og:image'] || '',
        canonical: document.querySelector('link[rel="canonical"]')?.href || '',
        h1: document.querySelector('h1')?.textContent?.trim() || '',
        formCount: document.querySelectorAll('form').length,
        linkCount: document.querySelectorAll('a[href]').length,
        inputCount: document.querySelectorAll('input, textarea, select').length,
      };
    });
  } catch {
    // Content script may fail on chrome:// pages
  }

  return {
    success: true,
    output: JSON.stringify({
      tabId: tab.id,
      url: tab.url,
      title: tab.title,
      favIconUrl: tab.favIconUrl,
      status: tab.status,
      ...meta,
    }, null, 2),
  };
}

async function toolGetPageContent(args) {
  const tab = await getTargetTab(args.tabId);
  const selector = args.selector || 'body';
  const format = args.format || 'text';

  const content = await executeScript(tab.id, (sel, fmt) => {
    const el = document.querySelector(sel);
    if (!el) return null;

    if (fmt === 'html') {
      // Strip scripts and styles
      const clone = el.cloneNode(true);
      clone.querySelectorAll('script, style, noscript').forEach(s => s.remove());
      return clone.innerHTML.trim();
    }

    // Text mode — clean extraction
    const clone = el.cloneNode(true);
    clone.querySelectorAll('script, style, noscript, [hidden], [aria-hidden="true"]').forEach(s => s.remove());
    return clone.innerText.trim();
  }, [selector, format]);

  if (content === null) {
    return { success: false, error: `No element found matching selector: ${selector}` };
  }

  return { success: true, output: content };
}

async function toolFindElements(args) {
  const tab = await getTargetTab(args.tabId);
  const maxResults = Math.min(args.maxResults || 20, 50);

  const elements = await executeScript(tab.id, (sel, max) => {
    const els = Array.from(document.querySelectorAll(sel)).slice(0, max);
    return els.map((el, i) => {
      const rect = el.getBoundingClientRect();
      const attrs = {};
      for (const attr of el.attributes) {
        if (['id', 'class', 'name', 'type', 'href', 'src', 'placeholder', 'value', 'role', 'aria-label'].includes(attr.name)) {
          attrs[attr.name] = attr.value;
        }
      }
      return {
        index: i,
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || '').trim().slice(0, 100),
        attributes: attrs,
        visible: rect.width > 0 && rect.height > 0,
        bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      };
    });
  }, [args.selector, maxResults]);

  if (!elements || elements.length === 0) {
    return { success: true, output: `No elements found matching: ${args.selector}` };
  }

  return {
    success: true,
    output: `Found ${elements.length} element(s) matching "${args.selector}":\n\n${elements.map(el =>
      `[${el.index}] <${el.tag}> "${el.text.slice(0, 60)}" ${el.visible ? '' : '(hidden)'}\n` +
      `    ${Object.entries(el.attributes).map(([k, v]) => `${k}="${v}"`).join(' ')}\n` +
      `    Bounds: ${el.bounds.x},${el.bounds.y} ${el.bounds.width}x${el.bounds.height}`
    ).join('\n\n')}\n\nJSON:\n${JSON.stringify(elements, null, 2)}`,
  };
}

async function toolTakeScreenshot(args) {
  const tab = await getTargetTab(args.tabId);

  // Must activate the tab's window for captureVisibleTab
  await chrome.windows.update(tab.windowId, { focused: true });
  if (!tab.active) {
    await chrome.tabs.update(tab.id, { active: true });
    // Small delay to let the tab render
    await new Promise(r => setTimeout(r, 300));
  }

  const quality = Math.min(Math.max(args.quality || 80, 10), 100);
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
    format: 'jpeg',
    quality,
  });

  // Remove data:image/jpeg;base64, prefix
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');

  return {
    success: true,
    output: JSON.stringify({
      format: 'jpeg',
      quality,
      size: base64.length,
      tabId: tab.id,
      url: tab.url,
      title: tab.title,
      base64,
    }),
  };
}

async function toolNavigateUrl(args) {
  const tab = await getTargetTab(args.tabId);
  const waitForLoad = args.waitForLoad !== false;

  await chrome.tabs.update(tab.id, { url: args.url });

  if (waitForLoad) {
    // Wait for page load (up to 15s)
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 15000);
      const listener = (tabId, changeInfo) => {
        if (tabId === tab.id && changeInfo.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          clearTimeout(timeout);
          setTimeout(resolve, 500); // Extra 500ms for rendering
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });
  }

  const updated = await chrome.tabs.get(tab.id);
  return {
    success: true,
    output: `Navigated to: ${updated.url}\nTitle: ${updated.title}\nStatus: ${updated.status}`,
  };
}

async function toolScrollPage(args) {
  const tab = await getTargetTab(args.tabId);
  const direction = args.direction;
  const amount = args.amount || 500;

  const result = await executeScript(tab.id, (dir, amt, sel) => {
    if (dir === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return { scrolledTo: 'top', y: 0 };
    }
    if (dir === 'bottom') {
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      return { scrolledTo: 'bottom', y: document.body.scrollHeight };
    }
    if (dir === 'element' && sel) {
      const el = document.querySelector(sel);
      if (!el) return { error: `Element not found: ${sel}` };
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const rect = el.getBoundingClientRect();
      return { scrolledTo: 'element', selector: sel, y: Math.round(window.scrollY + rect.top) };
    }
    if (dir === 'up') {
      window.scrollBy({ top: -amt, behavior: 'smooth' });
      return { scrolledTo: 'up', amount: amt, y: Math.round(window.scrollY - amt) };
    }
    if (dir === 'down') {
      window.scrollBy({ top: amt, behavior: 'smooth' });
      return { scrolledTo: 'down', amount: amt, y: Math.round(window.scrollY + amt) };
    }
    return { error: `Unknown direction: ${dir}` };
  }, [direction, amount, args.selector]);

  if (result?.error) {
    return { success: false, error: result.error };
  }

  return { success: true, output: JSON.stringify(result, null, 2) };
}

// ---- Phase 2: Interactive Tools (require HITL approval) ----

async function toolClickElement(args) {
  const tab = await getTargetTab(args.tabId);
  const index = args.index || 0;

  const result = await executeScript(tab.id, (sel, idx) => {
    const els = document.querySelectorAll(sel);
    if (!els.length) return { error: `No elements found: ${sel}` };
    if (idx >= els.length) return { error: `Index ${idx} out of range (found ${els.length} elements)` };

    const el = els[idx];

    // Scroll into view
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // Highlight briefly
    const origOutline = el.style.outline;
    const origOutlineOffset = el.style.outlineOffset;
    el.style.outline = '3px solid #f59e0b';
    el.style.outlineOffset = '2px';

    // Click after highlight
    setTimeout(() => {
      el.click();
      setTimeout(() => {
        el.style.outline = origOutline;
        el.style.outlineOffset = origOutlineOffset;
      }, 500);
    }, 300);

    const rect = el.getBoundingClientRect();
    return {
      clicked: true,
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || '').trim().slice(0, 100),
      bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    };
  }, [args.selector, index]);

  if (result?.error) {
    return { success: false, error: result.error };
  }

  return {
    success: true,
    output: `Clicked <${result.tag}> "${result.text.slice(0, 60)}"\nBounds: ${result.bounds.x},${result.bounds.y} ${result.bounds.width}x${result.bounds.height}`,
  };
}

async function toolTypeText(args) {
  const tab = await getTargetTab(args.tabId);
  const clearFirst = args.clearFirst !== false;

  const result = await executeScript(tab.id, (sel, text, clear) => {
    const el = document.querySelector(sel);
    if (!el) return { error: `Element not found: ${sel}` };

    // Focus the element
    el.focus();
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // Highlight
    const origOutline = el.style.outline;
    el.style.outline = '3px solid #6366f1';

    if (clear) {
      el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // Set value and dispatch events
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));

    setTimeout(() => { el.style.outline = origOutline; }, 1000);

    return {
      typed: true,
      tag: el.tagName.toLowerCase(),
      value: el.value.slice(0, 100),
    };
  }, [args.selector, args.text, clearFirst]);

  if (result?.error) {
    return { success: false, error: result.error };
  }

  return {
    success: true,
    output: `Typed into <${result.tag}>: "${result.value.slice(0, 60)}"`,
  };
}

async function toolFillForm(args) {
  const tab = await getTargetTab(args.tabId);
  const fields = args.fields;

  if (!Array.isArray(fields) || fields.length === 0) {
    return { success: false, error: 'fields must be a non-empty array of { selector, value } pairs' };
  }

  const results = await executeScript(tab.id, (fieldList) => {
    const output = [];
    for (const { selector, value } of fieldList) {
      const el = document.querySelector(selector);
      if (!el) {
        output.push({ selector, success: false, error: 'Element not found' });
        continue;
      }

      el.focus();
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });

      // Handle different input types
      const tag = el.tagName.toLowerCase();
      const type = (el.type || '').toLowerCase();

      if (tag === 'select') {
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (type === 'checkbox' || type === 'radio') {
        el.checked = value === 'true' || value === '1' || value === true;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // Brief green highlight
      const orig = el.style.outline;
      el.style.outline = '2px solid #22c55e';
      setTimeout(() => { el.style.outline = orig; }, 800);

      output.push({ selector, success: true, tag, value: String(value).slice(0, 50) });
    }
    return output;
  }, [fields]);

  const succeeded = results.filter(r => r.success).length;
  const failed = results.filter(r => !r.success).length;

  return {
    success: failed === 0,
    output: `Filled ${succeeded}/${results.length} fields${failed > 0 ? ` (${failed} failed)` : ''}:\n\n${
      results.map(r => r.success
        ? `  ✓ ${r.selector} → "${r.value}"`
        : `  ✗ ${r.selector} — ${r.error}`
      ).join('\n')
    }`,
  };
}

async function toolPressKey(args) {
  const tab = await getTargetTab(args.tabId);

  if (args.selector) {
    await executeScript(tab.id, (sel) => {
      const el = document.querySelector(sel);
      if (el) el.focus();
    }, [args.selector]);
  }

  const result = await executeScript(tab.id, (keyStr) => {
    // Parse key string: "ctrl+a", "Enter", "Shift+Tab"
    const parts = keyStr.split('+').map(p => p.trim().toLowerCase());
    const key = parts.pop();
    const modifiers = {
      ctrlKey: parts.includes('ctrl') || parts.includes('control'),
      shiftKey: parts.includes('shift'),
      altKey: parts.includes('alt'),
      metaKey: parts.includes('cmd') || parts.includes('meta') || parts.includes('command'),
    };

    // Map common key names
    const keyMap = {
      enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape',
      backspace: 'Backspace', delete: 'Delete', space: ' ',
      up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    };
    const actualKey = keyMap[key] || key;

    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: actualKey, ...modifiers, bubbles: true }));
    target.dispatchEvent(new KeyboardEvent('keyup', { key: actualKey, ...modifiers, bubbles: true }));

    return { pressed: keyStr, target: target.tagName.toLowerCase() };
  }, [args.key]);

  return {
    success: true,
    output: `Pressed "${args.key}" on <${result.target}>`,
  };
}

async function toolSwitchTab(args) {
  await chrome.tabs.update(args.tabId, { active: true });
  const tab = await chrome.tabs.get(args.tabId);
  await chrome.windows.update(tab.windowId, { focused: true });

  return {
    success: true,
    output: `Switched to tab [${tab.id}]: ${tab.title}\n${tab.url}`,
  };
}

async function toolCreateTab(args) {
  const createOpts = {};
  if (args.url) createOpts.url = args.url;
  if (args.active === false) createOpts.active = false;

  const tab = await chrome.tabs.create(createOpts);

  return {
    success: true,
    output: `Created new tab [${tab.id}]: ${tab.url || 'chrome://newtab'}\nActive: ${tab.active}`,
  };
}

async function toolGoBack(args) {
  const tab = await getTargetTab(args.tabId);
  await chrome.tabs.goBack(tab.id);
  // Wait for navigation
  await new Promise(r => setTimeout(r, 1000));
  const updated = await chrome.tabs.get(tab.id);

  return {
    success: true,
    output: `Navigated back to: ${updated.url}\nTitle: ${updated.title}`,
  };
}

async function toolGoForward(args) {
  const tab = await getTargetTab(args.tabId);
  await chrome.tabs.goForward(tab.id);
  await new Promise(r => setTimeout(r, 1000));
  const updated = await chrome.tabs.get(tab.id);

  return {
    success: true,
    output: `Navigated forward to: ${updated.url}\nTitle: ${updated.title}`,
  };
}

// ============================================================================
// Badge & Status
// ============================================================================

function updateBadge(state) {
  if (state === 'on') {
    chrome.action.setBadgeText({ text: 'ON' });
    chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

function broadcastStatus(status) {
  // Persist to storage so popup can read on open (even if message is missed)
  chrome.storage.local.set({ connectionStatus: status.connected });
  // Send to popup if open
  chrome.runtime.sendMessage({ type: 'status_update', ...status }).catch(() => {});
}

// ============================================================================
// Listen for messages from popup
// ============================================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'get_status') {
    sendResponse({
      connected: ws && ws.readyState === WebSocket.OPEN,
      wsUrl: null, // Will be fetched from storage by popup
    });
    return true;
  }

  if (message.type === 'connect') {
    reconnectAttempts = 0;
    connect();
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'disconnect') {
    disconnect();
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'set_ws_url') {
    chrome.storage.local.set({ wsUrl: message.url });
    // Reconnect with new URL
    disconnect();
    reconnectAttempts = 0;
    setTimeout(connect, 500);
    sendResponse({ ok: true });
    return true;
  }
});

// ============================================================================
// Auto-connect on startup
// ============================================================================

connect();

// Keep alive — reconnect if WebSocket drops
setInterval(() => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    connect();
  }
}, 25000);
