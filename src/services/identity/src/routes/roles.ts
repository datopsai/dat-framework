// ============================================================================
// Custom Roles CRUD Routes — Fine-Grained RBAC
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { hashAPIKey } from '@dat/crypto';
import {
  PERMISSION_CATALOG,
  ALL_PERMISSIONS,
  SYSTEM_ROLES,
  validatePermissions,
  invalidateRoleCache,
} from '@dat/identity-common';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';
import { getSessionKey } from './auth.js';
import { logger } from '../index.js';

const router = Router();

// ============================================================================
// Session Auth Helper (same pattern as team.ts)
// ============================================================================

interface SessionUser {
  userId: string;
  role: string;
  permissions: string[];
  organizationId: string;
  organizationDid: string;
  priority: number;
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

  // Resolve user's role priority for escalation prevention
  const userRole = sessionData.role || 'member';
  const userPermissions: string[] = sessionData.permissions || [];
  let userPriority = 50; // default member

  const roleRecord = await prisma.customRole.findUnique({
    where: { organizationDid_name: { organizationDid: org.did, name: userRole } },
    select: { priority: true },
  });
  if (roleRecord) {
    userPriority = roleRecord.priority;
  } else {
    const systemRole = SYSTEM_ROLES.find(r => r.name === userRole);
    if (systemRole) userPriority = systemRole.priority;
  }

  return {
    userId: sessionData.userId,
    role: userRole,
    permissions: userPermissions,
    organizationId: org.id,
    organizationDid: org.did,
    priority: userPriority,
  };
}

function requirePermission(user: SessionUser, permission: string): void {
  if (user.permissions.includes('*')) return;
  if (user.permissions.includes(permission)) return;
  // Backward compat: admin role bypasses
  if (user.role === 'admin') return;
  throw new DATError(ErrorCodes.FORBIDDEN, `Insufficient permissions. Required: ${permission}`, 403);
}

// ============================================================================
// Redis helper (optional — for cache invalidation)
// ============================================================================

let redis: any = null;

async function getRedis() {
  if (redis) return redis;
  try {
    const RedisModule = await import('ioredis');
    const Redis = (RedisModule as any).default || RedisModule;
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    return redis;
  } catch {
    return null;
  }
}

// ============================================================================
// Validation Schemas
// ============================================================================

const CreateRoleSchema = z.object({
  name: z.string()
    .min(2, 'Role name must be at least 2 characters')
    .max(50, 'Role name must be at most 50 characters')
    .regex(/^[a-z][a-z0-9-]*$/, 'Role name must be lowercase alphanumeric with hyphens, starting with a letter'),
  displayName: z.string().min(2).max(100),
  description: z.string().max(500).optional(),
  permissions: z.array(z.string()).min(1, 'At least one permission is required'),
  priority: z.number().int().min(1).max(99),
});

const UpdateRoleSchema = z.object({
  displayName: z.string().min(2).max(100).optional(),
  description: z.string().max(500).optional().nullable(),
  permissions: z.array(z.string()).min(1).optional(),
});

// ============================================================================
// GET /permissions/catalog — List all available permissions
// IMPORTANT: Must be before /:name to prevent "permissions" matching as :name
// ============================================================================

