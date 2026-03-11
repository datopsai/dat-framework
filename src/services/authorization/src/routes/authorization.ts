// ============================================================================
// Authorization Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as authService from '../services/authorizationService.js';
import { redis } from '../index.js';

const router = Router();
const MONITORING_SERVICE_URL = process.env.MONITORING_SERVICE_URL || 'http://localhost:3005';

// Helper to increment usage counter
async function incrementAuthorizationUsage(): Promise<void> {
  try {
    await fetch(`${MONITORING_SERVICE_URL}/api/v1/usage/increment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'authorizations', count: 1 }),
    });
  } catch (error) {
    // Silent fail - usage tracking is best effort
  }
}

const AuthorizationRequestSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  action: z.object({
    type: z.enum(['tool_call', 'message', 'transaction', 'data_access']),
    name: z.string(),
    target: z.string().optional(),
    parameters: z.record(z.unknown()).optional(),
    amount: z.number().optional(),
    currency: z.string().optional(),
  }),
  context: z.object({
    humanDid: z.string().optional(),
    sessionId: z.string().optional(),
    bindingId: z.string().optional(),
    scopes: z.array(z.string()).optional(),
    spendingLimits: z.object({
      maxAmount: z.number(),
      currency: z.string(),
      period: z.string(),
      currentSpend: z.number().optional(),
    }).optional(),
    ipAddress: z.string().optional(),
    userAgent: z.string().optional(),
    riskScore: z.number().optional(),
  }),
  agent: z.object({
    verificationStatus: z.string(),
    verificationLevel: z.string().optional(),
    trustScore: z.number(),
    capabilities: z.object({
      actions: z.array(z.object({
        name: z.string(),
        riskLevel: z.string(),
      })),
    }).optional(),
  }).optional(),
});

// POST /api/v1/authorize - Check authorization
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = AuthorizationRequestSchema.parse(req.body);
    const result = await authService.checkAuthorization(input as any);

    // Increment authorization usage counter (async, don't wait)
    incrementAuthorizationUsage().catch(() => {});

    // Phase 2: Track per-agent authorization count for cross-reference monitoring
    if (result.allowed) {
      const today = new Date().toISOString().slice(0, 10);
      const key = `dat:authz:count:${input.agentDid}:${today}`;
      redis.incr(key).then(() => redis.expire(key, 2592000)).catch(() => {}); // 30-day TTL
    }

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/authorize/batch - Batch authorization check
router.post('/batch', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { requests } = req.body;
    if (!Array.isArray(requests)) {
      res.status(400).json({ success: false, error: 'requests must be an array' });
      return;
    }
    const results = await authService.checkBatchAuthorization(requests);

    // Phase 2: Track per-agent authorization counts for allowed batch decisions
    const today = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < results.length; i++) {
      if (results[i].allowed && requests[i]?.agentDid) {
        const key = `dat:authz:count:${requests[i].agentDid}:${today}`;
        redis.incr(key).then(() => redis.expire(key, 2592000)).catch(() => {}); // 30-day TTL
      }
    }

    res.json({ success: true, data: results });
  } catch (error) {
    next(error);
  }
});

export { router as authorizationRoutes };
