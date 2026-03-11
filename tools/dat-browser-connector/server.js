#!/usr/bin/env node
// ============================================================================
// DAT Browser Connector v1.0.0 — Chrome Extension companion server
// Bridges Chrome browser automation to DAT agent via MCP Connected Apps protocol
// Built-in ngrok tunnel — one command to start everything
//
// ⚠️  DEPRECATED: This tool has been merged into @datplatform/dat-desktop
//     which combines local bridge (19 tools) + browser connector (16 tools)
//     into a single process with one ngrok tunnel.
//     Install: npx @datplatform/dat-desktop
//     This file is kept for backward compatibility.
// ============================================================================

const express = require('express');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// Activity event bus — streams tool executions to SSE clients
const activityBus = new EventEmitter();
activityBus.setMaxListeners(20);

// ============================================================================
// Configuration
// ============================================================================

// Load .env file manually (no dotenv dependency)
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) return;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[key]) process.env[key] = val;
    });
  }
} catch { /* ignore */ }

const PORT = parseInt(process.env.CONNECTOR_PORT || '7078', 10);
const SECRET = process.env.CONNECTOR_SECRET || '';

// Auto-registration config
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || '';
const DAT_ADMIN_SECRET = process.env.DAT_ADMIN_SECRET || '';
const ORG_DID = process.env.ORG_DID || '';
let TUNNEL_URL = process.env.TUNNEL_URL || '';

// Built-in tunnel config
const NGROK_AUTHTOKEN = process.env.NGROK_AUTHTOKEN || '';

// Content limits
const MAX_CONTENT_SIZE = 50 * 1024; // 50KB for page content
const TOOL_TIMEOUT_MS = 30000; // 30s timeout per tool execution

let registeredAppId = null;
let ngrokListener = null;

// ============================================================================
// WebSocket — Extension Communication
// ============================================================================

let extensionSocket = null;
const pendingRequests = new Map(); // requestId → { resolve, reject, timer }

function isExtensionConnected() {
  return extensionSocket && extensionSocket.readyState === 1; // WebSocket.OPEN
}

function sendToExtension(message) {
  if (!isExtensionConnected()) {
    throw new Error('Chrome extension is not connected. Open Chrome and click the DAT Browser Extension icon.');
  }
  extensionSocket.send(JSON.stringify(message));
}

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

    sendToExtension({
      type: 'execute_tool',
      requestId,
      tool,
      arguments: args,
    });
  });
}

// ============================================================================
// Security
// ============================================================================

const BLOCKED_URL_SCHEMES = ['chrome://', 'chrome-extension://', 'devtools://', 'file://', 'about:', 'data:'];

function isUrlSafe(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().trim();
  return !BLOCKED_URL_SCHEMES.some(scheme => lower.startsWith(scheme));
}

