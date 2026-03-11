import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { AttestationService } from '../services/attestationService.js';

const router = Router();

// Validation schemas
const submitSchema = z.object({
  agentDid: z.string().min(1),
  platform: z.enum(['sgx', 'tdx', 'sev-snp', 'trustzone']),
  rawQuote: z.string().min(1), // Base64-encoded raw quote
  enclaveInfo: z.object({
    platformVersion: z.string().optional(),
    identityAttestationId: z.string().optional(),
    metadata: z.record(z.unknown()).optional(),
  }).optional(),
});

const listSchema = z.object({
  agentDid: z.string().optional(),
  platform: z.enum(['sgx', 'tdx', 'sev-snp', 'trustzone']).optional(),
  status: z.enum(['pending', 'valid', 'invalid', 'expired']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const refreshSchema = z.object({
  rawQuote: z.string().min(1), // Base64-encoded raw quote
});

export function createAttestationRoutes(attestationService: AttestationService): Router {
  // POST /api/v1/tee/attestations/submit
  router.post('/submit', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = submitSchema.parse(req.body);

      // Decode base64 quote to Buffer
      const rawQuote = Buffer.from(body.rawQuote, 'base64');

      const attestation = await attestationService.submitAttestation({
        agentDid: body.agentDid,
        platform: body.platform,
        rawQuote,
        enclaveInfo: body.enclaveInfo,
      });

      res.status(201).json({
        success: true,
        data: {
          attestationId: attestation.id,
          agentDid: attestation.agentDid,
          platform: attestation.platform,
          mrEnclave: attestation.mrEnclave,
          mrSigner: attestation.mrSigner,
          isvProdId: attestation.isvProdId,
          isvSvn: attestation.isvSvn,
          tcbLevel: attestation.tcbLevel,
          verificationStatus: attestation.verificationStatus,
          attestedAt: attestation.attestedAt,
          expiresAt: attestation.expiresAt,
          nextAttestationDue: attestation.nextAttestationDue,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/tee/attestations/:id
  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const attestation = await attestationService.getAttestation(req.params.id);

      res.json({
        success: true,
        data: {
          id: attestation.id,
          agentDid: attestation.agentDid,
          platform: attestation.platform,
          platformVersion: attestation.platformVersion,
          quoteHash: attestation.quoteHash,
          mrEnclave: attestation.mrEnclave,
          mrSigner: attestation.mrSigner,
          isvProdId: attestation.isvProdId,
          isvSvn: attestation.isvSvn,
          tcbLevel: attestation.tcbLevel,
          tcbDate: attestation.tcbDate,
          advisoryIds: attestation.advisoryIds,
          verificationStatus: attestation.verificationStatus,
          verifiedAt: attestation.verifiedAt,
          verifierDid: attestation.verifierDid,
          verificationDetails: attestation.verificationDetails,
          attestedAt: attestation.attestedAt,
          expiresAt: attestation.expiresAt,
          nextAttestationDue: attestation.nextAttestationDue,
          identityAttestationId: attestation.identityAttestationId,
          metadata: attestation.metadata,
          createdAt: attestation.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/tee/attestations
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = listSchema.parse(req.query);
      const { attestations, total } = await attestationService.listAttestations(query);

      res.json({
        success: true,
        data: {
          attestations: attestations.map((a) => ({
            id: a.id,
            agentDid: a.agentDid,
            platform: a.platform,
            mrEnclave: a.mrEnclave,
            mrSigner: a.mrSigner,
            isvProdId: a.isvProdId,
            isvSvn: a.isvSvn,
            tcbLevel: a.tcbLevel,
            verificationStatus: a.verificationStatus,
            attestedAt: a.attestedAt,
            expiresAt: a.expiresAt,
            nextAttestationDue: a.nextAttestationDue,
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

  // POST /api/v1/tee/attestations/:id/refresh
  router.post('/:id/refresh', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = refreshSchema.parse(req.body);
      const rawQuote = Buffer.from(body.rawQuote, 'base64');

      const attestation = await attestationService.refreshAttestation(
        req.params.id,
        rawQuote
      );

      res.json({
        success: true,
        data: {
          attestationId: attestation.id,
          agentDid: attestation.agentDid,
          platform: attestation.platform,
          mrEnclave: attestation.mrEnclave,
          tcbLevel: attestation.tcbLevel,
          verificationStatus: attestation.verificationStatus,
          attestedAt: attestation.attestedAt,
          expiresAt: attestation.expiresAt,
          nextAttestationDue: attestation.nextAttestationDue,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
