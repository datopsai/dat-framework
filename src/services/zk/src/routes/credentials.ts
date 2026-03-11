import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { CredentialService } from '../services/credentialService.js';

const router = Router();

// Validation schemas
const issueCredentialSchema = z.object({
  agentDid: z.string().min(1),
  credentialType: z.enum(['binding_proof', 'trust_threshold', 'spending_limit', 'org_membership']),
  publicInputs: z.record(z.unknown()),
  issuedBy: z.string().min(1),
  circuitId: z.string().optional(),
  circuitVersion: z.string().optional(),
  expiresInMs: z.number().positive().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const revokeCredentialSchema = z.object({
  reason: z.string().min(1),
  revokedBy: z.string().min(1),
});

const listCredentialsSchema = z.object({
  agentDid: z.string().optional(),
  credentialType: z.enum(['binding_proof', 'trust_threshold', 'spending_limit', 'org_membership']).optional(),
  status: z.enum(['active', 'revoked', 'expired']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function createCredentialRoutes(credentialService: CredentialService): Router {
  // POST /api/v1/zk/credentials/issue
  router.post('/issue', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = issueCredentialSchema.parse(req.body);
      const result = await credentialService.issueCredential(body as any);

      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/credentials/:credentialId
  router.get('/:credentialId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const credential = await credentialService.getCredential(req.params.credentialId);

      res.json({
        success: true,
        data: {
          id: credential.id,
          agentDid: credential.agentDid,
          credentialType: credential.credentialType,
          circuitId: credential.circuitId,
          circuitVersion: credential.circuitVersion,
          commitment: credential.commitment,
          publicInputs: credential.publicInputs,
          issuedBy: credential.issuedBy,
          issuedAt: credential.issuedAt,
          expiresAt: credential.expiresAt,
          status: credential.status,
          revokedAt: credential.revokedAt,
          revokedBy: credential.revokedBy,
          revokeReason: credential.revokeReason,
          nullifierHash: credential.nullifierHash,
          metadata: credential.metadata,
          proofs: credential.proofs.map((p) => ({
            id: p.id,
            circuitId: p.circuitId,
            verified: p.verified,
            createdAt: p.createdAt,
          })),
          createdAt: credential.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/v1/zk/credentials/:credentialId
  router.delete('/:credentialId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = revokeCredentialSchema.parse(req.body);
      const result = await credentialService.revokeCredential({
        credentialId: req.params.credentialId,
        reason: body.reason,
        revokedBy: body.revokedBy,
      });

      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/credentials
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = listCredentialsSchema.parse(req.query);
      const { credentials, total } = await credentialService.listCredentials(query as any);

      res.json({
        success: true,
        data: {
          credentials: credentials.map((c) => ({
            id: c.id,
            agentDid: c.agentDid,
            credentialType: c.credentialType,
            circuitId: c.circuitId,
            circuitVersion: c.circuitVersion,
            commitment: c.commitment,
            issuedBy: c.issuedBy,
            issuedAt: c.issuedAt,
            expiresAt: c.expiresAt,
            status: c.status,
            revokedAt: c.revokedAt,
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

  return router;
}

export default router;
