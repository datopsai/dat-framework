import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { VerifierService } from '../services/verifierService.js';

const router = Router();

// Validation schemas
const registerSchema = z.object({
  did: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  operatorOrgDid: z.string().min(1),
  publicKey: z.string().min(1),
  endpoint: z.string().url(),
  bondId: z.string().optional(),
  stakedAmount: z.number().min(0).optional(),
  stakeCurrency: z.string().default('DAT_CREDIT'),
  specializations: z.array(z.string()).optional(),
  maxConcurrentRounds: z.number().int().min(1).max(50).optional(),
});

const listSchema = z.object({
  status: z.enum(['pending', 'active', 'suspended', 'deregistered']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function createVerifierRoutes(verifierService: VerifierService): Router {
  // POST /api/v1/verifiers/register
  router.post('/register', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = registerSchema.parse(req.body) as z.infer<typeof registerSchema> & { did: string; name: string; operatorOrgDid: string; publicKey: string; endpoint: string };
      const verifier = await verifierService.registerVerifier(body);

      res.status(201).json({
        success: true,
        data: {
          id: verifier.id,
          did: verifier.did,
          name: verifier.name,
          description: verifier.description,
          operatorOrgDid: verifier.operatorOrgDid,
          publicKey: verifier.publicKey,
          endpoint: verifier.endpoint,
          bondId: verifier.bondId,
          stakedAmount: Number(verifier.stakedAmount),
          stakeCurrency: verifier.stakeCurrency,
          status: verifier.status,
          weight: Number(verifier.weight),
          specializations: verifier.specializations,
          maxConcurrentRounds: verifier.maxConcurrentRounds,
          createdAt: verifier.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/verifiers/:did
  router.get('/:did', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const verifier = await verifierService.getVerifier(req.params.did);

      res.json({
        success: true,
        data: {
          id: verifier.id,
          did: verifier.did,
          name: verifier.name,
          description: verifier.description,
          operatorOrgDid: verifier.operatorOrgDid,
          publicKey: verifier.publicKey,
          endpoint: verifier.endpoint,
          bondId: verifier.bondId,
          stakedAmount: Number(verifier.stakedAmount),
          stakeCurrency: verifier.stakeCurrency,
          status: verifier.status,
          activatedAt: verifier.activatedAt,
          suspendedAt: verifier.suspendedAt,
          suspendReason: verifier.suspendReason,
          trustScore: Number(verifier.trustScore),
          totalVotes: verifier.totalVotes,
          consensusVotes: verifier.consensusVotes,
          dissensusVotes: verifier.dissensusVotes,
          slashCount: verifier.slashCount,
          weight: Number(verifier.weight),
          specializations: verifier.specializations,
          maxConcurrentRounds: verifier.maxConcurrentRounds,
          createdAt: verifier.createdAt,
          updatedAt: verifier.updatedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/verifiers
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = listSchema.parse(req.query);
      const { verifiers, total } = await verifierService.listVerifiers(query);

      res.json({
        success: true,
        data: {
          verifiers: verifiers.map((v) => ({
            id: v.id,
            did: v.did,
            name: v.name,
            operatorOrgDid: v.operatorOrgDid,
            status: v.status,
            trustScore: Number(v.trustScore),
            weight: Number(v.weight),
            totalVotes: v.totalVotes,
            consensusVotes: v.consensusVotes,
            dissensusVotes: v.dissensusVotes,
            stakedAmount: Number(v.stakedAmount),
            specializations: v.specializations,
            createdAt: v.createdAt,
          })),
          pagination: {
            total,
            limit: query.limit,
            offset: query.offset,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/verifiers/:did/activate
  router.post('/:did/activate', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const verifier = await verifierService.activateVerifier(req.params.did);

      res.json({
        success: true,
        data: {
          did: verifier.did,
          status: verifier.status,
          activatedAt: verifier.activatedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/verifiers/:did/deregister
  router.post('/:did/deregister', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const verifier = await verifierService.deregisterVerifier(req.params.did);

      res.json({
        success: true,
        data: {
          did: verifier.did,
          status: verifier.status,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
