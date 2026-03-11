// ============================================================================
// DAT Desktop — Merged Express + WebSocket Server
// Single server, single port, 35 tools (19 bridge + 16 browser)
// ============================================================================

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const { maskedHostname } = require('./helpers');
const { logActivity, sseHandler } = require('./activity');
const { getBridgeToolDefinitions, executeBridgeTool } = require('./bridge-tools');
const {
  browserToolDefinitions,
  executeBrowserTool,
  isExtensionConnected,
  setExtensionSocket,
  getExtensionSocket,
  getPendingRequests,
} = require('./browser-tools');
const { registerApp, unregisterApp, getRegisteredAppId } = require('./registration');
const { startTunnel, closeTunnel } = require('./tunnel');

// ============================================================================
// Server State
// ============================================================================

let httpServer = null;
let tunnelUrl = null;
let allTools = [];
const bridgeToolNames = new Set();
const browserToolNames = new Set();

// ============================================================================
// Build merged tool list
// ============================================================================

function buildToolList(config) {
  const bridge = getBridgeToolDefinitions(config.ALLOWED_PATHS);
  const browser = browserToolDefinitions;

  bridge.forEach(t => bridgeToolNames.add(t.name));
  browser.forEach(t => browserToolNames.add(t.name));

  allTools = [...bridge, ...browser];
  return allTools;
}

// ============================================================================
// Express App
// ============================================================================

function createApp(config) {
  const app = express();

  // Body parsing
  app.use(express.json({ limit: '1mb' }));

  // CORS — permissive for Chrome extension and dashboard
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, ngrok-skip-browser-warning');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // ---- Health / Status ----

  app.get('/', (req, res) => {
    res.json({
      name: 'dat-desktop',
      version: '1.0.0',
      tools: allTools.length,
      bridgeTools: bridgeToolNames.size,
      browserTools: browserToolNames.size,
      extensionConnected: isExtensionConnected(),
      registeredAppId: getRegisteredAppId(),
      tunnelUrl: tunnelUrl || null,
      hostname: maskedHostname(),
      uptime: Math.floor(process.uptime()),
    });
  });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', uptime: Math.floor(process.uptime()) });
  });

  // ---- Tool Discovery (public, no auth) ----

  app.get('/tools', (req, res) => {
    res.json(allTools.map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      riskLevel: tool.riskLevel,
      minSandboxLevel: tool.minSandboxLevel,
      requiresApproval: tool.requiresApproval || false,
    })));
  });

  // ---- SSE Activity Stream ----

  app.get('/events', sseHandler(allTools.length, isExtensionConnected));

  // ---- Tool Execution (auth required) ----

  app.post('/tools/execute', authMiddleware(config), async (req, res) => {
    const { tool, arguments: args } = req.body;

    if (!tool || typeof tool !== 'string') {
      return res.status(400).json({ success: false, error: 'Missing tool name' });
    }

    const toolDef = allTools.find(t => t.name === tool);
    if (!toolDef) {
      return res.json({
        success: false,
        error: `Unknown tool: ${tool}. Available: ${allTools.map(t => t.name).join(', ')}`,
      });
    }

    const startTime = Date.now();
    const argsSummary = JSON.stringify(args || {}).slice(0, 200);
    console.log(`  → ${tool}(${argsSummary.slice(0, 100)})`);

    // Emit start event to SSE clients
    logActivity({
      type: 'tool_start',
      tool,
      args: argsSummary,
    });

    try {
      let result;

      // Route to correct executor
      if (bridgeToolNames.has(tool)) {
        result = await executeBridgeTool(tool, args || {}, config);
      } else if (browserToolNames.has(tool)) {
        result = await executeBrowserTool(tool, args || {});
      } else {
        result = { success: false, error: `Tool "${tool}" has no executor` };
      }

      const durationMs = Date.now() - startTime;
      console.log(`  ← ${tool}: ${result.success ? 'ok' : 'error'} (${(result.output || result.error || '').length} chars, ${durationMs}ms)`);

      logActivity({
        type: result.success ? 'tool_complete' : 'tool_error',
        tool,
        success: result.success,
        preview: (result.output || result.error || '').slice(0, 150),
        durationMs,
      });

      res.json(result);
    } catch (err) {
      const durationMs = Date.now() - startTime;
      console.error(`  ✗ ${tool}: ${err.message} (${durationMs}ms)`);

      logActivity({
        type: 'tool_error',
        tool,
        success: false,
        error: err.message,
        durationMs,
      });

      res.json({ success: false, error: err.message });
    }
  });

  return app;
}

// ============================================================================
// Auth Middleware
// ============================================================================

function authMiddleware(config) {
  return (req, res, next) => {
    if (!config.SECRET) return next(); // No auth configured

    const authHeader = req.headers['authorization'] || '';
    if (authHeader === `Bearer ${config.SECRET}`) return next();

    res.status(401).json({ success: false, error: 'Unauthorized — invalid or missing Bearer token' });
  };
}

// ============================================================================
// WebSocket Server — Chrome Extension Bridge
// ============================================================================

