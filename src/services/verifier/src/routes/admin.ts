import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../lib/prisma.js';

const router = Router();

// Validation schemas
const updateConfigSchema = z.object({
  key: z.string().min(1),
  value: z.unknown(),
  description: z.string().optional(),
  updatedBy: z.string().optional(),
});

export function createAdminRoutes(prisma: PrismaClient): Router {
  // GET /api/v1/admin/config
  router.get('/config', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const configs = await prisma.dVNConfig.findMany({
        orderBy: { key: 'asc' },
      });

      res.json({
        success: true,
        data: {
          configs: configs.map((c) => ({
            id: c.id,
            key: c.key,
            value: c.value,
            description: c.description,
            updatedBy: c.updatedBy,
            updatedAt: c.updatedAt,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/v1/admin/config
  router.put('/config', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = updateConfigSchema.parse(req.body);

      const config = await prisma.dVNConfig.upsert({
        where: { key: body.key },
        update: {
          value: body.value as any,
          description: body.description,
          updatedBy: body.updatedBy,
        },
        create: {
          key: body.key,
          value: body.value as any,
          description: body.description,
          updatedBy: body.updatedBy,
        },
      });

      res.json({
        success: true,
        data: {
          id: config.id,
          key: config.key,
          value: config.value,
          description: config.description,
          updatedBy: config.updatedBy,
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
