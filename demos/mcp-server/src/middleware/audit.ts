// ============================================================================
// Audit Middleware
// Logs all tool calls to DAT Monitoring Service
// ============================================================================

import { Request, Response, NextFunction } from 'express';

const MONITORING_URL = process.env.MONITORING_SERVICE_URL || 'http://localhost:3005';

let auditCounter = 0;

export function auditLogger(req: Request, res: Response, next: NextFunction): void {
  const startTime = Date.now();
  const auditId = `mcp_audit_${Date.now()}_${++auditCounter}`;

  // Attach audit ID to response header
  res.setHeader('X-DAT-Audit-ID', auditId);

  // Capture response end
  const originalEnd = res.end.bind(res);
  res.end = function (...args: any[]) {
    const responseTime = Date.now() - startTime;
    const datCtx = req.datContext;

    // Log to monitoring service (async, non-blocking)
    if (datCtx) {
      logEvent({
        eventId: auditId,
        timestamp: new Date().toISOString(),
        agentDid: datCtx.agentDid,
        action: {
          type: 'tool_call',
          name: req.params.toolName || req.path,
          target: req.originalUrl,
        },
        context: {
          ipAddress: req.ip || 'unknown',
          userAgent: req.headers['user-agent'] || 'unknown',
        },
        result: {
          status: res.statusCode < 400 ? 'success' : 'failure',
          statusCode: res.statusCode,
          responseTime,
        },
      }).catch(() => {});
    }

    return originalEnd(...args);
  } as any;

  next();
}

async function logEvent(event: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${MONITORING_URL}/api/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentDid: event.agentDid,
        eventType: 'mcp_tool_call',
        severity: 'info',
        details: event,
        source: 'mcp-server-demo',
        timestamp: event.timestamp,
      }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Best effort — don't fail the request
  }
}
