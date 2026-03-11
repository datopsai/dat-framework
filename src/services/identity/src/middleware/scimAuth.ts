// ============================================================================
// SCIM 2.0 Bearer Token Authentication Middleware
// ============================================================================
//
// Validates Authorization: Bearer <token> header for SCIM endpoints.
// Resolves org context from token hash lookup in ScimConfig.
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';

// Extend Express Request to carry SCIM org context
export interface ScimOrgContext {
  organizationId: string;
  idpType: string;
  defaultRole: string;
  autoActivate: boolean;
}

declare global {
  namespace Express {
    interface Request {
      scimOrg?: ScimOrgContext;
    }
  }
}

function scimError(res: Response, status: number, scimType?: string, detail?: string): void {
  res.status(status).set('Content-Type', 'application/scim+json').json({
    schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
    status,
    ...(scimType && { scimType }),
    ...(detail && { detail }),
  });
}

export async function verifyScimToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      scimError(res, 401, undefined, 'Missing or invalid Authorization header. Expected: Bearer <token>');
      return;
    }

    const token = authHeader.slice(7).trim();
    if (!token || token.length < 10) {
      scimError(res, 401, undefined, 'Invalid bearer token');
      return;
    }

    // SHA-256 hash the token for lookup
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const scimConfig = await prisma.scimConfig.findFirst({
      where: { bearerTokenHash: tokenHash },
    });

    if (!scimConfig) {
      scimError(res, 401, undefined, 'Invalid bearer token');
      return;
    }

    if (!scimConfig.enabled) {
      scimError(res, 403, 'forbidden', 'SCIM provisioning is disabled for this organization');
      return;
    }

    // Attach org context to request
    req.scimOrg = {
      organizationId: scimConfig.organizationId,
      idpType: scimConfig.idpType,
      defaultRole: scimConfig.defaultRole,
      autoActivate: scimConfig.autoActivate,
    };

    next();
  } catch (error) {
    logger.error('SCIM auth error:', error);
    scimError(res, 500, 'serverUnavailable', 'Internal server error');
  }
}
