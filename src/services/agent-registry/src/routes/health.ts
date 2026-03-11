// ============================================================================
// Agent Registry Service — Health Check Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

/**
 * GET /health
 * Basic health check
 */
router.get('/', async (_req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    service: 'agent-registry-service',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /health/ready
 * Readiness check (includes database connectivity)
 */
router.get('/ready', async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ready',
      service: 'agent-registry-service',
      version: '1.0.0',
      checks: {
        database: 'healthy',
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(503).json({
      status: 'not_ready',
      service: 'agent-registry-service',
      version: '1.0.0',
      checks: {
        database: 'unhealthy',
      },
      error: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
    });
  }
});

/**
 * GET /health/live
 * Liveness check
 */
router.get('/live', (_req: Request, res: Response) => {
  res.json({
    status: 'alive',
    service: 'agent-registry-service',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /health/info
 * Service information
 */
router.get('/info', (_req: Request, res: Response) => {
  res.json({
    service: 'agent-registry-service',
    version: '1.0.0',
    description: 'DAT Agent Registry — agent management, DID resolution, verification, credentials',
    endpoints: {
      agents: '/api/v1/agents',
      did: '/api/v1/did',
      verification: '/api/v1/verification',
      credentials: '/api/v1/agents/:agentDid/credentials',
    },
    timestamp: new Date().toISOString(),
  });
});

export { router as healthRoutes };
