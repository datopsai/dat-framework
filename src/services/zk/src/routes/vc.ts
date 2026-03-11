// ============================================================================
// VC Routes — W3C Verifiable Credential CRUD
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { VCService } from '../services/vcService.js';
import { VC_TYPES } from '../services/vcTypes.js';

const vcTypeEnum = z.enum([
  VC_TYPES.TRUST,
  VC_TYPES.ORG_MEMBERSHIP,
  VC_TYPES.AGENT_VERIFICATION,
  VC_TYPES.BADGE,
  VC_TYPES.HUMAN_APPROVAL,
]);

// Validation schemas
const issueVCSchema = z.object({
  subjectDid: z.string().min(1, 'subjectDid required'),
  type: vcTypeEnum,
  claims: z.record(z.unknown()),
  expiresInMs: z.number().positive().optional(),
  zkCredentialId: z.string().optional(),
});

const verifyVCSchema = z.object({
  credential: z.object({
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
  }),
});

const listVCSchema = z.object({
  subjectDid: z.string().optional(),
  type: z.string().optional(),
  status: z.enum(['active', 'revoked', 'expired']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const revokeVCSchema = z.object({
  revokedBy: z.string().min(1, 'revokedBy required'),
});

export function createVCRoutes(vcService: VCService): Router {
  const router = Router();

  // POST /api/v1/zk/vc/issue — Issue a Verifiable Credential
  router.post('/issue', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = issueVCSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const vc = await vcService.issueCredential(parsed.data as any);

      res.status(201).json({ success: true, data: vc });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/zk/vc/verify — Verify a Verifiable Credential (stateless)
  router.post('/verify', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = verifyVCSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const result = await vcService.verifyCredential((parsed.data as any).credential);

      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/vc — List VCs with filters
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = listVCSchema.safeParse(req.query);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const { credentials, total } = await vcService.listCredentials(parsed.data);

      res.json({
        success: true,
        data: {
          credentials: credentials.map((c) => ({
            id: c.id,
            type: c.type,
            issuerDid: c.issuerDid,
            subjectDid: c.subjectDid,
            issuanceDate: c.issuanceDate,
            expirationDate: c.expirationDate,
            status: c.status,
            createdAt: c.createdAt,
          })),
          pagination: {
            total,
            limit: parsed.data.limit,
            offset: parsed.data.offset,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // POST /api/v1/zk/vc/approval-proof — Issue a HumanApprovalCredential
  // Auth: X-Admin-Secret header
  // ==========================================================================

  const approvalProofSchema = z.object({
    taskId: z.string().min(1),
    approvalId: z.string().min(1),
    agentDid: z.string().min(1),
    organizationDid: z.string().min(1),
    voterRole: z.string().min(1),
    actionTool: z.string().min(1),
    actionServer: z.string().min(1),
    riskLevel: z.string().min(1),
    decision: z.enum(['approved', 'rejected']),
    requiredApprovals: z.number().int().min(1),
    actualApprovals: z.number().int().min(0),
    timestamp: z.string().min(1),
  });

  router.post('/approval-proof', async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Admin-secret auth check
      const adminSecret = process.env.REPUTATION_ADMIN_SECRET || '';
      const headerSecret = req.headers['x-admin-secret'] as string;
      if (!adminSecret || headerSecret !== adminSecret) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      const parsed = approvalProofSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const data = parsed.data;
      const APPROVAL_PROOF_SECRET = process.env.APPROVAL_PROOF_SECRET || process.env.REPUTATION_ADMIN_SECRET || '';

      // Compute HMAC-SHA256 binding hash (privacy-preserving — no voter identity)
      const approvalHash = crypto
        .createHmac('sha256', APPROVAL_PROOF_SECRET)
        .update(data.taskId + data.approvalId + data.decision + data.voterRole + data.timestamp)
        .digest('hex');

      // Build credential subject — no voter name/userId/email, only the hash + contextual metadata
      const credentialSubject = {
        id: data.agentDid,
        approvalHash,
        organizationDid: data.organizationDid,
        voterRole: data.voterRole,
        actionTool: data.actionTool,
        actionServer: data.actionServer,
        riskLevel: data.riskLevel,
        decision: data.decision,
        requiredApprovals: data.requiredApprovals,
        actualApprovals: data.actualApprovals,
        approvedAt: data.timestamp,
      };

      const issuerDid = process.env.DAT_ORG_DID || 'did:dat:platform';

      const vc = await vcService.issueCredential({
        subjectDid: data.agentDid,
        type: VC_TYPES.HUMAN_APPROVAL as any,
        claims: credentialSubject,
      });

      res.status(201).json({
        success: true,
        data: {
          credentialId: vc.id,
          proofHash: approvalHash,
          verificationUrl: '/api/v1/zk/vc/verify-approval',
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // ==========================================================================
  // POST /api/v1/zk/vc/verify-approval — Verify an approval proof
  // Public (no auth required)
  // ==========================================================================

  const verifyApprovalSchema = z.object({
    credentialId: z.string().optional(),
    proofHash: z.string().optional(),
  }).refine(data => data.credentialId || data.proofHash, {
    message: 'Must provide either credentialId or proofHash',
  });

  router.post('/verify-approval', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = verifyApprovalSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const { credentialId, proofHash } = parsed.data;
      let vc: any = null;

      if (credentialId) {
        // Direct lookup by ID
        try {
          vc = await vcService.getCredential(credentialId);
        } catch {
          res.status(404).json({ success: false, error: 'Credential not found' });
          return;
        }
      } else if (proofHash) {
        // Search by approval hash in credentialSubject
        const { credentials } = await vcService.listCredentials({
          type: VC_TYPES.HUMAN_APPROVAL,
          limit: 100,
          offset: 0,
        });
        vc = credentials.find((c: any) => {
          const subject = typeof c.credentialSubject === 'string'
            ? JSON.parse(c.credentialSubject)
            : c.credentialSubject;
          return subject?.approvalHash === proofHash;
        });
        if (!vc) {
          res.status(404).json({ success: false, error: 'No credential found with this proof hash' });
          return;
        }
      }

      // Verify the credential signature/expiry
      let valid = true;
      try {
        if (vc.proof) {
          const verifyResult = await vcService.verifyCredential({
            '@context': vc.proof?.['@context'] || ['https://www.w3.org/2018/credentials/v1'],
            id: vc.id,
            type: ['VerifiableCredential', vc.type],
            issuer: vc.issuerDid,
            issuanceDate: vc.issuanceDate?.toISOString?.() || vc.issuanceDate,
            expirationDate: vc.expirationDate?.toISOString?.() || vc.expirationDate,
            credentialSubject: typeof vc.credentialSubject === 'string' ? JSON.parse(vc.credentialSubject) : vc.credentialSubject,
            proof: typeof vc.proof === 'string' ? JSON.parse(vc.proof) : vc.proof,
          });
          valid = verifyResult.valid;
        }
      } catch {
        valid = false;
      }

      // Check expiry
      if (vc.expirationDate && new Date(vc.expirationDate) < new Date()) {
        valid = false;
      }
      if (vc.status === 'revoked') {
        valid = false;
      }

      const subject = typeof vc.credentialSubject === 'string'
        ? JSON.parse(vc.credentialSubject)
        : vc.credentialSubject;

      res.json({
        success: true,
        data: {
          valid,
          decision: subject?.decision,
          voterRole: subject?.voterRole,
          actionTool: subject?.actionTool,
          actionServer: subject?.actionServer,
          riskLevel: subject?.riskLevel,
          issuedAt: vc.issuanceDate || vc.createdAt,
          expiresAt: vc.expirationDate,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/zk/vc/:vcId — Get a single VC
  router.get('/:vcId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const vc = await vcService.getCredential(req.params.vcId);

      res.json({
        success: true,
        data: {
          id: vc.id,
          type: vc.type,
          issuerDid: vc.issuerDid,
          subjectDid: vc.subjectDid,
          issuanceDate: vc.issuanceDate,
          expirationDate: vc.expirationDate,
          credentialSubject: vc.credentialSubject,
          proof: vc.proof,
          status: vc.status,
          zkCredentialId: vc.zkCredentialId,
          revokedAt: vc.revokedAt,
          revokedBy: vc.revokedBy,
          metadata: vc.metadata,
          createdAt: vc.createdAt,
          updatedAt: vc.updatedAt,
          presentations: vc.presentations.map((p) => ({
            id: p.id,
            holderDid: p.holderDid,
            createdAt: p.createdAt,
            expiresAt: p.expiresAt,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/v1/zk/vc/:vcId — Revoke a VC
  router.delete('/:vcId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = revokeVCSchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues;
        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: issues?.map((i: any) => `${i.path.join('.')}: ${i.message}`) || [],
        });
        return;
      }

      const result = await vcService.revokeCredential(req.params.vcId, parsed.data.revokedBy);

      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
