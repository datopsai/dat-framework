// ============================================================================
// DAT Reputation Service - Disputes Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, redis, logger } from '../index.js';
import { requireAdmin } from '../middleware/admin.js';

export const disputesRouter = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const CreateDisputeSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  signalId: z.string().uuid().optional(),
  reason: z.string().min(10).max(2000),
  evidence: z.string().url().optional(),
});

const ResolveDisputeSchema = z.object({
  resolution: z.string().min(10).max(2000),
  status: z.enum(['resolved', 'rejected']),
  resolvedBy: z.string(),
});

// ============================================================================
// Routes
// Note: Specific routes (/admin/pending, /id/:disputeId) must be declared
// before the parameterized /:agentDid route to prevent it from capturing them.
// ============================================================================

/**
 * POST /api/v1/disputes
 * Create a new dispute
 */
disputesRouter.post('/', async (req: Request, res: Response) => {
  try {
    // Validate request body
    const parsed = CreateDisputeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const { agentDid, signalId, reason, evidence } = parsed.data;

    // If signalId provided, verify it exists and belongs to this agent
    if (signalId) {
      const signal = await prisma.trustSignal.findUnique({
        where: { id: signalId },
      });

      if (!signal) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'Trust signal not found',
        });
      }

      if (signal.agentDid !== agentDid) {
        return res.status(400).json({
          error: 'Invalid Request',
          message: 'Signal does not belong to this agent',
        });
      }
    }

    // Check for existing open dispute
    const existingDispute = await prisma.reputationDispute.findFirst({
      where: {
        agentDid,
        signalId,
        status: 'open',
      },
    });

    if (existingDispute) {
      return res.status(409).json({
        error: 'Conflict',
        message: 'An open dispute already exists',
        dispute: existingDispute,
      });
    }

    const dispute = await prisma.reputationDispute.create({
      data: {
        agentDid,
        signalId,
        reason,
        evidence,
        status: 'open',
      },
    });

    res.status(201).json({ dispute });
  } catch (error) {
    logger.error('Error creating dispute', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to create dispute',
    });
  }
});

/**
 * GET /api/v1/disputes/admin/pending
 * Get all pending disputes (admin)
 */
disputesRouter.get('/admin/pending', async (req: Request, res: Response) => {
  try {
    if (!(await requireAdmin(req, res))) return;

    const limit = parseInt(req.query.limit as string) || 50;
    const offset = parseInt(req.query.offset as string) || 0;

    const disputes = await prisma.reputationDispute.findMany({
      where: {
        status: { in: ['open', 'reviewing'] },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      skip: offset,
    });

    const total = await prisma.reputationDispute.count({
      where: {
        status: { in: ['open', 'reviewing'] },
      },
    });

    res.json({
      disputes,
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + disputes.length < total,
      },
    });
  } catch (error) {
    logger.error('Error getting pending disputes', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get pending disputes',
    });
  }
});

/**
 * GET /api/v1/disputes/id/:disputeId
 * Get a specific dispute
 */
disputesRouter.get('/id/:disputeId', async (req: Request, res: Response) => {
  try {
    const { disputeId } = req.params;

    const dispute = await prisma.reputationDispute.findUnique({
      where: { id: disputeId },
    });

    if (!dispute) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Dispute not found',
      });
    }

    res.json({ dispute });
  } catch (error) {
    logger.error('Error getting dispute', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get dispute',
    });
  }
});

/**
 * GET /api/v1/disputes/:agentDid
 * Get disputes for an agent
 */
disputesRouter.get('/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const status = req.query.status as string | undefined;

    const where: { agentDid: string; status?: string } = { agentDid };
    if (status) {
      where.status = status;
    }

    const disputes = await prisma.reputationDispute.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    res.json({ disputes });
  } catch (error) {
    logger.error('Error getting disputes', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get disputes',
    });
  }
});

/**
 * PUT /api/v1/disputes/id/:disputeId/resolve
 * Resolve a dispute (admin only)
 */
disputesRouter.put('/id/:disputeId/resolve', async (req: Request, res: Response) => {
  try {
    const { disputeId } = req.params;

    if (!(await requireAdmin(req, res))) return;

    // Validate request body
    const parsed = ResolveDisputeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const dispute = await prisma.reputationDispute.findUnique({
      where: { id: disputeId },
    });

    if (!dispute) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Dispute not found',
      });
    }

    if (dispute.status !== 'open' && dispute.status !== 'reviewing') {
      return res.status(400).json({
        error: 'Invalid State',
        message: 'Dispute is already resolved',
      });
    }

    const { resolution, status, resolvedBy } = parsed.data;

    const updated = await prisma.reputationDispute.update({
      where: { id: disputeId },
      data: {
        resolution,
        status,
        resolvedBy,
        resolvedAt: new Date(),
      },
    });

    // If resolved in favor of agent and there's a signal, remove it and invalidate cache
    if (status === 'resolved' && dispute.signalId) {
      await prisma.trustSignal.delete({
        where: { id: dispute.signalId },
      });

      // Invalidate reputation cache so score reflects signal removal immediately
      await redis.del(`dat:reputation:${dispute.agentDid}`);

      logger.info('Trust signal removed due to dispute resolution, cache invalidated', {
        disputeId,
        signalId: dispute.signalId,
        agentDid: dispute.agentDid,
      });
    }

    res.json({ dispute: updated });
  } catch (error) {
    logger.error('Error resolving dispute', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to resolve dispute',
    });
  }
});

/**
 * PUT /api/v1/disputes/id/:disputeId/status
 * Update dispute status
 */
disputesRouter.put('/id/:disputeId/status', async (req: Request, res: Response) => {
  try {
    const { disputeId } = req.params;
    const { status } = req.body;

    if (!(await requireAdmin(req, res))) return;

    if (!['open', 'reviewing'].includes(status)) {
      return res.status(400).json({
        error: 'Invalid Status',
        message: 'Status must be "open" or "reviewing"',
      });
    }

    // Prevent backwards state transitions from terminal states
    const dispute = await prisma.reputationDispute.findUnique({
      where: { id: disputeId },
    });

    if (!dispute) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Dispute not found',
      });
    }

    if (dispute.status === 'resolved' || dispute.status === 'rejected') {
      return res.status(400).json({
        error: 'Invalid State Transition',
        message: `Cannot change status of a ${dispute.status} dispute`,
      });
    }

    const updated = await prisma.reputationDispute.update({
      where: { id: disputeId },
      data: { status },
    });

    res.json({ dispute: updated });
  } catch (error) {
    logger.error('Error updating dispute status', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to update dispute status',
    });
  }
});

// Note: /admin/pending and /id/:disputeId routes are declared above /:agentDid
// to prevent the parameterized route from capturing them
