// ============================================================================
// Org API Key Management Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as crypto from 'crypto';
import { hashAPIKey, generateAPIKey } from '@dat/crypto';
import { validatePermissions } from '@dat/identity-common';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';
import { getSessionKey } from './auth.js';
import { logger } from '../index.js';

const router = Router();

// ============================================================================
// Session Auth Helper (same pattern as team.ts / roles.ts)
// ============================================================================

interface SessionUser {
  userId: string;
  role: string;
  permissions: string[];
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

  if (!sessionData) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }

  if (sessionData.expiresAt < new Date()) {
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
    permissions: sessionData.permissions || [],
    organizationId: org.id,
    organizationDid: org.did,
  };
}

function requirePermission(user: SessionUser, permission: string): void {
  if (user.permissions.includes('*')) return;
  if (user.permissions.includes(permission)) return;
  if (user.role === 'admin') return;
  throw new DATError(ErrorCodes.FORBIDDEN, `Insufficient permissions. Required: ${permission}`, 403);
}

// ============================================================================
// Validation Schemas
// ============================================================================

const CreateOrgKeySchema = z.object({
  name: z.string().min(2, 'Key name must be at least 2 characters').max(100),
  permissions: z.array(z.string()).min(1, 'At least one permission is required'),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

const UpdateOrgKeySchema = z.object({
  name: z.string().min(2).max(100).optional(),
  permissions: z.array(z.string()).min(1).optional(),
});

// ============================================================================
// GET / — List org API keys
// ============================================================================

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'api-keys:read');

    const keys = await prisma.orgApiKey.findMany({
      where: { organizationDid: user.organizationDid },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        permissions: true,
        expiresAt: true,
        revoked: true,
        revokedAt: true,
        lastUsedAt: true,
        createdBy: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // Enrich with creator info
    const creatorIds = [...new Set(keys.map(k => k.createdBy))];
    const creators = await prisma.user.findMany({
      where: { id: { in: creatorIds } },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    const creatorMap = new Map(creators.map(c => [c.id, c]));

    const enrichedKeys = keys.map(key => ({
      ...key,
      status: key.revoked
        ? 'revoked'
        : key.expiresAt && key.expiresAt < new Date()
          ? 'expired'
          : 'active',
      createdByUser: creatorMap.get(key.createdBy) || null,
    }));

    res.json({
      success: true,
      data: {
        keys: enrichedKeys,
        total: keys.length,
        active: enrichedKeys.filter(k => k.status === 'active').length,
        revoked: enrichedKeys.filter(k => k.status === 'revoked').length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// POST / — Create an org API key
// ============================================================================

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'api-keys:write');

    const parsed = CreateOrgKeySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid key data', 400, {
        errors: (parsed as any).error?.issues,
      });
    }

    const { name, permissions, expiresInDays } = parsed.data;

    // Validate permissions
    const validation = validatePermissions(permissions);
    if (!validation.valid) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid permissions', 400, {
        invalidPermissions: validation.invalid,
        hint: 'Use GET /api/v1/auth/roles/permissions/catalog to see valid permissions',
      });
    }

    // Privilege escalation prevention: key permissions must be subset of caller's
    if (!user.permissions.includes('*')) {
      const unauthorized = permissions.filter(p => !user.permissions.includes(p));
      if (unauthorized.length > 0) {
        throw new DATError(
          ErrorCodes.FORBIDDEN,
          'Cannot create key with permissions you do not have',
          403,
          { unauthorizedPermissions: unauthorized }
        );
      }
    }

    // Prevent wildcard in org API keys
    if (permissions.includes('*')) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Wildcard (*) permission is not allowed for org API keys', 403);
    }

    // Generate the key
    const plainTextKey = generateAPIKey();
    const keyHash = hashAPIKey(plainTextKey);
    const keyPrefix = plainTextKey.substring(0, 12);

    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const orgKey = await prisma.orgApiKey.create({
      data: {
        organizationDid: user.organizationDid,
        name,
        keyHash,
        keyPrefix,
        permissions,
        expiresAt,
        createdBy: user.userId,
      },
    });

    logger.info('Org API key created', {
      orgDid: user.organizationDid,
      keyId: orgKey.id,
      keyName: name,
      permissions,
      expiresInDays,
      createdBy: user.userId,
    });

    // Return plaintext key ONCE — it cannot be retrieved later
    res.status(201).json({
      success: true,
      data: {
        id: orgKey.id,
        name: orgKey.name,
        apiKey: plainTextKey, // Only returned on creation
        keyPrefix: orgKey.keyPrefix,
        permissions: orgKey.permissions,
        expiresAt: orgKey.expiresAt,
        createdAt: orgKey.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// PUT /:id — Update an org API key (name and/or permissions)
// ============================================================================

router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'api-keys:write');

    const parsed = UpdateOrgKeySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid key data', 400, {
        errors: (parsed as any).error?.issues,
      });
    }

    const key = await prisma.orgApiKey.findFirst({
      where: {
        id: req.params.id,
        organizationDid: user.organizationDid,
      },
    });

    if (!key) {
      throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'API key not found', 404);
    }

    if (key.revoked) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Cannot update a revoked key', 403);
    }

    const updateData: any = {};

    if (parsed.data.name) {
      updateData.name = parsed.data.name;
    }

    if (parsed.data.permissions) {
      const validation = validatePermissions(parsed.data.permissions);
      if (!validation.valid) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid permissions', 400, {
          invalidPermissions: validation.invalid,
        });
      }

      // Privilege escalation prevention
      if (!user.permissions.includes('*')) {
        const unauthorized = parsed.data.permissions.filter(p => !user.permissions.includes(p));
        if (unauthorized.length > 0) {
          throw new DATError(
            ErrorCodes.FORBIDDEN,
            'Cannot assign permissions you do not have',
            403,
            { unauthorizedPermissions: unauthorized }
          );
        }
      }

      if (parsed.data.permissions.includes('*')) {
        throw new DATError(ErrorCodes.FORBIDDEN, 'Wildcard (*) permission is not allowed for org API keys', 403);
      }

      updateData.permissions = parsed.data.permissions;
    }

    if (Object.keys(updateData).length === 0) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'No valid fields to update', 400);
    }

    const updated = await prisma.orgApiKey.update({
      where: { id: key.id },
      data: updateData,
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        permissions: true,
        expiresAt: true,
        revoked: true,
        lastUsedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    logger.info('Org API key updated', {
      orgDid: user.organizationDid,
      keyId: key.id,
      updatedBy: user.userId,
      fields: Object.keys(updateData),
    });

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DELETE /:id — Revoke an org API key (soft delete)
// ============================================================================

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'api-keys:write');

    const key = await prisma.orgApiKey.findFirst({
      where: {
        id: req.params.id,
        organizationDid: user.organizationDid,
      },
    });

    if (!key) {
      throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'API key not found', 404);
    }

    if (key.revoked) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Key is already revoked', 400);
    }

    await prisma.orgApiKey.update({
      where: { id: key.id },
      data: {
        revoked: true,
        revokedAt: new Date(),
      },
    });

    logger.info('Org API key revoked', {
      orgDid: user.organizationDid,
      keyId: key.id,
      keyName: key.name,
      revokedBy: user.userId,
    });

    res.json({
      success: true,
      data: {
        id: key.id,
        name: key.name,
        revoked: true,
        revokedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as orgApiKeysRoutes };
