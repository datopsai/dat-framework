// ============================================================================
// DAT Desktop — Browser Tools (16 tools)
// Extracted from tools/dat-browser-connector/server.js v1.0.0
// Tool execution happens via WebSocket to the Chrome extension
// ============================================================================

const os = require('os');
const crypto = require('crypto');
const { isUrlSafe, truncateOutput, TOOL_TIMEOUT_MS, MAX_CONTENT_SIZE } = require('./security');
const { getRegisteredAppId } = require('./registration');

// ============================================================================
// WebSocket State — shared with server.js
// ============================================================================

let extensionSocket = null;
const pendingRequests = new Map(); // requestId -> { resolve, reject, timer }

function isExtensionConnected() {
  return extensionSocket && extensionSocket.readyState === 1; // WebSocket.OPEN
}

function setExtensionSocket(ws) {
  extensionSocket = ws;
}

function getExtensionSocket() {
  return extensionSocket;
}

function getPendingRequests() {
  return pendingRequests;
}

/**
 * Send a tool execution request to the Chrome extension and wait for result.
 */
function executeInExtension(tool, args) {
  return new Promise((resolve, reject) => {
    if (!isExtensionConnected()) {
      return reject(new Error('Chrome extension is not connected. Open Chrome and click the DAT Browser Extension icon.'));
    }

    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`Tool execution timed out after ${TOOL_TIMEOUT_MS / 1000}s`));
    }, TOOL_TIMEOUT_MS);

    pendingRequests.set(requestId, { resolve, reject, timer });

    extensionSocket.send(JSON.stringify({
      type: 'execute_tool',
      requestId,
      tool,
      arguments: args,
    }));
  });
}

// ============================================================================
// Tool Definitions
// ============================================================================

