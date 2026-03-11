// ============================================================================
// Event Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { z } from 'zod';
import * as anomalyService from '../services/anomalyService.js';
import { logger } from '../index.js';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const router = Router();

// ============================================================================
// Internal service authentication middleware
// ============================================================================

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

function requireInternalAuth(req: Request, res: Response, next: NextFunction): void {
  if (!ADMIN_SECRET) {
    // If no secret configured, reject all requests (fail-closed)
    logger.warn('REPUTATION_ADMIN_SECRET not configured — rejecting events request');
    res.status(503).json({ success: false, error: 'Service not configured for authenticated access' });
    return;
  }

  const provided = req.headers['x-admin-secret'] as string | undefined;
  if (!provided) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  try {
    const expected = Buffer.from(ADMIN_SECRET, 'utf8');
    const actual = Buffer.from(provided, 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
  } catch {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  next();
}

// ============================================================================
// Anomaly-Detection Event Forwarding
// ============================================================================

const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL;

/**
 * Map monitoring event status to anomaly-detection's expected enum.
 * Returns null if status cannot be mapped (event will be skipped).
 */
function mapStatus(status: string): 'success' | 'failure' | 'blocked' | null {
  const s = status.toLowerCase();
  if (s === 'success' || s === 'ok' || s === '200') return 'success';
  if (s === 'failure' || s === 'error' || s === 'fail' || s === '500') return 'failure';
  if (s === 'blocked' || s === 'denied' || s === '403') return 'blocked';
  return null;
}

/**
 * Forward a monitoring event to the anomaly-detection webhook.
 * Fire-and-forget with 2s timeout — never blocks the response.
 */
async function forwardToAnomalyDetection(event: any): Promise<void> {
  if (!ANOMALY_DETECTION_URL) return;

  // Anomaly-detection requires did:dat: prefix
  if (!event.agentDid || !event.agentDid.startsWith('did:dat:')) return;

  // Map status — skip if unmappable
  const status = mapStatus(event.result?.status || '');
  if (!status) return;

  const transformed = {
    eventId: event.eventId,
    agentDid: event.agentDid,
    timestamp: event.timestamp,
    actionType: event.action?.type,
    actionName: event.action?.name,
    target: event.action?.target,
    responseTime: event.result?.responseTime,
    status,
    ipAddress: event.context?.ipAddress,
    geolocation: event.context?.geolocation,
  };

  try {
    await fetch(`${ANOMALY_DETECTION_URL}/api/v1/webhook/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [transformed] }),
      signal: AbortSignal.timeout(2000),
    });
  } catch (err) {
    logger.debug('Anomaly-detection forwarding failed (best effort)', {
      error: (err as Error).message,
    });
  }
}

// Helper to increment audit event usage counter
async function incrementAuditEventUsage(): Promise<void> {
  try {
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    const now = new Date();
    const monthKey = now.toISOString().slice(0, 7);
    const dayKey = now.toISOString().slice(0, 10);

    // Increment monthly and daily counters
    await redis.incr(`usage:audit_events:${monthKey}`);
    await redis.incr(`usage:daily:audit_events:${dayKey}`);

    await redis.quit();
  } catch (error) {
    // Silent fail - usage tracking is best effort
  }
}

const EventSchema = z.object({
  eventId: z.string(),
  timestamp: z.string(),
  agentDid: z.string(),
  humanDid: z.string().optional(),
  sessionId: z.string().optional(),
  action: z.object({
    type: z.string(),
    name: z.string(),
    target: z.string().optional(),
    parameters: z.record(z.unknown()).optional(),
  }),
  context: z.object({
    ipAddress: z.string().optional(),
    userAgent: z.string().optional(),
    sessionId: z.string().optional(),
    geolocation: z.object({
      latitude: z.number(),
      longitude: z.number(),
      country: z.string().optional(),
    }).optional(),
    deviceFingerprint: z.string().optional(),
  }).optional(),
  result: z.object({
    status: z.string(),
    responseTime: z.number(),
    errorCode: z.string().optional(),
  }).optional(),
});

// POST /api/v1/events - Log event (internal services only)
router.post('/', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const event = EventSchema.parse(req.body) as any;

    // Calculate risk signals
    const riskSignals = await anomalyService.calculateRiskSignals(event);

    // Store event
    await anomalyService.storeEvent(event);

    // Increment audit event usage counter (async, don't wait)
    incrementAuditEventUsage().catch(() => {});

    // Forward event to anomaly-detection service (async, don't wait)
    forwardToAnomalyDetection(event).catch(() => {});

    // Check for high-risk and trigger alert
    if (riskSignals.aggregateRisk > 0.8) {
      logger.warn('High risk event detected', {
        agentDid: event.agentDid,
        riskScore: riskSignals.aggregateRisk,
      });
    }

    res.status(201).json({
      success: true,
      data: {
        eventId: event.eventId,
        riskSignals,
        recorded: true,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/events/:agentDid - Get events for agent (internal services only)
router.get('/:agentDid', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

    const events = await redis.lrange(`events:${req.params.agentDid}`, 0, 99);
    await redis.quit();

    res.json({
      success: true,
      data: {
        events: events.map((e: string) => JSON.parse(e)),
        count: events.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as eventRoutes };
