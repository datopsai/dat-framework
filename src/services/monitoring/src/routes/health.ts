// ============================================================================
// Health Routes - Monitoring Service
// ============================================================================

import { Router, Request, Response } from 'express';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const router = Router();

router.get('/', (req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    service: 'dat-monitoring-service',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

router.get('/ready', async (req: Request, res: Response) => {
  try {
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    await redis.ping();
    await redis.quit();

    res.json({
      status: 'ready',
      service: 'dat-monitoring-service',
      checks: { redis: 'healthy' },
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({
      status: 'not_ready',
      service: 'dat-monitoring-service',
      checks: { redis: 'unhealthy' },
      timestamp: new Date().toISOString(),
    });
  }
});

export { router as healthRoutes };
