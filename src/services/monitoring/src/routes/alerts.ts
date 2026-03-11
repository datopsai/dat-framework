// ============================================================================
// Alert Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../index.js';

const router = Router();
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

// POST /api/v1/alerts - Create alert
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid, type, severity, message, metadata } = req.body;

    const alert = {
      id: uuidv4(),
      agentDid,
      type,
      severity,
      message,
      metadata,
      status: 'open',
      createdAt: new Date().toISOString(),
    };

    await redis.lpush('alerts', JSON.stringify(alert));
    await redis.lpush(`alerts:${agentDid}`, JSON.stringify(alert));

    logger.warn('Alert created', { alertId: alert.id, type, severity });

    res.status(201).json({ success: true, data: alert });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts - List alerts
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const alerts = await redis.lrange('alerts', 0, limit - 1);

    res.json({
      success: true,
      data: alerts.map((a) => JSON.parse(a)),
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/:agentDid - Get alerts for agent
router.get('/:agentDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const alerts = await redis.lrange(`alerts:${req.params.agentDid}`, 0, 99);

    res.json({
      success: true,
      data: alerts.map((a) => JSON.parse(a)),
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/alerts/:id - Update alert status
router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status, notes } = req.body;

    // In production, would update in database
    res.json({
      success: true,
      data: { id: req.params.id, status, notes, updatedAt: new Date().toISOString() },
    });
  } catch (error) {
    next(error);
  }
});

export { router as alertRoutes };
