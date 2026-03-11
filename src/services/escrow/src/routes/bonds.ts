import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { BondService } from '../services/bondService.js';

const router = Router();

// Validation schemas
const depositSchema = z.object({
  organizationDid: z.string().min(1),
  agentDid: z.string().optional(),
  amount: z.number().positive(),
  currency: z.string().default('DAT_CREDIT'),
  providerType: z.enum(['internal', 'evm']).default('internal'),
  metadata: z.record(z.unknown()).optional(),
});

const listSchema = z.object({
  organizationDid: z.string().optional(),
  agentDid: z.string().optional(),
  status: z.enum(['active', 'locked', 'depleted', 'released']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function createBondRoutes(bondService: BondService): Router {
  // POST /api/v1/escrow/bonds/deposit
  router.post('/deposit', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = depositSchema.parse(req.body);
      const bond = await bondService.deposit(body as any);

      res.status(201).json({
        success: true,
        data: {
          bondId: bond.id,
          organizationDid: bond.organizationDid,
          amount: Number(bond.amount),
          availableAmount: Number(bond.availableAmount),
          currency: bond.currency,
          status: bond.status,
          providerType: bond.providerType,
          depositedAt: bond.depositedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/escrow/bonds/:bondId
  router.get('/:bondId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bond = await bondService.getBond(req.params.bondId);

      res.json({
        success: true,
        data: {
          id: bond.id,
          organizationDid: bond.organizationDid,
          agentDid: bond.agentDid,
          amount: Number(bond.amount),
          lockedAmount: Number(bond.lockedAmount),
          availableAmount: Number(bond.availableAmount),
          currency: bond.currency,
          status: bond.status,
          providerType: bond.providerType,
          providerRef: bond.providerRef,
          depositedAt: bond.depositedAt,
          releasedAt: bond.releasedAt,
          activeEscrows: bond.escrows.length,
          createdAt: bond.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/escrow/bonds
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = listSchema.parse(req.query);
      const { bonds, total } = await bondService.listBonds(query);

      res.json({
        success: true,
        data: {
          bonds: bonds.map((b) => ({
            id: b.id,
            organizationDid: b.organizationDid,
            agentDid: b.agentDid,
            amount: Number(b.amount),
            lockedAmount: Number(b.lockedAmount),
            availableAmount: Number(b.availableAmount),
            currency: b.currency,
            status: b.status,
            providerType: b.providerType,
            depositedAt: b.depositedAt,
          })),
          pagination: {
            total,
            limit: query.limit,
            offset: query.offset,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/escrow/bonds/:bondId/release
  router.post('/:bondId/release', async (req: Request, res: Response, next: NextFunction) => {
    try {
      await bondService.releaseBond(req.params.bondId);

      res.json({
        success: true,
        data: {
          bondId: req.params.bondId,
          status: 'released',
          releasedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/escrow/bonds/:bondId/transactions
  router.get('/:bondId/transactions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);
      const offset = parseInt(req.query.offset as string) || 0;
      const transactions = await bondService.getTransactions(req.params.bondId, limit, offset);

      res.json({
        success: true,
        data: {
          transactions: transactions.map((t) => ({
            id: t.id,
            type: t.type,
            amount: Number(t.amount),
            currency: t.currency,
            balanceAfter: Number(t.balanceAfter),
            lockedAfter: Number(t.lockedAfter),
            escrowId: t.escrowId,
            slashEventId: t.slashEventId,
            description: t.description,
            createdAt: t.createdAt,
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
