// ============================================================================
// Mapping Routes — CRUD for DID-to-NFT bridge mappings
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { requireAdmin } from '../middleware/admin.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const createMappingSchema = z.object({
  agentDid: z.string().min(1),
  ethAddress: z.string().optional(),
  registryAddress: z.string().min(1),
  chainId: z.number().int().positive(),
});

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['pending', 'synced', 'failed', 'paused']).optional(),
});

// ============================================================================
// Public Routes
// ============================================================================

// GET /api/v1/bridge/mappings/:agentDid — Get mapping for a specific agent
router.get('/:agentDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    const mapping = await prisma.bridgeMapping.findUnique({
      where: { agentDid },
      include: {
        transactions: {
          take: 5,
          orderBy: { createdAt: 'desc' },
          select: {
            txHash: true,
            txType: true,
            status: true,
            trustScore: true,
            createdAt: true,
          },
        },
      },
    });

    if (!mapping) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'No bridge mapping found for this agent' },
      });
      return;
    }

    res.json({ success: true, data: mapping });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Admin Routes
// ============================================================================

// POST /api/v1/bridge/mappings — Create a new bridge mapping
router.post('/', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = createMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = (parsed as any).error?.issues || [];
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid request body', details: issues },
      });
      return;
    }

    const { agentDid, ethAddress, registryAddress, chainId } = parsed.data;

    // Check for existing mapping
    const existing = await prisma.bridgeMapping.findUnique({ where: { agentDid } });
    if (existing) {
      res.status(409).json({
        success: false,
        error: { code: 'CONFLICT', message: 'Bridge mapping already exists for this agent' },
      });
      return;
    }

    const mapping = await prisma.bridgeMapping.create({
      data: {
        agentDid,
        ethAddress,
        registryAddress,
        chainId,
        syncStatus: 'pending',
      },
    });

    res.status(201).json({ success: true, data: mapping });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/bridge/mappings — List all mappings (paginated, public for dashboard)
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

    const { page, limit, status } = parsed.data;
    const skip = (page - 1) * limit;

    const where = status ? { syncStatus: status } : {};

    const [mappings, total] = await Promise.all([
      prisma.bridgeMapping.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.bridgeMapping.count({ where }),
    ]);

    res.json({
      success: true,
      data: mappings,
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

// DELETE /api/v1/bridge/mappings/:agentDid — Remove a mapping
router.delete('/:agentDid', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    const mapping = await prisma.bridgeMapping.findUnique({ where: { agentDid } });
    if (!mapping) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'No bridge mapping found for this agent' },
      });
      return;
    }

    // Delete related transactions first
    await prisma.bridgeTransaction.deleteMany({ where: { mappingId: mapping.id } });
    await prisma.bridgeMapping.delete({ where: { agentDid } });

    res.json({ success: true, data: { deleted: true, agentDid } });
  } catch (err) {
    next(err);
  }
});

export { router as mappingsRouter };
