// ============================================================================
// DAT Desktop — SSE Activity Stream
// ============================================================================

const { EventEmitter } = require('events');
const { maskedHostname } = require('./helpers');

// Activity event bus — streams tool executions to SSE clients (no Redis needed)
const activityBus = new EventEmitter();
activityBus.setMaxListeners(20); // Support multiple browser tabs

/**
 * Emit an activity event to all connected SSE clients.
 */
function logActivity(event) {
  activityBus.emit('activity', {
    ...event,
    timestamp: event.timestamp || new Date().toISOString(),
  });
}

/**
 * Express route handler for GET /events — Server-Sent Events stream.
 */
function sseHandler(toolCount, extensionConnectedFn) {
  return (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    });

    // Connection event
    res.write(`data: ${JSON.stringify({
      type: 'connected',
      bridge: 'dat-desktop',
      version: '1.0.0',
      tools: toolCount,
      extensionConnected: extensionConnectedFn ? extensionConnectedFn() : false,
      hostname: maskedHostname(),
      timestamp: new Date().toISOString(),
    })}\n\n`);

    console.log('  \u26A1 SSE client connected');

    // Relay activity events to this client
    const onActivity = (event) => {
      try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { /* client gone */ }
    };
    activityBus.on('activity', onActivity);

    // Heartbeat every 30s to keep connection alive through proxies/tunnels
    const heartbeat = setInterval(() => {
      try {
        res.write(`data: ${JSON.stringify({
          type: 'heartbeat',
          extensionConnected: extensionConnectedFn ? extensionConnectedFn() : false,
          timestamp: new Date().toISOString(),
        })}\n\n`);
      } catch { /* client gone */ }
    }, 30000);

    // Cleanup on disconnect
    req.on('close', () => {
      activityBus.off('activity', onActivity);
      clearInterval(heartbeat);
      console.log('  \u26A1 SSE client disconnected');
    });
  };
}

module.exports = {
  activityBus,
  logActivity,
  sseHandler,
};