function setupWebSocket(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    // Only allow one extension connection at a time
    const existingSocket = getExtensionSocket();
    if (existingSocket && existingSocket.readyState === 1) {
      console.log('  ⚠ New extension connection replacing existing one');
      existingSocket.close(1000, 'Replaced by new connection');
    }

    setExtensionSocket(ws);
    console.log('  🔌 Chrome extension connected');

    logActivity({ type: 'extension_connected' });

    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString());

        // Handle tool execution responses from the extension
        if (message.type === 'tool_result' && message.requestId) {
          const pending = getPendingRequests().get(message.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            getPendingRequests().delete(message.requestId);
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
          logActivity({ type: 'extension_status', ...message });
          return;
        }

        console.log(`  ⚠ Unknown message type from extension: ${message.type}`);
      } catch (err) {
        console.error(`  ✗ Failed to parse extension message: ${err.message}`);
      }
    });

    ws.on('close', (code, reason) => {
      console.log(`  🔌 Chrome extension disconnected (code: ${code})`);
      if (getExtensionSocket() === ws) setExtensionSocket(null);

      // Reject all pending requests
      const pending = getPendingRequests();
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        p.reject(new Error('Chrome extension disconnected'));
      }
      pending.clear();

      logActivity({ type: 'extension_disconnected' });
    });

    ws.on('error', (err) => {
      console.error(`  ✗ WebSocket error: ${err.message}`);
    });

    // Send initial handshake
    ws.send(JSON.stringify({
      type: 'handshake',
      companion: 'dat-desktop',
      version: '1.0.0',
      tools: allTools.map(t => t.name),
    }));
  });

  return wss;
}

// ============================================================================
// Start Server
// ============================================================================

async function startServer(config) {
  // Build merged tool list
  buildToolList(config);

  // Create Express app
  const app = createApp(config);

  // Create HTTP server (needed for WebSocket upgrade)
  httpServer = http.createServer(app);

  // Set up WebSocket server for Chrome extension
  setupWebSocket(httpServer);

  // Start listening
  await new Promise((resolve, reject) => {
    httpServer.listen(config.PORT, (err) => {
      if (err) return reject(err);
      resolve();
    });
  });

  // Print banner
  console.log(`
╔══════════════════════════════════════════════════╗
║           DAT Desktop v1.0.0                     ║
╚══════════════════════════════════════════════════╝

  Server:     http://localhost:${config.PORT}
  WebSocket:  ws://localhost:${config.PORT}/ws
  Tools:      ${allTools.length} tools (${bridgeToolNames.size} local + ${browserToolNames.size} browser)
  Stream:     GET /events (SSE live activity feed)
  Auth:       ${config.SECRET ? 'Bearer token required' : 'No auth (set DAT_SECRET in .env)'}
  Paths:      ${config.ALLOWED_PATHS.join(', ')}
`);

  // Print tools grouped by type
  console.log('  Local Tools:');
  allTools.filter(t => bridgeToolNames.has(t.name)).forEach(t => {
    const approval = t.requiresApproval ? ' [HITL]' : '';
    console.log(`    • ${t.name} (${t.riskLevel}, ${t.minSandboxLevel})${approval}`);
  });
  console.log('');
  console.log('  Browser Tools:');
  allTools.filter(t => browserToolNames.has(t.name)).forEach(t => {
    const approval = t.requiresApproval ? ' [HITL]' : '';
    console.log(`    • ${t.name} (${t.riskLevel}, ${t.minSandboxLevel})${approval}`);
  });
  console.log('');

  // Start tunnel
  if (config.NGROK_AUTHTOKEN && !config.TUNNEL_URL) {
    tunnelUrl = await startTunnel(config.PORT, config.NGROK_AUTHTOKEN, config.NGROK_DOMAIN);
    if (tunnelUrl) {
      console.log(`  Tunnel:   ${tunnelUrl}`);
    }
  } else if (config.TUNNEL_URL) {
    tunnelUrl = config.TUNNEL_URL;
    console.log(`  Tunnel:   ${tunnelUrl} (from .env)`);
  }

  // Auto-register with DAT agent
  if (tunnelUrl && config.DAT_AGENT_URL && config.DAT_ADMIN_SECRET && config.ORG_DID) {
    await registerApp(tunnelUrl, config);
  } else if (!tunnelUrl) {
    console.log(`
  ┌─────────────────────────────────────────────────┐
  │  No tunnel configured. Two options:             │
  │                                                 │
  │  Option A (recommended): Add to .env:           │
  │    NGROK_AUTHTOKEN=your_token_here              │
  │    (get free token: ngrok.com/signup)            │
  │                                                 │
  │  Option B: Run ngrok manually:                  │
  │    ngrok http ${config.PORT}                            │
  │    Then set TUNNEL_URL in .env and restart       │
  └─────────────────────────────────────────────────┘
`);
  }

  if (tunnelUrl) {
    console.log(`
  ✓ Ready! Browser tools require Chrome extension connected to ws://localhost:${config.PORT}/ws
`);
  }

  return httpServer;
}

// ============================================================================
// Graceful Shutdown
// ============================================================================

async function stopServer(config) {
  console.log('\n  Shutting down...');

  // Unregister from DAT agent
  await unregisterApp(config);

  // Close ngrok tunnel
  await closeTunnel();

  // Close WebSocket connections
  const ws = getExtensionSocket();
  if (ws) {
    try { ws.close(1000, 'Server shutting down'); } catch { /* best effort */ }
    setExtensionSocket(null);
  }

  // Reject any pending requests
  const pending = getPendingRequests();
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error('Server shutting down'));
  }
  pending.clear();

  // Close HTTP server
  if (httpServer) {
    await new Promise(resolve => {
      httpServer.close(() => resolve());
      // Force close after 3s
      setTimeout(resolve, 3000);
    });
    httpServer = null;
  }

  console.log('  ✓ Shutdown complete');
}

module.exports = {
  startServer,
  stopServer,
};
