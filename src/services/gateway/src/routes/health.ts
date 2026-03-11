// ============================================================================
// Health Routes - Gateway Service
// ============================================================================

import { Router, Request, Response } from 'express';

const router = Router();

router.get('/', (req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    service: 'dat-gateway-service',
    version: '1.0.0',
    protocols: ['mcp-1.0', 'a2a-1.0'],
    timestamp: new Date().toISOString(),
  });
});

router.get('/ready', (req: Request, res: Response) => {
  res.json({
    status: 'ready',
    service: 'dat-gateway-service',
    timestamp: new Date().toISOString(),
  });
});

export { router as healthRoutes };