const browserToolDefinitions = [
  // ---- Read-Only Tools ----
  {
    name: 'connection_status',
    description: 'Check if the Chrome browser extension is connected and get browser info.',
    inputSchema: { type: 'object', properties: {} },
    riskLevel: 'low',
    minSandboxLevel: 'STRICT',
  },
  {
    name: 'list_tabs',
    description: 'List all open Chrome tabs with their ID, URL, title, and active status.',
    inputSchema: {
      type: 'object',
      properties: {
        windowId: { type: 'number', description: 'Filter tabs by window ID (optional, default: all windows)' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'get_page_info',
    description: 'Get information about the active tab: URL, title, favicon, and page metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID to query (optional, default: active tab)' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'get_page_content',
    description: 'Extract the text content of the current page (max 50KB). Strips scripts, styles, and hidden elements.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        selector: { type: 'string', description: 'CSS selector to extract specific content (optional, default: body)' },
        format: { type: 'string', description: 'Output format: "text" (default) or "html"' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'find_elements',
    description: 'Find elements on the page matching a CSS selector. Returns tag, text content, attributes, and bounding box.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        selector: { type: 'string', description: 'CSS selector (e.g., "button", "a.nav-link", "#search-input")' },
        maxResults: { type: 'number', description: 'Max elements to return (default: 20)' },
      },
      required: ['selector'],
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'take_screenshot',
    description: 'Capture a screenshot of the visible viewport of the active tab. Returns base64-encoded PNG.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab in current window)' },
        quality: { type: 'number', description: 'JPEG quality 0-100 (default: 80). Lower = smaller size.' },
      },
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'navigate_url',
    description: 'Navigate the active tab to a URL. Blocked: chrome://, file://, devtools:// schemes.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to navigate to (must be http:// or https://)' },
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        waitForLoad: { type: 'boolean', description: 'Wait for page load to complete (default: true)' },
      },
      required: ['url'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'scroll_page',
    description: 'Scroll the page up, down, to top, to bottom, or to a specific element.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        direction: { type: 'string', description: '"up", "down", "top", "bottom", or "element"' },
        amount: { type: 'number', description: 'Scroll distance in pixels (default: 500). Ignored for top/bottom/element.' },
        selector: { type: 'string', description: 'CSS selector for element scrolling (required when direction is "element")' },
      },
      required: ['direction'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },
  // ---- Interactive Tools (require HITL approval) ----
  {
    name: 'click_element',
    description: 'Click an element on the page by CSS selector. Requires human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        selector: { type: 'string', description: 'CSS selector of the element to click' },
        index: { type: 'number', description: 'If selector matches multiple elements, click the Nth one (0-based, default: 0)' },
      },
      required: ['selector'],
    },
    riskLevel: 'high',
    minSandboxLevel: 'OPEN',
    requiresApproval: true,
  },
  {
    name: 'type_text',
    description: 'Type text into a focused or selected input element. Requires human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        selector: { type: 'string', description: 'CSS selector of the input element' },
        text: { type: 'string', description: 'Text to type into the element' },
        clearFirst: { type: 'boolean', description: 'Clear existing content before typing (default: true)' },
      },
      required: ['selector', 'text'],
    },
    riskLevel: 'high',
    minSandboxLevel: 'OPEN',
    requiresApproval: true,
  },
  {
    name: 'fill_form',
    description: 'Fill multiple form fields at once. Requires human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        fields: {
          type: 'array',
          description: 'Array of { selector, value } pairs to fill',
          items: {
            type: 'object',
            properties: {
              selector: { type: 'string', description: 'CSS selector for the form field' },
              value: { type: 'string', description: 'Value to set' },
            },
            required: ['selector', 'value'],
          },
        },
      },
      required: ['fields'],
    },
    riskLevel: 'high',
    minSandboxLevel: 'OPEN',
    requiresApproval: true,
  },
  {
    name: 'press_key',
    description: 'Press a keyboard key or shortcut (e.g., "Enter", "Tab", "Escape", "ctrl+a"). Requires human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        key: { type: 'string', description: 'Key to press (e.g., "Enter", "Tab", "Escape", "ctrl+a")' },
        selector: { type: 'string', description: 'CSS selector of element to focus before pressing key (optional)' },
      },
      required: ['key'],
    },
    riskLevel: 'high',
    minSandboxLevel: 'OPEN',
    requiresApproval: true,
  },
  {
    name: 'switch_tab',
    description: 'Switch to a different Chrome tab by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID to switch to (use list_tabs to find IDs)' },
      },
      required: ['tabId'],
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'create_tab',
    description: 'Open a new Chrome tab, optionally navigating to a URL.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to open (optional, default: new tab page)' },
        active: { type: 'boolean', description: 'Make the new tab active (default: true)' },
      },
    },
    riskLevel: 'medium',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'go_back',
    description: 'Navigate the active tab back in browser history.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
  {
    name: 'go_forward',
    description: 'Navigate the active tab forward in browser history.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
      },
    },
    riskLevel: 'low',
    minSandboxLevel: 'ADAPTIVE',
  },
];

// ============================================================================
// Tool Executor
// ============================================================================

async function executeBrowserTool(toolName, args) {
  // connection_status is handled locally (no extension needed)
  if (toolName === 'connection_status') {
    return {
      success: true,
      output: JSON.stringify({
        extensionConnected: isExtensionConnected(),
        version: '1.0.0',
        tunnelUrl: null, // Set by caller if needed
        registeredAppId: getRegisteredAppId(),
        uptime: Math.floor(process.uptime()),
        hostname: os.hostname(),
      }, null, 2),
    };
  }

  // URL validation for navigation tools
  if (toolName === 'navigate_url' || toolName === 'create_tab') {
    const url = args.url;
    if (url && !isUrlSafe(url)) {
      return { success: false, error: `Blocked URL scheme. Only http:// and https:// URLs are allowed. Got: ${url.slice(0, 50)}` };
    }
  }

  // All other tools require the extension
  try {
    const result = await executeInExtension(toolName, args);
    if (result.output && typeof result.output === 'string') {
      result.output = truncateOutput(result.output, MAX_CONTENT_SIZE);
    }
    return result;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  browserToolDefinitions,
  executeBrowserTool,
  isExtensionConnected,
  setExtensionSocket,
  getExtensionSocket,
  getPendingRequests,
};
