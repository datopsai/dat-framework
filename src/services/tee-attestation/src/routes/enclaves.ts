import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { EnclaveService, RegisterEnclaveParams } from '../services/enclaveService.js';

const router = Router();

// Validation schemas
const registerSchema = z.object({
  mrEnclave: z.string().min(1),
  mrSigner: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  version: z.string().min(1),
  buildHash: z.string().optional(),
  sourceRepoUrl: z.string().url().optional(),
  approvedBy: z.string().min(1),
  minIsvSvn: z.number().int().min(0).default(0),
  requiredTcbLevel: z.string().default('up_to_date'),
});

const revokeSchema = z.object({
  reason: z.string().min(1),
});

export function createEnclaveRoutes(enclaveService: EnclaveService): Router {
  // POST /api/v1/tee/enclaves/register
  router.post('/register', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = registerSchema.parse(req.body);
      const enclave = await enclaveService.registerEnclave(body as RegisterEnclaveParams);

      res.status(201).json({
        success: true,
        data: {
          id: enclave.id,
          mrEnclave: enclave.mrEnclave,
          mrSigner: enclave.mrSigner,
          name: enclave.name,
          version: enclave.version,
          status: enclave.status,
          approvedBy: enclave.approvedBy,
          approvedAt: enclave.approvedAt,
          minIsvSvn: enclave.minIsvSvn,
          requiredTcbLevel: enclave.requiredTcbLevel,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/v1/tee/enclaves/:mrEnclave
  router.delete('/:mrEnclave', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = revokeSchema.parse(req.body);
      const enclave = await enclaveService.revokeEnclave(req.params.mrEnclave, body.reason);

      res.json({
        success: true,
        data: {
          mrEnclave: enclave.mrEnclave,
          status: enclave.status,
          revokedAt: enclave.revokedAt,
          revokeReason: enclave.revokeReason,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/tee/enclaves
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = req.query.status as string | undefined;
      const enclaves = await enclaveService.listEnclaves(status);

      res.json({
        success: true,
        data: {
          enclaves: enclaves.map((e) => ({
            id: e.id,
            mrEnclave: e.mrEnclave,
            mrSigner: e.mrSigner,
            name: e.name,
            description: e.description,
            version: e.version,
            buildHash: e.buildHash,
            sourceRepoUrl: e.sourceRepoUrl,
            status: e.status,
            approvedBy: e.approvedBy,
            approvedAt: e.approvedAt,
            revokedAt: e.revokedAt,
            revokeReason: e.revokeReason,
            minIsvSvn: e.minIsvSvn,
            requiredTcbLevel: e.requiredTcbLevel,
          })),
          total: enclaves.length,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
