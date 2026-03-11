import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { EscrowService } from '../services/escrowService.js';
import { BondService } from '../services/bondService.js';

const router = Router();

// Validation schemas
const lockSchema = z.object({
  bondId: z.string().uuid(),
  agentDid: z.string().min(1),
  actionType: z.string().min(1),
  actionName: z.string().min(1),
  actionAmount: z.number().optional(),
  actionCurrency: z.string().optional(),
  escrowAmount: z.number().positive(),
  cooldownPeriod: z.number().int().positive(),
  authorizationId: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const checkSchema = z.object({
  agentDid: z.string().min(1),
  actionType: z.string().min(1),
  actionAmount: z.number().optional(),
});

export function createEscrowRoutes(
  escrowService: EscrowService,
  bondService: BondService
): Router {
  // POST /api/v1/escrow/lock
  router.post('/lock', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = lockSchema.parse(req.body);
      const escrow = await escrowService.lockEscrow(body as any);

      res.status(201).json({
        success: true,
        data: {
          escrowId: escrow.id,
          bondId: escrow.bondId,
          agentDid: escrow.agentDid,
          status: escrow.status,
          escrowAmount: Number(escrow.escrowAmount),
          cooldownPeriod: escrow.cooldownPeriod,
          lockExpiresAt: escrow.lockExpiresAt,
          createdAt: escrow.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/escrow/check
  router.post('/check', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = checkSchema.parse(req.body);
      const result = await bondService.checkSufficiency(body as any);

      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/escrow/:escrowId
  router.get('/:escrowId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const escrow = await escrowService.getEscrow(req.params.escrowId);

      res.json({
        success: true,
        data: {
          id: escrow.id,
          bondId: escrow.bondId,
          agentDid: escrow.agentDid,
          actionType: escrow.actionType,
          actionName: escrow.actionName,
          actionAmount: escrow.actionAmount ? Number(escrow.actionAmount) : null,
          escrowAmount: Number(escrow.escrowAmount),
          escrowCurrency: escrow.escrowCurrency,
          status: escrow.status,
          cooldownPeriod: escrow.cooldownPeriod,
          lockExpiresAt: escrow.lockExpiresAt,
          releasedAt: escrow.releasedAt,
          slashedAt: escrow.slashedAt,
          slashEventId: escrow.slashEventId,
          authorizationId: escrow.authorizationId,
          createdAt: escrow.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/escrow/:escrowId/release
  router.post('/:escrowId/release', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const escrow = await escrowService.releaseEscrow(req.params.escrowId);

      res.json({
        success: true,
        data: {
          escrowId: escrow.id,
          status: escrow.status,
          releasedAt: escrow.releasedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
