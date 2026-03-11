import { Router, Request, Response, NextFunction } from 'express';
import { Prisma } from '../lib/prisma.js';
import type { PrismaClientType } from '../lib/prisma.js';
import { z } from 'zod';

const router = Router();

const updateConfigSchema = z.object({
  enabled: z.boolean().optional(),
  config: z.record(z.unknown()).optional(),
  cooldownLow: z.number().int().positive().optional(),
  cooldownMedium: z.number().int().positive().optional(),
  cooldownHigh: z.number().int().positive().optional(),
  cooldownCritical: z.number().int().positive().optional(),
});

export function createProviderRoutes(prisma: PrismaClientType): Router {
  // GET /api/v1/escrow/providers
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const configs = await prisma.escrowProviderConfig.findMany();

      res.json({
        success: true,
        data: {
          providers: configs.map((c) => ({
            providerType: c.providerType,
            enabled: c.enabled,
            cooldownLow: c.cooldownLow,
            cooldownMedium: c.cooldownMedium,
            cooldownHigh: c.cooldownHigh,
            cooldownCritical: c.cooldownCritical,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/v1/escrow/providers/:providerType
  router.put('/:providerType', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = updateConfigSchema.parse(req.body);

      const config = await prisma.escrowProviderConfig.upsert({
        where: { providerType: req.params.providerType },
        update: {
          ...body,
          config: body.config as Prisma.InputJsonValue | undefined,
        },
        create: {
          providerType: req.params.providerType,
          enabled: body.enabled ?? true,
          config: (body.config || {}) as Prisma.InputJsonValue,
          cooldownLow: body.cooldownLow || 86400,
          cooldownMedium: body.cooldownMedium || 259200,
          cooldownHigh: body.cooldownHigh || 604800,
          cooldownCritical: body.cooldownCritical || 2592000,
        },
      });

      res.json({
        success: true,
        data: {
          providerType: config.providerType,
          enabled: config.enabled,
          cooldownLow: config.cooldownLow,
          cooldownMedium: config.cooldownMedium,
          cooldownHigh: config.cooldownHigh,
          cooldownCritical: config.cooldownCritical,
          updatedAt: config.updatedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
