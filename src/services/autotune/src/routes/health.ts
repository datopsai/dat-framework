// ============================================================================
// Health Check Route
// ============================================================================

import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  try {
    // Check database
    await prisma.$queryRawUnsafe('SELECT 1');

    // Check Redis
    await redis.ping();

    res.json({
      status: 'healthy',
      service: 'autotune-service',
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(503).json({
      status: 'unhealthy',
      service: 'autotune-service',
      error: err.message,
      timestamp: new Date().toISOString(),
    });
  }
});
