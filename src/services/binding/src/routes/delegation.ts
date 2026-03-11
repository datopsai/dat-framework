// ============================================================================
// Delegation Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { prisma, Prisma } from '../lib/prisma.js';
import { z } from 'zod';

const router = Router();

const CreateTemplateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  scopes: z.array(z.string()),
  limits: z.object({
    maxAmount: z.number().positive(),
    currency: z.string().length(3),
    period: z.enum(['per_transaction', 'hourly', 'daily', 'weekly', 'monthly']),
  }).optional(),
  duration: z.number().positive(), // seconds
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']).default('low'),
});

// GET /api/v1/delegation/templates - List templates
router.get('/templates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const templates = await prisma.delegationTemplate.findMany({
      where: { enabled: true },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: templates });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/delegation/templates - Create template
router.post('/templates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = CreateTemplateSchema.parse(req.body);
    const template = await prisma.delegationTemplate.create({
      data: {
        name: input.name,
        description: input.description,
        scopes: input.scopes,
        limits: (input.limits || undefined) as Prisma.InputJsonValue | undefined,
        duration: input.duration,
        riskLevel: input.riskLevel,
      },
    });
    res.status(201).json({ success: true, data: template });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/delegation/templates/:id - Get template
router.get('/templates/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const template = await prisma.delegationTemplate.findUnique({
      where: { id: req.params.id },
    });
    if (!template) {
      res.status(404).json({ success: false, error: 'Template not found' });
      return;
    }
    res.json({ success: true, data: template });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/delegation/templates/:id - Update template
router.put('/templates/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updateData = CreateTemplateSchema.partial().parse(req.body);
    const template = await prisma.delegationTemplate.update({
      where: { id: req.params.id },
      data: {
        ...updateData,
        limits: updateData.limits ? (updateData.limits as Prisma.InputJsonValue) : undefined,
      },
    });
    res.json({ success: true, data: template });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/delegation/templates/:id - Disable template
router.delete('/templates/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await prisma.delegationTemplate.update({
      where: { id: req.params.id },
      data: { enabled: false },
    });
    res.json({ success: true, data: { disabled: true } });
  } catch (error) {
    next(error);
  }
});

export { router as delegationRoutes };