router.get('/permissions/catalog', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'roles:read');

    // Group permissions by resource
    const grouped: Record<string, typeof PERMISSION_CATALOG[number][]> = {};
    for (const perm of PERMISSION_CATALOG) {
      if (!grouped[perm.resource]) grouped[perm.resource] = [];
      grouped[perm.resource].push(perm);
    }

    res.json({
      success: true,
      data: {
        permissions: PERMISSION_CATALOG,
        grouped,
        total: PERMISSION_CATALOG.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET / — List all roles for the organization
// ============================================================================

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'roles:read');

    const roles = await prisma.customRole.findMany({
      where: { organizationDid: user.organizationDid },
      orderBy: { priority: 'desc' },
    });

    // Count users per role
    const userCounts = await prisma.user.groupBy({
      by: ['roleName'],
      where: { organizationId: user.organizationId },
      _count: { id: true },
    });

    const countMap: Record<string, number> = {};
    for (const uc of userCounts) {
      countMap[uc.roleName] = uc._count.id;
    }

    const rolesWithCounts = roles.map(role => ({
      ...role,
      userCount: countMap[role.name] || 0,
    }));

    res.json({
      success: true,
      data: {
        roles: rolesWithCounts,
        total: roles.length,
        systemRoles: roles.filter(r => r.isSystem).length,
        customRoles: roles.filter(r => !r.isSystem).length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /:name — Get role details
// ============================================================================

router.get('/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'roles:read');

    const role = await prisma.customRole.findUnique({
      where: {
        organizationDid_name: {
          organizationDid: user.organizationDid,
          name: req.params.name,
        },
      },
    });

    if (!role) {
      throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Role not found', 404);
    }

    // Count users with this role
    const userCount = await prisma.user.count({
      where: {
        organizationId: user.organizationId,
        roleName: role.name,
      },
    });

    res.json({
      success: true,
      data: {
        ...role,
        userCount,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// POST / — Create a custom role
// ============================================================================

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'roles:write');

    const parsed = CreateRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid role data', 400, {
        errors: (parsed as any).error?.issues,
      });
    }

    const { name, displayName, description, permissions, priority } = parsed.data;

    // Privilege escalation prevention: can't create role with >= own priority
    if (priority >= user.priority) {
      throw new DATError(
        ErrorCodes.FORBIDDEN,
        `Cannot create role with priority ${priority}. Your priority is ${user.priority}. New role priority must be less than yours.`,
        403
      );
    }

    // Validate permissions are from the catalog
    const validation = validatePermissions(permissions);
    if (!validation.valid) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid permissions', 400, {
        invalidPermissions: validation.invalid,
        hint: 'Use GET /permissions/catalog to see valid permissions',
      });
    }

    // Prevent wildcard in non-admin custom roles
    if (permissions.includes('*')) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Wildcard (*) permission is reserved for system admin role', 403);
    }

    // Check for reserved system role names
    const systemNames = SYSTEM_ROLES.map(r => r.name);
    if (systemNames.includes(name)) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, `"${name}" is a reserved system role name`, 400);
    }

    const role = await prisma.customRole.create({
      data: {
        organizationDid: user.organizationDid,
        name,
        displayName,
        description: description || null,
        permissions,
        isSystem: false,
        priority,
      },
    });

    logger.info('Custom role created', {
      orgDid: user.organizationDid,
      roleName: name,
      createdBy: user.userId,
    });

    res.status(201).json({
      success: true,
      data: role,
    });
  } catch (error: any) {
    // Handle unique constraint violation
    if (error?.code === 'P2002' || error?.name === 'PrismaClientKnownRequestError') {
      return next(new DATError(ErrorCodes.VALIDATION_ERROR, 'A role with this name already exists in your organization', 409));
    }
    next(error);
  }
});

// ============================================================================
// PUT /:name — Update a role
// ============================================================================

