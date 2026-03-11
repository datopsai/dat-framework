// ============================================================================
// Reputation Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const router = Router();
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

// GET /api/v1/reputation/:agentDid - Get reputation score
router.get('/:agentDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await redis.get(`reputation:${req.params.agentDid}`);

    if (!data) {
      res.json({
        success: true,
        data: {
          agentDid: req.params.agentDid,
          trustScore: 50, // Default neutral score
          totalInteractions: 0,
          successRate: 100,
          avgResponseTimeMs: 0,
          fraudIncidents: 0,
          positiveSignals: [],
          negativeSignals: [],
        },
      });
      return;
    }

    res.json({ success: true, data: JSON.parse(data) });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/reputation/:agentDid/signal - Add reputation signal
router.post('/:agentDid/signal', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { type, value, source } = req.body;
    const key = `reputation:${req.params.agentDid}`;

    // Get current reputation
    const data = await redis.get(key);
    const reputation = data ? JSON.parse(data) : {
      agentDid: req.params.agentDid,
      trustScore: 50,
      totalInteractions: 0,
      successRate: 100,
      avgResponseTimeMs: 0,
      fraudIncidents: 0,
      positiveSignals: [],
      negativeSignals: [],
    };

    // Add signal
    const signal = { type, value, source, timestamp: new Date().toISOString() };

    if (value > 0) {
      reputation.positiveSignals.push(signal);
      reputation.trustScore = Math.min(100, reputation.trustScore + value);
    } else {
      reputation.negativeSignals.push(signal);
      reputation.trustScore = Math.max(0, reputation.trustScore + value);
    }

    // Update interaction count
    reputation.totalInteractions++;

    // Keep only last 100 signals
    reputation.positiveSignals = reputation.positiveSignals.slice(-100);
    reputation.negativeSignals = reputation.negativeSignals.slice(-100);

    await redis.set(key, JSON.stringify(reputation));

    res.json({ success: true, data: reputation });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reputation/lookup - Batch lookup
router.post('/lookup', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDids } = req.body;

    if (!Array.isArray(agentDids)) {
      res.status(400).json({ success: false, error: 'agentDids must be an array' });
      return;
    }

    const results: Record<string, any> = {};

    for (const did of agentDids) {
      const data = await redis.get(`reputation:${did}`);
      results[did] = data ? JSON.parse(data) : { trustScore: 50, totalInteractions: 0 };
    }

    res.json({ success: true, data: results });
  } catch (error) {
    next(error);
  }
});

export { router as reputationRoutes };
