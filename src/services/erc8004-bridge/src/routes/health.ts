// ============================================================================
// Health & Metrics Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { register } from 'prom-client';
import { isEthereumConfigured } from '../lib/ethereum.js';

const router = Router();

// GET /health
router.get('/', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'erc8004-bridge',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    ethereumConfigured: isEthereumConfigured(),
  });
});

// GET /metrics
router.get('/metrics', async (_req: Request, res: Response) => {
  try {
    res.set('Content-Type', register.contentType);
    const metrics = await register.metrics();
    res.end(metrics);
  } catch (err) {
    res.status(500).end();
  }
});

export { router as healthRouter };
