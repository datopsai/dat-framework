// ============================================================================
// SCIM 2.0 Admin Configuration Routes
// ============================================================================
//
// Dashboard admin endpoints (session-based auth, same pattern as saml.ts):
//   GET    /config              — Get SCIM config for org
//   PUT    /config              — Create/update SCIM config (generates token)
//   DELETE /config              — Remove SCIM config
//   POST   /config/rotate-token — Generate new token, invalidate old
//   GET    /config/status       — Sync status (last sync, user counts)
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';
import { hashAPIKey } from '@dat/crypto';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';
import { getSessionKey } from './auth.js';
import { logger } from '../index.js';

const router = Router();

// ============================================================================
// Session Auth Helper (same pattern as saml.ts / team.ts)
// ============================================================================

interface SessionUser {
  userId: string;
  role: string;
  organizationId: string;
  organizationDid: string;
}

async function resolveSessionUser(req: Request): Promise<SessionUser> {
  const apiKey = req.cookies?.dat_api_key;
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('dat_')) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
  }
  const keyHash = hashAPIKey(apiKey);
  const sessionData = await getSessionKey(keyHash);
  if (!sessionData || sessionData.expiresAt < new Date()) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }
  const org = await prisma.organization.findUnique({
    where: { did: sessionData.organizationDid },
    select: { id: true, did: true },
  });
  if (!org) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Organization not found', 401);
  }
  return {
    userId: sessionData.userId,
    role: sessionData.role || 'member',
    organizationId: org.id,
    organizationDid: org.did,
  };
}

function requireAdmin(user: SessionUser): void {
  if (user.role !== 'admin') {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Admin access required', 403);
  }
}

// ============================================================================
// GET /config — Get SCIM config for org
// ============================================================================

router.get('/config', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const config = await prisma.scimConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!config) {
      return res.json({
        success: true,
        data: null,
      });
    }

    res.json({
      success: true,
      data: {
        id: config.id,
        enabled: config.enabled,
        idpType: config.idpType,
        defaultRole: config.defaultRole,
        autoActivate: config.autoActivate,
        lastSyncAt: config.lastSyncAt,
        totalProvisioned: config.totalProvisioned,
        createdAt: config.createdAt,
        updatedAt: config.updatedAt,
        // Never return bearerTokenHash
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// PUT /config — Create/update SCIM config
// ============================================================================

router.put('/config', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const { idpType, defaultRole, autoActivate, enabled } = req.body;

    // Validate inputs
    const validIdpTypes = ['okta', 'azure', 'generic'];
    const validRoles = ['admin', 'member', 'viewer'];

    if (idpType && !validIdpTypes.includes(idpType)) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, `Invalid idpType. Must be one of: ${validIdpTypes.join(', ')}`, 400);
    }
    if (defaultRole && !validRoles.includes(defaultRole)) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, `Invalid defaultRole. Must be one of: ${validRoles.join(', ')}`, 400);
    }

    // Check if config already exists
    const existing = await prisma.scimConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    let bearerToken: string | null = null;

    if (existing) {
      // Update existing config (no new token unless explicitly requested via rotate)
      await prisma.scimConfig.update({
        where: { organizationId: user.organizationId },
        data: {
          ...(idpType !== undefined && { idpType }),
          ...(defaultRole !== undefined && { defaultRole }),
          ...(autoActivate !== undefined && { autoActivate }),
          ...(enabled !== undefined && { enabled }),
        },
      });
    } else {
      // Create new config with a new bearer token
      bearerToken = `scim_${crypto.randomBytes(32).toString('hex')}`;
      const tokenHash = crypto.createHash('sha256').update(bearerToken).digest('hex');

      await prisma.scimConfig.create({
        data: {
          organizationId: user.organizationId,
          bearerTokenHash: tokenHash,
          idpType: idpType || 'generic',
          defaultRole: defaultRole || 'member',
          autoActivate: autoActivate !== false,
          enabled: enabled !== false,
        },
      });
    }

    // Fetch updated config
    const config = await prisma.scimConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    const response: Record<string, unknown> = {
      success: true,
      data: {
        id: config!.id,
        enabled: config!.enabled,
        idpType: config!.idpType,
        defaultRole: config!.defaultRole,
        autoActivate: config!.autoActivate,
        lastSyncAt: config!.lastSyncAt,
        totalProvisioned: config!.totalProvisioned,
        createdAt: config!.createdAt,
        updatedAt: config!.updatedAt,
        baseUrl: `${process.env.BASE_URL || 'https://www.datops.ai'}/api/v1/scim/v2`,
      },
    };

    // Return plaintext token ONLY on first creation
    if (bearerToken) {
      response.token = bearerToken;
      response.message = 'SCIM bearer token generated. Copy it now — it will not be shown again.';
    }

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DELETE /config — Remove SCIM config
// ============================================================================

router.delete('/config', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const existing = await prisma.scimConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!existing) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'No SCIM configuration found', 404);
    }

    await prisma.scimConfig.delete({
      where: { organizationId: user.organizationId },
    });

    logger.info(`SCIM config removed for org: ${user.organizationId}`);
    res.json({ success: true, message: 'SCIM configuration removed' });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// POST /config/rotate-token — Generate new token, invalidate old
// ============================================================================

router.post('/config/rotate-token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const existing = await prisma.scimConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!existing) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'No SCIM configuration found. Create one first.', 404);
    }

    // Generate new token
    const bearerToken = `scim_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(bearerToken).digest('hex');

    await prisma.scimConfig.update({
      where: { organizationId: user.organizationId },
      data: { bearerTokenHash: tokenHash },
    });

    logger.info(`SCIM token rotated for org: ${user.organizationId}`);
    res.json({
      success: true,
      token: bearerToken,
      message: 'New SCIM bearer token generated. Copy it now — it will not be shown again. Update your IdP configuration with the new token.',
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /config/status — Sync status
// ============================================================================

router.get('/config/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const config = await prisma.scimConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!config) {
      return res.json({
        success: true,
        data: { configured: false },
      });
    }

    // Get user counts
    const [totalUsers, activeUsers, inactiveUsers, scimManagedUsers, totalGroups] = await Promise.all([
      prisma.user.count({ where: { organizationId: user.organizationId } }),
      prisma.user.count({ where: { organizationId: user.organizationId, active: true } }),
      prisma.user.count({ where: { organizationId: user.organizationId, active: false } }),
      prisma.user.count({ where: { organizationId: user.organizationId, scimManaged: true } }),
      prisma.scimGroup.count({ where: { organizationId: user.organizationId } }),
    ]);

    res.json({
      success: true,
      data: {
        configured: true,
        enabled: config.enabled,
        idpType: config.idpType,
        lastSyncAt: config.lastSyncAt,
        totalProvisioned: config.totalProvisioned,
        totalUsers,
        activeUsers,
        inactiveUsers,
        scimManagedUsers,
        totalGroups,
        baseUrl: `${process.env.BASE_URL || 'https://www.datops.ai'}/api/v1/scim/v2`,
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as scimAdminRoutes };
