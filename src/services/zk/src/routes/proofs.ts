import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { ProofService } from '../services/proofService.js';

const router = Router();

// Validation schemas
const generateProofSchema = z.object({
  circuitId: z.string().min(1),
  privateInputs: z.record(z.unknown()),
  publicInputs: z.record(z.unknown()),
  agentDid: z.string().min(1),
  credentialId: z.string().optional(),
  purpose: z.string().optional(),
});

const verifyProofSchema = z.object({
  circuitId: z.string().min(1),
  proof: z.object({
    pi_a: z.array(z.string()),
    pi_b: z.array(z.array(z.string())),
    pi_c: z.array(z.string()),
    protocol: z.string().optional(),
    curve: z.string().optional(),
  }),
  publicSignals: z.array(z.string()),
  proofId: z.string().optional(),
  verifiedBy: z.string().optional(),
});

export function createProofRoutes(proofService: ProofService): Router {
  // POST /api/v1/zk/proofs/generate
  router.post('/generate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = generateProofSchema.parse(req.body);
      const result = await proofService.generateProof(body as any);

      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/zk/proofs/verify
  router.post('/verify', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = verifyProofSchema.parse(req.body);
      const result = await proofService.verifyProof(body as any);

      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/proofs/:proofId
  router.get('/:proofId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const proof = await proofService.getProof(req.params.proofId);

      res.json({
        success: true,
        data: {
          id: proof.id,
          circuitId: proof.circuitId,
          credentialId: proof.credentialId,
          proofData: proof.proofData,
          publicSignals: proof.publicSignals,
          verified: proof.verified,
          verifiedAt: proof.verifiedAt,
          verifiedBy: proof.verifiedBy,
          purpose: proof.purpose,
          requesterDid: proof.requesterDid,
          agentDid: proof.agentDid,
          nonce: proof.nonce,
          expiresAt: proof.expiresAt,
          createdAt: proof.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
