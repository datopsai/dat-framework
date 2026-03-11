// ============================================================================
// Health Routes - Authorization Service
// ============================================================================

import { Router, Request, Response } from 'express';
import axios from 'axios';

const router = Router();
const OPA_URL = process.env.OPA_URL || 'http://localhost:8181';

router.get('/', (req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    service: 'dat-authorization-service',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

router.get('/ready', async (req: Request, res: Response) => {
  try {
    await axios.get(`${OPA_URL}/health`);
    res.json({
      status: 'ready',
      service: 'dat-authorization-service',
      checks: { opa: 'healthy' },
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({
      status: 'not_ready',
      service: 'dat-authorization-service',
      checks: { opa: 'unhealthy' },
      timestamp: new Date().toISOString(),
    });
  }
});

export { router as healthRoutes };
