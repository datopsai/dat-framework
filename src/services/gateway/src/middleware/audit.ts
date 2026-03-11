// ============================================================================
// Audit Logging Middleware
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import axios from 'axios';
import { logger } from '../index';

const MONITORING_SERVICE_URL = process.env.MONITORING_SERVICE_URL || 'http://localhost:3005';

export function auditLogger(req: Request, res: Response, next: NextFunction) {
  const auditId = uuidv4();
  const startTime = Date.now();

  // Attach audit ID to response headers
  res.setHeader('X-DAT-Audit-ID', auditId);

  // Log request
  logger.info('Gateway request', {
    auditId,
    method: req.method,
    path: req.path,
    agentDid: req.get('X-DAT-Agent-DID'),
    ip: req.ip,
  });

  // Log response
  res.on('finish', async () => {
    const duration = Date.now() - startTime;

    const auditEvent = {
      eventId: auditId,
      timestamp: new Date().toISOString(),
      agentDid: req.datContext?.agentDid || req.get('X-DAT-Agent-DID'),
      humanDid: req.datContext?.humanDid,
      sessionId: req.datContext?.sessionId,
      action: {
        type: determineActionType(req.path),
        name: determineActionName(req),
        target: req.path,
      },
      context: {
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      },
      result: {
        status: res.statusCode < 400 ? 'success' : 'failure',
        responseTime: duration,
        errorCode: res.statusCode >= 400 ? `HTTP_${res.statusCode}` : undefined,
      },
    };

    // Only send to monitoring if we have an agentDid (skip health checks, metrics, etc.)
    if (auditEvent.agentDid) {
      sendToMonitoring(auditEvent).catch(() => {});
    }

    logger.info('Gateway response', {
      auditId,
      statusCode: res.statusCode,
      duration: `${duration}ms`,
    });
  });

  next();
}

function determineActionType(path: string): string {
  if (path.includes('/mcp')) return 'tool_call';
  if (path.includes('/a2a')) return 'message';
  return 'data_access';
}

function determineActionName(req: Request): string {
  if (req.body?.method) return req.body.method;
  if (req.body?.type) return req.body.type;
  return req.path.split('/').pop() || 'unknown';
}

async function sendToMonitoring(event: any) {
  try {
    await axios.post(`${MONITORING_SERVICE_URL}/api/v1/events`, event, {
      timeout: 1000, // Fast timeout, don't block request
      headers: {
        ...(process.env.REPUTATION_ADMIN_SECRET ? { 'X-Admin-Secret': process.env.REPUTATION_ADMIN_SECRET } : {}),
      },
    });
  } catch (error) {
    // Silently fail - monitoring is best-effort
  }
}
