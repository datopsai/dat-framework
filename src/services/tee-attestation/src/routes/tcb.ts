import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { TCBInfoService } from '../services/tcbInfoService.js';

const router = Router();

// Validation schemas
const refreshSchema = z.object({
  fmspc: z.string().optional(),
});

export function createTcbRoutes(tcbInfoService: TCBInfoService): Router {
  // GET /api/v1/tee/tcb/:fmspc
  router.get('/:fmspc', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tcbInfo = await tcbInfoService.getTcbInfo(req.params.fmspc);

      res.json({
        success: true,
        data: {
          id: tcbInfo.id,
          fmspc: tcbInfo.fmspc,
          tcbLevels: tcbInfo.tcbLevels,
          fetchedAt: tcbInfo.fetchedAt,
          nextUpdate: tcbInfo.nextUpdate,
          issueDate: tcbInfo.issueDate,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/tee/tcb/refresh
  router.post('/refresh', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = refreshSchema.parse(req.body);
      const result = await tcbInfoService.refreshTcbInfo(body.fmspc);

      res.json({
        success: true,
        data: {
          refreshed: result,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/tee/tcb/providers
  router.get('/providers', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const configs = await tcbInfoService.getProviderConfigs();

      res.json({
        success: true,
        data: {
          providers: configs.map((c) => ({
            id: c.id,
            platform: c.platform,
            enabled: c.enabled,
            attestationIntervalHours: c.attestationIntervalHours,
            maxAttestationAgeHours: c.maxAttestationAgeHours,
            updatedAt: c.updatedAt,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
