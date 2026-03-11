// ============================================================================
// Consent Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { prisma, Prisma } from '../lib/prisma.js';
import { z } from 'zod';

const router = Router();

const RecordConsentSchema = z.object({
  bindingId: z.string().uuid(),
  humanDid: z.string().startsWith('did:dat:'),
  agentDid: z.string().startsWith('did:dat:'),
  action: z.string(),
  scope: z.string(),
  granted: z.boolean(),
  method: z.enum(['click', 'biometric', 'voice', 'signature', 'implicit']),
  ipAddress: z.string().optional(),
  userAgent: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
  expiresAt: z.string().datetime().optional(),
});

// POST /api/v1/consent - Record consent
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = RecordConsentSchema.parse(req.body);

    const consent = await prisma.consentRecord.create({
      data: {
        bindingId: input.bindingId,
        humanDid: input.humanDid,
        agentDid: input.agentDid,
        action: input.action,
        scope: input.scope,
        granted: input.granted,
        method: input.method,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        metadata: (input.metadata || undefined) as Prisma.InputJsonValue | undefined,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      },
    });

    res.status(201).json({ success: true, data: consent });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/consent/binding/:bindingId - Get consents for binding
router.get('/binding/:bindingId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const consents = await prisma.consentRecord.findMany({
      where: { bindingId: req.params.bindingId },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: consents });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/consent/human/:humanDid - Get consents by human
router.get('/human/:humanDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const consents = await prisma.consentRecord.findMany({
      where: { humanDid: req.params.humanDid },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: consents });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/consent/:id/revoke - Revoke consent
router.post('/:id/revoke', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const consent = await prisma.consentRecord.update({
      where: { id: req.params.id },
      data: { revokedAt: new Date() },
    });
    res.json({ success: true, data: consent });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/consent/check - Check if consent exists
router.post('/check', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { bindingId, action, scope } = req.body;

    const consent = await prisma.consentRecord.findFirst({
      where: {
        bindingId,
        action,
        scope,
        granted: true,
        revokedAt: null,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: {
        hasConsent: !!consent,
        consent,
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as consentRoutes };