function sanitizeOutput(output) {
  if (typeof output !== 'string') return String(output || '');
  let sanitized = output;
  // Redact Bearer tokens
  sanitized = sanitized.replace(/Bearer\s+[a-zA-Z0-9._\-]{20,}/g, 'Bearer [REDACTED]');
  // Redact long hex strings (secrets/tokens)
  sanitized = sanitized.replace(/[a-f0-9]{64,}/gi, '[REDACTED]');
  // Redact email-like patterns in sensitive contexts
  sanitized = sanitized.replace(/password["\s:=]+[^\s"',;]{4,}/gi, 'password=[REDACTED]');
  return sanitized;
}

function truncateOutput(output) {
  const sanitized = sanitizeOutput(output);
  if (sanitized.length <= MAX_CONTENT_SIZE) return sanitized;
  return sanitized.slice(0, MAX_CONTENT_SIZE) + `\n\n... [truncated, showing ${MAX_CONTENT_SIZE} of ${sanitized.length} bytes]`;
}

// ============================================================================
// Tool Definitions (Phase 1: read-only + Phase 2: interactive)
// ============================================================================

const TOOLS = [
  // ---- Phase 1: Read-Only Tools ----
  {
    name: 'connection_status',
    description: 'Check if the Chrome browser extension is connected and get browser info.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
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

  // ---- Phase 2: Interactive Tools (require HITL approval) ----
  {
    name: 'click_element',
    description: 'Click an element on the page by CSS selector. The element is scrolled into view and highlighted before clicking. Requires human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID (optional, default: active tab)' },
        selector: { type: 'string', description: 'CSS selector of the element to click (e.g., "button.submit", "#login-btn")' },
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
    description: 'Type text into a focused or selected input element. Clears existing content first. Requires human approval.',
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
    description: 'Fill multiple form fields at once. Each field is specified by CSS selector and value. Requires human approval.',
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
        key: { type: 'string', description: 'Key to press (e.g., "Enter", "Tab", "Escape", "Backspace", "ctrl+a", "cmd+c")' },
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
// Tool Execution Router
// ============================================================================

async function executeTool(tool, args) {
  // connection_status is handled locally (no extension needed)
  if (tool === 'connection_status') {
    return {
      success: true,
      output: JSON.stringify({
        extensionConnected: isExtensionConnected(),
        companionVersion: '1.0.0',
        tunnelUrl: TUNNEL_URL || null,
        registeredAppId: registeredAppId || null,
        uptime: Math.floor(process.uptime()),
        hostname: os.hostname(),
      }, null, 2),
    };
  }

  // URL validation for navigation tools
  if (tool === 'navigate_url' || tool === 'create_tab') {
    const url = args.url;
    if (url && !isUrlSafe(url)) {
      return { success: false, error: `Blocked URL scheme. Only http:// and https:// URLs are allowed. Got: ${url.slice(0, 50)}` };
    }
  }

  // All other tools require the extension
  try {
    const result = await executeInExtension(tool, args);
    if (result.output && typeof result.output === 'string') {
      result.output = truncateOutput(result.output);
    }
    return result;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ============================================================================
// Auth Middleware
// ============================================================================

function authMiddleware(req, res, next) {
  // Public endpoints: health, tool discovery
  if (req.method === 'GET' && (req.path === '/tools' || req.path === '/')) return next();

  if (!SECRET) return next(); // No secret = no auth

  // Support both Authorization header and ?token= query param (for EventSource SSE)
  const authHeader = req.headers.authorization;
  const queryToken = req.query.token;
  if (authHeader === `Bearer ${SECRET}` || queryToken === SECRET) return next();

  return res.status(401).json({ success: false, error: 'Unauthorized' });
}

// ============================================================================
// Auto-Registration with DAT Agent
// ============================================================================

function maskedHostname() {
  const raw = os.hostname();
  return raw.replace(/^[A-Za-z]+s-/, '');
}

async function autoRegister() {
  if (!DAT_AGENT_URL || !DAT_ADMIN_SECRET || !ORG_DID || !TUNNEL_URL) {
    if (DAT_AGENT_URL && !TUNNEL_URL) {
      console.log('\n  Auto-registration skipped: TUNNEL_URL not set');
      console.log('  Start your tunnel, then set TUNNEL_URL in .env and restart\n');
    }
    return;
  }

  try {
    const registerUrl = `${DAT_AGENT_URL}/api/v1/agent/apps?orgDid=${encodeURIComponent(ORG_DID)}`;
    const response = await fetch(registerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': DAT_ADMIN_SECRET,
      },
      body: JSON.stringify({
        name: 'dat-browser',
        displayName: `DAT Browser (${maskedHostname()})`,
        serverUrl: TUNNEL_URL,
        authHeader: SECRET ? `Bearer ${SECRET}` : undefined,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (response.ok) {
      const data = await response.json();
      registeredAppId = data.data?.id || data.id || null;
      const toolCount = data.discovery?.toolCount || '?';
      console.log(`  ✓ Registered with DAT agent (app ID: ${registeredAppId}, ${toolCount} tools discovered)`);
    } else if (response.status === 409) {
      console.log('  ℹ Browser connector already registered — updating tunnel URL...');
      try {
        const listResp = await fetch(
          `${DAT_AGENT_URL}/api/v1/agent/apps?orgDid=${encodeURIComponent(ORG_DID)}`,
          { headers: { 'X-Admin-Secret': DAT_ADMIN_SECRET }, signal: AbortSignal.timeout(10000) },
        );
        if (listResp.ok) {
          const listData = await listResp.json();
          const existing = (listData.data || []).find(a => a.name === 'dat-browser');
          if (existing) {
            const updateResp = await fetch(`${DAT_AGENT_URL}/api/v1/agent/apps/${existing.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': DAT_ADMIN_SECRET },
              body: JSON.stringify({
                serverUrl: TUNNEL_URL,
                authHeader: SECRET ? `Bearer ${SECRET}` : undefined,
              }),
              signal: AbortSignal.timeout(15000),
            });
            if (updateResp.ok) {
              registeredAppId = existing.id;
              console.log(`  ✓ Updated tunnel URL for existing connector (app ID: ${registeredAppId})`);
            } else {
              console.error(`  ✗ Failed to update connector URL: HTTP ${updateResp.status}`);
            }
          }
        }
      } catch (updateErr) {
        console.error(`  ✗ Failed to update connector URL: ${updateErr.message}`);
      }
    } else {
      const err = await response.text().catch(() => '');
      console.error(`  ✗ Registration failed: HTTP ${response.status} — ${err.slice(0, 200)}`);
    }
  } catch (err) {
    console.error(`  ✗ Registration failed: ${err.message}`);
  }
}

async function autoUnregister() {
  if (!registeredAppId || !DAT_AGENT_URL || !DAT_ADMIN_SECRET) return;

  try {
    const response = await fetch(`${DAT_AGENT_URL}/api/v1/agent/apps/${registeredAppId}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Secret': DAT_ADMIN_SECRET },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      console.log('  ✓ Unregistered from DAT agent');
    }
  } catch {
    // Best effort
  }
}

// ============================================================================
// Built-in ngrok Tunnel
// ============================================================================

async function startNgrokTunnel() {
  try {
    const ngrok = require('@ngrok/ngrok');
    console.log('  Starting ngrok tunnel...');

    ngrokListener = await ngrok.forward({
      addr: PORT,
      authtoken: NGROK_AUTHTOKEN,
    });

    TUNNEL_URL = ngrokListener.url();
    console.log(`  Tunnel:   ${TUNNEL_URL}`);
    console.log('  ✓ ngrok tunnel active (built-in — no separate terminal needed)');
  } catch (err) {
    console.error(`  ✗ ngrok tunnel failed: ${err.message}`);
    console.log('  Falling back to manual tunnel mode');
    console.log(`  Run: ngrok http ${PORT}`);
  }
}

// ============================================================================
// Express App + WebSocket Server
// ============================================================================

const app = express();
const server = http.createServer(app);

app.use(express.json({ limit: '1mb' }));

// CORS
app.use((_req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, ngrok-skip-browser-warning');
  if (_req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(authMiddleware);

// Health check (public)
app.get('/', (_req, res) => {
  res.json({
    name: 'dat-browser-connector',
    version: '1.0.0',
    tools: TOOLS.length,
    extensionConnected: isExtensionConnected(),
    hostname: maskedHostname(),
    streaming: true,
  });
});

// GET /tools — Tool discovery (MCP Connected Apps protocol)
app.get('/tools', (_req, res) => {
  res.json({ tools: TOOLS });
});

// GET /events — Server-Sent Events stream for live activity monitoring
app.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });

  res.write(`data: ${JSON.stringify({
    type: 'connected',
    bridge: 'dat-browser-connector',
    version: '1.0.0',
    tools: TOOLS.length,
    extensionConnected: isExtensionConnected(),
    hostname: maskedHostname(),
    timestamp: new Date().toISOString(),
  })}\n\n`);

  console.log('  ⚡ SSE client connected');

  const onActivity = (event) => {
    try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { /* client gone */ }
  };
  activityBus.on('activity', onActivity);

  const heartbeat = setInterval(() => {
    try {
      res.write(`data: ${JSON.stringify({
        type: 'heartbeat',
        extensionConnected: isExtensionConnected(),
        timestamp: new Date().toISOString(),
      })}\n\n`);
    } catch { /* client gone */ }
  }, 30000);

  req.on('close', () => {
    activityBus.off('activity', onActivity);
    clearInterval(heartbeat);
    console.log('  ⚡ SSE client disconnected');
  });
});

// POST /tools/execute — Tool execution (MCP Connected Apps protocol)
app.post('/tools/execute', async (req, res) => {
  const { tool, arguments: args } = req.body;

  if (!tool || typeof tool !== 'string') {
    return res.status(400).json({ success: false, error: 'Missing tool name' });
  }

  const toolDef = TOOLS.find(t => t.name === tool);
  if (!toolDef) {
    return res.json({ success: false, error: `Unknown tool: ${tool}. Available: ${TOOLS.map(t => t.name).join(', ')}` });
  }

  const startTime = Date.now();
  const argsSummary = JSON.stringify(args || {}).slice(0, 200);
  console.log(`  → ${tool}(${argsSummary.slice(0, 100)})`);

  // Emit start event
  activityBus.emit('activity', {
    type: 'tool_start',
    tool,
    args: argsSummary,
    timestamp: new Date().toISOString(),
  });

  try {
    const result = await executeTool(tool, args || {});
    const durationMs = Date.now() - startTime;
    console.log(`  ← ${tool}: ${result.success ? 'ok' : 'error'} (${(result.output || result.error || '').length} chars, ${durationMs}ms)`);

    activityBus.emit('activity', {
      type: result.success ? 'tool_complete' : 'tool_error',
      tool,
      success: result.success,
      preview: (result.output || result.error || '').slice(0, 150),
      durationMs,
      timestamp: new Date().toISOString(),
    });

    res.json(result);
  } catch (err) {
    const durationMs = Date.now() - startTime;
    console.error(`  ✗ ${tool}: ${err.message} (${durationMs}ms)`);

    activityBus.emit('activity', {
      type: 'tool_error',
      tool,
      success: false,
      error: err.message,
      durationMs,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: false, error: err.message });
  }
});

// ============================================================================
// WebSocket Server (Extension ↔ Companion communication)
// ============================================================================

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  // Only allow one extension connection at a time
  if (extensionSocket && extensionSocket.readyState === 1) {
    console.log('  ⚠ New extension connection replacing existing one');
    extensionSocket.close(1000, 'Replaced by new connection');
  }

  extensionSocket = ws;
  console.log('  🔌 Chrome extension connected');

  activityBus.emit('activity', {
    type: 'extension_connected',
    timestamp: new Date().toISOString(),
  });

  ws.on('message', (data) => {
    try {
      const message = JSON.parse(data.toString());

      // Handle tool execution responses
      if (message.type === 'tool_result' && message.requestId) {
        const pending = pendingRequests.get(message.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingRequests.delete(message.requestId);
          pending.resolve({
            success: message.success !== false,
            output: message.output || message.result || '',
            error: message.error || undefined,
          });
        }
        return;
      }

      // Handle extension status updates
      if (message.type === 'status') {
        activityBus.emit('activity', {
          type: 'extension_status',
          ...message,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      console.log(`  ⚠ Unknown message type from extension: ${message.type}`);
    } catch (err) {
      console.error(`  ✗ Failed to parse extension message: ${err.message}`);
    }
  });

  ws.on('close', (code, reason) => {
    console.log(`  🔌 Chrome extension disconnected (code: ${code})`);
    if (extensionSocket === ws) extensionSocket = null;

    // Reject all pending requests
    for (const [id, pending] of pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Chrome extension disconnected'));
    }
    pendingRequests.clear();

    activityBus.emit('activity', {
      type: 'extension_disconnected',
      timestamp: new Date().toISOString(),
    });
  });

  ws.on('error', (err) => {
    console.error(`  ✗ WebSocket error: ${err.message}`);
  });

  // Send initial handshake
  ws.send(JSON.stringify({
    type: 'handshake',
    companion: 'dat-browser-connector',
    version: '1.0.0',
    tools: TOOLS.map(t => t.name),
  }));
});

// ============================================================================
// Start
// ============================================================================

server.listen(PORT, async () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║       DAT Browser Connector v1.0.0              ║
╚══════════════════════════════════════════════════╝

  Server:     http://localhost:${PORT}
  WebSocket:  ws://localhost:${PORT}/ws
  Tools:      ${TOOLS.length} tools available
  Stream:     GET /events (SSE live activity feed)
  Auth:       ${SECRET ? 'Bearer token required' : 'No auth (set CONNECTOR_SECRET in .env)'}
`);

  console.log('  Tools:');
  TOOLS.forEach(t => {
    const approval = t.requiresApproval ? ' [HITL]' : '';
    console.log(`    • ${t.name} (${t.riskLevel}, ${t.minSandboxLevel})${approval}`);
  });
  console.log('');

  // Start built-in ngrok tunnel
  if (NGROK_AUTHTOKEN && !TUNNEL_URL) {
    await startNgrokTunnel();
  } else if (TUNNEL_URL) {
    console.log(`  Tunnel:   ${TUNNEL_URL} (from .env)`);
  }

  // Auto-register as Connected App
  await autoRegister();

  if (!TUNNEL_URL) {
    console.log(`
  ┌─────────────────────────────────────────────────┐
  │  No tunnel configured. Two options:             │
  │                                                 │
  │  Option A (recommended): Add to .env:           │
  │    NGROK_AUTHTOKEN=your_token_here              │
  │    (get free token: ngrok.com/signup)            │
  │                                                 │
  │  Option B: Run ngrok manually:                  │
  │    ngrok http ${PORT}                            │
  │    Then set TUNNEL_URL in .env and restart       │
  └─────────────────────────────────────────────────┘
`);
  } else {
    console.log(`
  Waiting for Chrome extension to connect...
  Load the extension: chrome://extensions → Load unpacked → tools/dat-browser-extension/
  ✓ Ready!
`);
  }
});

// ============================================================================
// Graceful Shutdown
// ============================================================================

async function shutdown(signal) {
  console.log(`\n  ${signal} received — shutting down...`);

  // Close WebSocket connections
  if (extensionSocket) {
    extensionSocket.close(1000, 'Server shutting down');
  }
  wss.close();

  await autoUnregister();

  if (ngrokListener) {
    try {
      await ngrokListener.close();
      console.log('  ✓ ngrok tunnel closed');
    } catch { /* best effort */ }
  }

  server.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
