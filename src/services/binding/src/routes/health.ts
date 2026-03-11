// ============================================================================
// Health Routes - Binding Service
// ============================================================================

import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

router.get('/', (req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    service: 'dat-binding-service',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

router.get('/ready', async (req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ready',
      service: 'dat-binding-service',
      checks: { database: 'healthy' },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(503).json({
      status: 'not_ready',
      service: 'dat-binding-service',
      checks: { database: 'unhealthy' },
      timestamp: new Date().toISOString(),
    });
  }
});

export { router as healthRoutes };
