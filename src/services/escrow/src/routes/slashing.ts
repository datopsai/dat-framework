import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { SlashingService } from '../services/slashingService.js';

const router = Router();

// Validation schemas
const proposeSchema = z.object({
  bondId: z.string().uuid(),
  agentDid: z.string().min(1),
  proposerDid: z.string().min(1),
  reason: z.string().min(10).max(2000),
  evidenceHash: z.string().min(1),
  evidencePath: z.string().optional(),
  slashPercentage: z.number().min(0.01).max(100),
  metadata: z.record(z.unknown()).optional(),
});

const updateStatusSchema = z.object({
  dvnRoundId: z.string().min(1),
  decision: z.enum(['approved', 'rejected']),
});

export function createSlashingRoutes(slashingService: SlashingService): Router {
  // POST /api/v1/slashing/propose
  router.post('/propose', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = proposeSchema.parse(req.body);
      const event = await slashingService.proposeSlash(body as any);

      res.status(201).json({
        success: true,
        data: {
          slashEventId: event.id,
          bondId: event.bondId,
          agentDid: event.agentDid,
          slashAmount: Number(event.slashAmount),
          slashPercentage: Number(event.slashPercentage),
          status: event.status,
          createdAt: event.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/slashing/:slashEventId
  router.get('/:slashEventId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const event = await slashingService.getSlashEvent(req.params.slashEventId);

      res.json({
        success: true,
        data: {
          id: event.id,
          bondId: event.bondId,
          agentDid: event.agentDid,
          proposerDid: event.proposerDid,
          proposalReason: event.proposalReason,
          evidenceHash: event.evidenceHash,
          evidencePath: event.evidencePath,
          dvnRoundId: event.dvnRoundId,
          slashAmount: Number(event.slashAmount),
          slashPercentage: Number(event.slashPercentage),
          status: event.status,
          executedAt: event.executedAt,
          executedBy: event.executedBy,
          trustScoreImpact: event.trustScoreImpact ? Number(event.trustScoreImpact) : null,
          createdAt: event.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/slashing
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { events, total } = await slashingService.listSlashEvents({
        bondId: req.query.bondId as string,
        agentDid: req.query.agentDid as string,
        status: req.query.status as string,
        limit: Math.min(parseInt(req.query.limit as string) || 50, 100),
        offset: parseInt(req.query.offset as string) || 0,
      });

      res.json({
        success: true,
        data: {
          events: events.map((e) => ({
            id: e.id,
            bondId: e.bondId,
            agentDid: e.agentDid,
            slashAmount: Number(e.slashAmount),
            slashPercentage: Number(e.slashPercentage),
            status: e.status,
            proposerDid: e.proposerDid,
            dvnRoundId: e.dvnRoundId,
            createdAt: e.createdAt,
          })),
          pagination: { total },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/slashing/:slashEventId/execute
  router.post('/:slashEventId/execute', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const event = await slashingService.executeSlash(
        req.params.slashEventId,
        req.body.executedBy
      );

      res.json({
        success: true,
        data: {
          slashEventId: event.id,
          status: event.status,
          slashAmount: Number(event.slashAmount),
          executedAt: event.executedAt,
          executedBy: event.executedBy,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/slashing/:slashEventId/dvn-result (callback from DVN)
  router.post('/:slashEventId/dvn-result', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = updateStatusSchema.parse(req.body);
      const event = await slashingService.updateSlashStatus(
        req.params.slashEventId,
        body.dvnRoundId,
        body.decision
      );

      res.json({
        success: true,
        data: {
          slashEventId: event.id,
          status: event.status,
          dvnRoundId: event.dvnRoundId,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
