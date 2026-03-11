// ============================================================================
// DID Resolution Routes — W3C DID Core Compliant
// Implements Read (Resolve), Update, Deactivate operations
// See docs/did-method-dat-spec.md for the full did:dat method specification
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { parseDID, isValidDID } from '@dat/crypto';
import { DATError, ErrorCodes } from '@dat/identity-common';
import { prisma } from '../lib/prisma.js';
import { authenticateAPIKey } from '../lib/auth.js';
import { updateDIDDocument, deactivateAgent } from '../services/agentService.js';
const router = Router();

// ============================================================================
// Read (Resolve) Operations
// ============================================================================

/**
 * GET /api/v1/did/:did/verify
 * Verify a DID exists and is valid
 * (Must be declared BEFORE /:did to avoid being captured by the parameterized route)
 */
router.get(
  '/:did/verify',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;

      if (!isValidDID(did)) {
        res.json({
          success: true,
          data: {
            valid: false,
            reason: 'Invalid DID format',
          },
        });
        return;
      }

      const parsed = parseDID(did);

      if (!parsed) {
        res.json({
          success: true,
          data: {
            valid: false,
            reason: 'Unable to parse DID',
          },
        });
        return;
      }

      let exists = false;
      let status = 'unknown';

      switch (parsed.type) {
        case 'agent': {
          const agent = await prisma.agent.findUnique({
            where: { did },
            select: { verificationStatus: true, enabled: true, didDocument: true },
          });
          exists = !!agent;
          status = agent?.verificationStatus || 'not_found';
          if (agent && !agent.enabled) {
            status = 'disabled';
          }
          // Check for DID deactivation
          const agentDoc = agent?.didDocument as Record<string, any> | null;
          if (agentDoc?.datMetadata?.deactivated) {
            status = 'deactivated';
          }
          break;
        }

        case 'org': {
          const org = await prisma.organization.findUnique({
            where: { did },
            select: { verificationStatus: true },
          });
          exists = !!org;
          status = org?.verificationStatus || 'not_found';
          break;
        }

        default:
          break;
      }

      res.json({
        success: true,
        data: {
          valid: exists,
          did,
          type: parsed.type,
          network: parsed.network,
          status,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/did/batch-resolve
 * Resolve multiple DIDs at once
 * (Must be declared BEFORE /:did to avoid being captured by the parameterized route)
 */
router.post(
  '/batch-resolve',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { dids } = req.body;

      if (!Array.isArray(dids) || dids.length === 0) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'dids must be a non-empty array',
          400
        );
      }

      if (dids.length > 100) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'Maximum 100 DIDs per batch',
          400
        );
      }

      const results: Record<string, any> = {};

      // Group DIDs by type for efficient queries
      const agentDids: string[] = [];
      const orgDids: string[] = [];

      for (const did of dids) {
        const parsed = parseDID(did);
        if (parsed?.type === 'agent') {
          agentDids.push(did);
        } else if (parsed?.type === 'org') {
          orgDids.push(did);
        } else {
          results[did] = { error: 'Invalid or unsupported DID' };
        }
      }

      // Batch query agents
      if (agentDids.length > 0) {
        const agents = await prisma.agent.findMany({
          where: { did: { in: agentDids } },
          select: { did: true, didDocument: true },
        });

        for (const agent of agents) {
          results[agent.did] = { didDocument: agent.didDocument };
        }

        // Mark missing agents
        for (const did of agentDids) {
          if (!results[did]) {
            results[did] = { error: 'Not found' };
          }
        }
      }

      // Batch query organizations
      if (orgDids.length > 0) {
        const orgs = await prisma.organization.findMany({
          where: { did: { in: orgDids } },
          select: { did: true, didDocument: true },
        });

        for (const org of orgs) {
          results[org.did] = { didDocument: org.didDocument };
        }

        // Mark missing orgs
        for (const did of orgDids) {
          if (!results[did]) {
            results[did] = { error: 'Not found' };
          }
        }
      }

      res.json({
        success: true,
        data: {
          resolved: Object.keys(results).filter((k) => !results[k].error).length,
          failed: Object.keys(results).filter((k) => results[k].error).length,
          results,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * Shared DID resolution handler (W3C DID Core Section 7.1)
 * Returns W3C DID Resolution Result format for both success and error cases
 * See: https://www.w3.org/TR/did-core/#did-resolution
 */
async function resolveDID(req: Request, res: Response, next: NextFunction) {
  try {
    const { did } = req.params;
    const now = new Date().toISOString();

    // W3C DID Resolution Result helper — used for both success and error
    const resolutionError = (error: string, statusCode: number, message?: string) => {
      res.status(statusCode).json({
        '@context': 'https://w3id.org/did-resolution/v1',
        didDocument: null,
        didResolutionMetadata: {
          error,
          contentType: 'application/did+ld+json',
          retrieved: now,
          ...(message ? { message } : {}),
        },
        didDocumentMetadata: {},
      });
    };

    if (!isValidDID(did)) {
      resolutionError('invalidDid', 400, 'Invalid DID format');
      return;
    }

    const parsed = parseDID(did);

    if (!parsed) {
      resolutionError('invalidDid', 400, 'Unable to parse DID');
      return;
    }

    let didDocument: any;

    // Resolve based on DID type
    switch (parsed.type) {
      case 'agent': {
        const agent = await prisma.agent.findUnique({
          where: { did },
          select: { didDocument: true, verificationStatus: true },
        });

        if (!agent) {
          resolutionError('notFound', 404);
          return;
        }

        didDocument = agent.didDocument;
        break;
      }

      case 'org': {
        const org = await prisma.organization.findUnique({
          where: { did },
          select: { didDocument: true, verificationStatus: true },
        });

        if (!org) {
          resolutionError('notFound', 404);
          return;
        }

        didDocument = org.didDocument;
        break;
      }

      case 'human': {
        resolutionError('methodNotSupported', 501, 'Human DID resolution not yet implemented');
        return;
      }

      case 'verifier': {
        resolutionError('methodNotSupported', 501, 'Verifier DID resolution not yet implemented');
        return;
      }

      default:
        resolutionError('invalidDid', 400, 'Unknown DID type');
        return;
    }

    // Extract metadata from DID Document for W3C-compliant response
    const metadata = didDocument?.datMetadata || {};
    const isDeactivated = metadata.deactivated === true;

    // Return in W3C DID Resolution Result format
    res.json({
      '@context': 'https://w3id.org/did-resolution/v1',
      didDocument,
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
        retrieved: now,
      },
      didDocumentMetadata: {
        created: metadata.created || null,
        updated: metadata.updated || null,
        deactivated: isDeactivated,
        ...(isDeactivated && metadata.deactivatedAt ? { versionTime: metadata.deactivatedAt } : {}),
        method: {
          published: true,
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/did/:did/resolve
 * Alias for /:did — explicit resolve endpoint for W3C compliance
 * Some DID resolvers expect /resolve suffix
 */
router.get('/:did/resolve', resolveDID);

/**
 * GET /api/v1/did/:did
 * Resolve a DID to its DID Document
 */
router.get('/:did', resolveDID);

// ============================================================================
// Update Operation (W3C DID Core Section 5.3)
// ============================================================================

/**
 * PUT /api/v1/did/:did
 * Update a DID Document's service endpoints or controller
 * Requires authentication — caller must be the DID controller
 */
router.put(
  '/:did',
  authenticateAPIKey as any,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;

      if (!isValidDID(did)) {
        throw new DATError(ErrorCodes.INVALID_DID, 'Invalid DID format', 400);
      }

      const parsed = parseDID(did);

      if (!parsed || parsed.type !== 'agent') {
        throw new DATError(
          ErrorCodes.INVALID_DID,
          'DID Document updates are currently supported for agent DIDs only',
          400
        );
      }

      const { service, controller } = req.body;

      // Validate that at least one updatable field is provided
      if (service === undefined && controller === undefined) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'At least one updatable field is required: service, controller',
          400
        );
      }

      // Validate service array if provided
      if (service !== undefined) {
        if (!Array.isArray(service)) {
          throw new DATError(
            ErrorCodes.VALIDATION_ERROR,
            'service must be an array of service endpoint objects',
            400
          );
        }
        for (const svc of service) {
          if (!svc.id || !svc.type || !svc.serviceEndpoint) {
            throw new DATError(
              ErrorCodes.VALIDATION_ERROR,
              'Each service endpoint must have id, type, and serviceEndpoint',
              400
            );
          }
        }
      }

      // Validate controller if provided
      if (controller !== undefined && typeof controller !== 'string') {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'controller must be a valid DID string',
          400
        );
      }

      const updated = await updateDIDDocument(did, { service, controller });

      res.json({
        success: true,
        data: {
          did,
          didDocument: updated.didDocument,
          message: 'DID Document updated successfully',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// Deactivate Operation (W3C DID Core Section 5.4)
// ============================================================================

/**
 * DELETE /api/v1/did/:did
 * Permanently deactivate a DID
 * Per W3C DID Core, deactivation is irreversible
 * Requires authentication — caller must be the DID controller
 */
router.delete(
  '/:did',
  authenticateAPIKey as any,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { did } = req.params;

      if (!isValidDID(did)) {
        throw new DATError(ErrorCodes.INVALID_DID, 'Invalid DID format', 400);
      }

      const parsed = parseDID(did);

      if (!parsed || parsed.type !== 'agent') {
        throw new DATError(
          ErrorCodes.INVALID_DID,
          'DID deactivation is currently supported for agent DIDs only',
          400
        );
      }

      await deactivateAgent(did);

      res.json({
        success: true,
        data: {
          did,
          deactivated: true,
          message: 'DID permanently deactivated. This action cannot be undone.',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

export { router as didRoutes };