router.put('/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'roles:write');

    const parsed = UpdateRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid role data', 400, {
        errors: (parsed as any).error?.issues,
      });
    }

    const role = await prisma.customRole.findUnique({
      where: {
        organizationDid_name: {
          organizationDid: user.organizationDid,
          name: req.params.name,
        },
      },
    });

    if (!role) {
      throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Role not found', 404);
    }

    // Can't edit roles with >= own priority (unless admin with wildcard)
    if (role.priority >= user.priority && !user.permissions.includes('*')) {
      throw new DATError(
        ErrorCodes.FORBIDDEN,
        `Cannot edit role "${role.name}" with priority ${role.priority}. Your priority is ${user.priority}.`,
        403
      );
    }

    const updateData: any = {};

    // System roles: only description and permissions can be edited
    if (role.isSystem) {
      if (parsed.data.displayName) {
        throw new DATError(ErrorCodes.FORBIDDEN, 'Cannot change display name of system roles', 403);
      }
      if (parsed.data.description !== undefined) {
        updateData.description = parsed.data.description;
      }
      if (parsed.data.permissions) {
        // Validate permissions
        const validation = validatePermissions(parsed.data.permissions);
        if (!validation.valid) {
          throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid permissions', 400, {
            invalidPermissions: validation.invalid,
          });
        }
        updateData.permissions = parsed.data.permissions;
      }
    } else {
      // Custom roles: all editable fields
      if (parsed.data.displayName) updateData.displayName = parsed.data.displayName;
      if (parsed.data.description !== undefined) updateData.description = parsed.data.description;
      if (parsed.data.permissions) {
        const validation = validatePermissions(parsed.data.permissions);
        if (!validation.valid) {
          throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid permissions', 400, {
            invalidPermissions: validation.invalid,
          });
        }
        // Prevent wildcard
        if (parsed.data.permissions.includes('*') && role.name !== 'admin') {
          throw new DATError(ErrorCodes.FORBIDDEN, 'Wildcard (*) permission is reserved for system admin role', 403);
        }
        updateData.permissions = parsed.data.permissions;
      }
    }

    if (Object.keys(updateData).length === 0) {
      throw new DATError(ErrorCodes.VALIDATION_ERROR, 'No valid fields to update', 400);
    }

    const updated = await prisma.customRole.update({
      where: {
        organizationDid_name: {
          organizationDid: user.organizationDid,
          name: req.params.name,
        },
      },
      data: updateData,
    });

    // Invalidate Redis cache for this role
    try {
      const redisClient = await getRedis();
      await invalidateRoleCache(redisClient, user.organizationDid, role.name);
    } catch {
      // Cache invalidation failure is non-fatal
    }

    logger.info('Role updated', {
      orgDid: user.organizationDid,
      roleName: role.name,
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
// DELETE /:name — Delete a non-system role
// ============================================================================

router.delete('/:name', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requirePermission(user, 'roles:write');

    const role = await prisma.customRole.findUnique({
      where: {
        organizationDid_name: {
          organizationDid: user.organizationDid,
          name: req.params.name,
        },
      },
    });

    if (!role) {
      throw new DATError(ErrorCodes.AGENT_NOT_FOUND, 'Role not found', 404);
    }

    if (role.isSystem) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Cannot delete system roles (admin, member, viewer)', 403);
    }

    // Can't delete roles with >= own priority
    if (role.priority >= user.priority && !user.permissions.includes('*')) {
      throw new DATError(
        ErrorCodes.FORBIDDEN,
        `Cannot delete role "${role.name}" with priority ${role.priority}. Your priority is ${user.priority}.`,
        403
      );
    }

    // Check if any users still have this role
    const userCount = await prisma.user.count({
      where: {
        organizationId: user.organizationId,
        roleName: role.name,
      },
    });

    if (userCount > 0) {
      // Reassign affected users to 'member'
      await prisma.user.updateMany({
        where: {
          organizationId: user.organizationId,
          roleName: role.name,
        },
        data: { roleName: 'member' },
      });

      logger.info(`Reassigned ${userCount} user(s) from "${role.name}" to "member"`, {
        orgDid: user.organizationDid,
        deletedBy: user.userId,
      });
    }

    await prisma.customRole.delete({
      where: {
        organizationDid_name: {
          organizationDid: user.organizationDid,
          name: req.params.name,
        },
      },
    });

    // Invalidate Redis cache
    try {
      const redisClient = await getRedis();
      await invalidateRoleCache(redisClient, user.organizationDid, role.name);
    } catch {
      // Non-fatal
    }

    logger.info('Role deleted', {
      orgDid: user.organizationDid,
      roleName: role.name,
      deletedBy: user.userId,
      reassignedUsers: userCount,
    });

    res.json({
      success: true,
      data: {
        deleted: role.name,
        reassignedUsers: userCount,
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as rolesRoutes };
