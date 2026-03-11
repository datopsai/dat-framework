// ============================================================================
// Transaction Routes — Bridge transaction history
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { requireAdmin } from '../middleware/admin.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['pending', 'submitted', 'confirmed', 'failed']).optional(),
  txType: z.enum(['register', 'update_score', 'batch_update']).optional(),
  batchId: z.string().optional(),
});

// ============================================================================
// Public Routes (read-only, no sensitive data — tx hashes are public on Etherscan)
// ============================================================================

// GET /api/v1/bridge/transactions — List recent transactions (paginated)
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid query parameters' },
      });
      return;
    }

    const { page, limit, status, txType, batchId } = parsed.data;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (status) where.status = status;
    if (txType) where.txType = txType;
    if (batchId) where.batchId = batchId;

    const [transactions, total] = await Promise.all([
      prisma.bridgeTransaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          mapping: {
            select: { agentDid: true, nftTokenId: true },
          },
        },
      }),
      prisma.bridgeTransaction.count({ where }),
    ]);

    res.json({
      success: true,
      data: transactions,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/bridge/transactions/:txHash — Get transaction by hash
router.get('/:txHash', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { txHash } = req.params;

    const transaction = await prisma.bridgeTransaction.findUnique({
      where: { txHash },
      include: {
        mapping: {
          select: { agentDid: true, nftTokenId: true, chainId: true, registryAddress: true },
        },
      },
    });

    if (!transaction) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Transaction not found' },
      });
      return;
    }

    res.json({ success: true, data: transaction });
  } catch (err) {
    next(err);
  }
});

export { router as transactionsRouter };
