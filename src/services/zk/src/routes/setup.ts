import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../lib/prisma.js';
import { DATError, ZKErrorCodes } from '@dat/types';

const router = Router();

// Validation schemas
const contributeSchema = z.object({
  circuitId: z.string().min(1),
  contributorId: z.string().min(1),
  contributorName: z.string().optional(),
  contributionHash: z.string().min(1),
  entropy: z.string().optional(),
});

export function createSetupRoutes(prisma: PrismaClient): Router {
  // POST /api/v1/zk/setup/contribute
  router.post('/contribute', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = contributeSchema.parse(req.body);

      // Find or create a ceremony for this circuit
      let ceremony = await prisma.setupCeremony.findFirst({
        where: {
          circuitId: body.circuitId,
          status: 'in_progress',
        },
      });

      if (!ceremony) {
        ceremony = await prisma.setupCeremony.create({
          data: {
            circuitId: body.circuitId,
            status: 'in_progress',
            contributions: [],
          },
        });
      }

      // Add contribution
      const contribution = {
        contributorId: body.contributorId,
        contributorName: body.contributorName,
        contributionHash: body.contributionHash,
        contributedAt: new Date().toISOString(),
      };

      const updatedContributions = [
        ...(ceremony.contributions as any[]),
        contribution,
      ];

      await prisma.setupCeremony.update({
        where: { id: ceremony.id },
        data: {
          contributions: updatedContributions,
        },
      });

      // Update contributor count on the verification key if it exists
      await prisma.verificationKey.updateMany({
        where: { circuitId: body.circuitId },
        data: {
          contributorCount: updatedContributions.length,
        },
      });

      res.status(201).json({
        success: true,
        data: {
          ceremonyId: ceremony.id,
          circuitId: body.circuitId,
          contributionNumber: updatedContributions.length,
          contributorId: body.contributorId,
          contributionHash: body.contributionHash,
          contributedAt: contribution.contributedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/setup/ceremonies
  router.get('/ceremonies', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = req.query.status as string | undefined;
      const where: any = {};
      if (status) where.status = status;

      const ceremonies = await prisma.setupCeremony.findMany({
        where,
        orderBy: { startedAt: 'desc' },
      });

      res.json({
        success: true,
        data: {
          ceremonies: ceremonies.map((c) => ({
            id: c.id,
            circuitId: c.circuitId,
            status: c.status,
            contributionCount: (c.contributions as any[]).length,
            finalPtauHash: c.finalPtauHash,
            finalZkeyHash: c.finalZkeyHash,
            startedAt: c.startedAt,
            completedAt: c.completedAt,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/setup/ceremonies/:id
  router.get('/ceremonies/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ceremony = await prisma.setupCeremony.findUnique({
        where: { id: req.params.id },
      });

      if (!ceremony) {
        throw new DATError(
          ZKErrorCodes.ZK_TRUSTED_SETUP_INCOMPLETE,
          `Ceremony not found: ${req.params.id}`,
          404
        );
      }

      res.json({
        success: true,
        data: {
          id: ceremony.id,
          circuitId: ceremony.circuitId,
          status: ceremony.status,
          contributions: ceremony.contributions,
          contributionCount: (ceremony.contributions as any[]).length,
          finalPtauHash: ceremony.finalPtauHash,
          finalZkeyHash: ceremony.finalZkeyHash,
          startedAt: ceremony.startedAt,
          completedAt: ceremony.completedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
