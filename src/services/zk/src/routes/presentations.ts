// ============================================================================
// Presentation Routes — Verifiable Presentation creation + verification
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { PresentationService } from '../services/presentationService.js';

// Validation schemas
const createPresentationSchema = z.object({
  credentialId: z.string().uuid('credentialId must be a valid UUID'),
  holderDid: z.string().min(1, 'holderDid required'),
  challenge: z.string().optional(),
  domain: z.string().optional(),
});

const verifyPresentationSchema = z.object({
  presentation: z.object({
    '@context': z.array(z.string()),
    type: z.array(z.string()),
    holder: z.string(),
    verifiableCredential: z.array(z.object({
      '@context': z.array(z.string()),
      id: z.string(),
      type: z.array(z.string()),
      issuer: z.string(),
      issuanceDate: z.string(),
      expirationDate: z.string().optional(),
      credentialSubject: z.record(z.unknown()).and(z.object({ id: z.string() })),
      proof: z.object({
        type: z.string(),
        created: z.string(),
        verificationMethod: z.string(),
        proofPurpose: z.string(),
        proofValue: z.string().optional(),
        circuitId: z.string().optional(),
        proofData: z.any().optional(),
        publicSignals: z.array(z.string()).optional(),
        nonce: z.string().optional(),
        challenge: z.string().optional(),
      }),
    })),
    proof: z.object({
      type: z.string(),
      created: z.string(),
      verificationMethod: z.string(),
      proofPurpose: z.string(),
      proofValue: z.string().optional(),
      circuitId: z.string().optional(),
      proofData: z.any().optional(),
      publicSignals: z.array(z.string()).optional(),
      nonce: z.string().optional(),
      challenge: z.string().optional(),
    }),
  }),
});

export function createPresentationRoutes(presentationService: PresentationService): Router {
  const router = Router();

  // POST /api/v1/zk/vc/present — Create a VP from a held VC
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createPresentationSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const vp = await presentationService.createPresentation(parsed.data as any);

      res.status(201).json({ success: true, data: vp });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/zk/vc/presentations/verify — Verify a VP (stateless)
  router.post('/verify', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = verifyPresentationSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const result = await presentationService.verifyPresentation((parsed.data as any).presentation);

      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
