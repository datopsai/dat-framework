// ============================================================================
// Fine-Grained RBAC — Permission catalog, resolution, and middleware
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { DATError, ErrorCodes } from './errors.js';

// ============================================================================
// Permission Catalog (~40 permissions following resource:action pattern)
// ============================================================================

export interface PermissionDef {
  permission: string;
  resource: string;
  action: string;
  description: string;
}

export const PERMISSION_CATALOG: readonly PermissionDef[] = [
  // Agents
  { permission: 'agents:read', resource: 'agents', action: 'read', description: 'View agents and their details' },
  { permission: 'agents:write', resource: 'agents', action: 'write', description: 'Create and update agents' },
  { permission: 'agents:delete', resource: 'agents', action: 'delete', description: 'Delete agents' },
  // DID
  { permission: 'did:read', resource: 'did', action: 'read', description: 'Resolve and view DIDs' },
  { permission: 'did:write', resource: 'did', action: 'write', description: 'Create and update DIDs' },
  // Credentials
  { permission: 'credentials:read', resource: 'credentials', action: 'read', description: 'View credentials' },
  { permission: 'credentials:write', resource: 'credentials', action: 'write', description: 'Issue and manage credentials' },
  // Webhooks
  { permission: 'webhooks:read', resource: 'webhooks', action: 'read', description: 'View webhooks' },
  { permission: 'webhooks:write', resource: 'webhooks', action: 'write', description: 'Create and update webhooks' },
  { permission: 'webhooks:test', resource: 'webhooks', action: 'test', description: 'Test webhook delivery' },
  // Verification
  { permission: 'verification:read', resource: 'verification', action: 'read', description: 'View verification status' },
  { permission: 'verification:write', resource: 'verification', action: 'write', description: 'Submit verification requests' },
  // Organizations
  { permission: 'organizations:read', resource: 'organizations', action: 'read', description: 'View organization settings' },
  { permission: 'organizations:write', resource: 'organizations', action: 'write', description: 'Update organization settings' },
  // Security
  { permission: 'security:read', resource: 'security', action: 'read', description: 'View security events and logs' },
  // Team
  { permission: 'team:read', resource: 'team', action: 'read', description: 'View team members' },
  { permission: 'team:invite', resource: 'team', action: 'invite', description: 'Invite new team members' },
  { permission: 'team:manage', resource: 'team', action: 'manage', description: 'Change roles and remove members' },
  // Settings
  { permission: 'settings:read', resource: 'settings', action: 'read', description: 'View org configuration' },
  { permission: 'settings:write', resource: 'settings', action: 'write', description: 'Update org configuration (DLP, cognitive, budget, personality)' },
  // Agent Framework
  { permission: 'agent:tasks:read', resource: 'agent-framework', action: 'read', description: 'View agent tasks' },
  { permission: 'agent:tasks:write', resource: 'agent-framework', action: 'write', description: 'Create agent tasks' },
  { permission: 'agent:tasks:cancel', resource: 'agent-framework', action: 'cancel', description: 'Cancel agent tasks' },
  { permission: 'agent:monitors:read', resource: 'agent-framework', action: 'monitors-read', description: 'View monitoring jobs' },
  { permission: 'agent:monitors:write', resource: 'agent-framework', action: 'monitors-write', description: 'Create and manage monitoring jobs' },
  { permission: 'agent:tools:read', resource: 'agent-framework', action: 'tools-read', description: 'View available tools' },
  // Investigations
  { permission: 'investigations:read', resource: 'investigations', action: 'read', description: 'View investigations and admin console' },
  { permission: 'investigations:write', resource: 'investigations', action: 'write', description: 'Manage investigations (freeze, blacklist, exonerate)' },
  // Compliance
  { permission: 'compliance:read', resource: 'compliance', action: 'read', description: 'View compliance reports' },
  { permission: 'compliance:generate', resource: 'compliance', action: 'generate', description: 'Generate compliance reports' },
  // Bridge
  { permission: 'bridge:read', resource: 'bridge', action: 'read', description: 'View ERC-8004 bridge status' },
  { permission: 'bridge:write', resource: 'bridge', action: 'write', description: 'Manage bridge mappings' },
  { permission: 'bridge:sync', resource: 'bridge', action: 'sync', description: 'Trigger bridge sync' },
  // Marketplace
  { permission: 'marketplace:read', resource: 'marketplace', action: 'read', description: 'Browse agent marketplace' },
  { permission: 'marketplace:write', resource: 'marketplace', action: 'write', description: 'Manage marketplace profile' },
  // Payments
  { permission: 'payments:read', resource: 'payments', action: 'read', description: 'View payment history' },
  { permission: 'payments:seed', resource: 'payments', action: 'seed', description: 'Seed agent balances' },
  // SIEM
  { permission: 'siem:read', resource: 'siem', action: 'read', description: 'View SIEM configuration' },
  { permission: 'siem:write', resource: 'siem', action: 'write', description: 'Configure SIEM export' },
  // Roles
  { permission: 'roles:read', resource: 'roles', action: 'read', description: 'View custom roles' },
  { permission: 'roles:write', resource: 'roles', action: 'write', description: 'Create and manage custom roles' },
  // API Keys
  { permission: 'api-keys:read', resource: 'api-keys', action: 'read', description: 'View org API keys' },
  { permission: 'api-keys:write', resource: 'api-keys', action: 'write', description: 'Create and revoke org API keys' },
  // Audit
  { permission: 'audit:read', resource: 'audit', action: 'read', description: 'View audit logs and user actions' },
  // Platform
  { permission: 'platform:admin', resource: 'platform', action: 'admin', description: 'Platform-level administration' },
] as const;

/** All valid permission strings (excluding wildcard) */
export const ALL_PERMISSIONS: string[] = PERMISSION_CATALOG.map(p => p.permission);

/** Quick lookup set for validation */
const VALID_PERMISSIONS = new Set<string>([...ALL_PERMISSIONS, '*']);

// ============================================================================
// System Role Definitions (seeded per org on creation)
// ============================================================================

export interface SystemRoleDef {
  name: string;
  displayName: string;
  description: string;
  permissions: string[];
  priority: number;
}

export const SYSTEM_ROLES: readonly SystemRoleDef[] = [
  {
    name: 'admin',
    displayName: 'Administrator',
    description: 'Full access to all organization resources',
    permissions: ['*'],
    priority: 100,
  },
  {
    name: 'member',
    displayName: 'Member',
    description: 'Standard team member with read and common write access',
    permissions: [
      // Read permissions
      'agents:read', 'did:read', 'credentials:read', 'webhooks:read',
      'verification:read', 'organizations:read', 'security:read',
      'team:read', 'settings:read', 'agent:tasks:read', 'agent:monitors:read',
      'agent:tools:read', 'compliance:read', 'bridge:read', 'marketplace:read',
      'payments:read', 'siem:read', 'roles:read', 'api-keys:read', 'audit:read',
      'investigations:read',
      // Write permissions
      'agents:write', 'did:write', 'agent:tasks:write', 'agent:tasks:cancel',
      'agent:monitors:write', 'marketplace:write',
    ],
    priority: 50,
  },
  {
    name: 'viewer',
    displayName: 'Viewer',
    description: 'Read-only access to organization resources',
    permissions: [
      'agents:read', 'did:read', 'credentials:read', 'webhooks:read',
      'verification:read', 'organizations:read', 'security:read',
      'team:read', 'settings:read', 'agent:tasks:read', 'agent:monitors:read',
      'agent:tools:read', 'compliance:read', 'bridge:read', 'marketplace:read',
      'payments:read', 'siem:read', 'roles:read', 'api-keys:read', 'audit:read',
      'investigations:read',
    ],
    priority: 10,
  },
] as const;

// ============================================================================
// Permission Checking Utilities
// ============================================================================

/** Check if a permission set includes a specific permission (supports wildcard) */
export function hasPermission(permissions: string[], required: string): boolean {
  if (permissions.includes('*')) return true;
  return permissions.includes(required);
}

/** Check if a permission set includes ANY of the required permissions (OR) */
export function hasAnyPermission(permissions: string[], required: string[]): boolean {
  if (permissions.includes('*')) return true;
  return required.some(r => permissions.includes(r));
}

/** Check if a permission set includes ALL of the required permissions (AND) */
export function hasAllPermissions(permissions: string[], required: string[]): boolean {
  if (permissions.includes('*')) return true;
  return required.every(r => permissions.includes(r));
}

/** Validate that all permissions in an array are valid catalog entries */
export function validatePermissions(perms: string[]): { valid: boolean; invalid: string[] } {
  const invalid = perms.filter(p => !VALID_PERMISSIONS.has(p));
  return { valid: invalid.length === 0, invalid };
}

// ============================================================================
// Permission Resolution (with Redis caching)
// ============================================================================

/** Redis + Prisma interface for permission resolution */
export interface PermissionResolver {
  redis?: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, mode: string, ttl: number): Promise<any>;
    del(key: string | string[]): Promise<any>;
    keys(pattern: string): Promise<string[]>;
  };
  prisma: {
    customRole: {
      findUnique(args: any): Promise<any>;
    };
  };
}

const PERMISSION_CACHE_TTL = 300; // 5 minutes

/**
 * Resolve permissions for a role within an org.
 * Redis cache → Prisma CustomRole lookup → system role fallback.
 */
export async function resolvePermissions(
  resolver: PermissionResolver,
  orgDid: string,
  roleName: string
): Promise<string[]> {
  const cacheKey = `dat:role:perms:${orgDid}:${roleName}`;

  // Try Redis cache
  if (resolver.redis) {
    try {
      const cached = await resolver.redis.get(cacheKey);
      if (cached) return JSON.parse(cached);
    } catch {
      // Cache miss or Redis error — fall through
    }
  }

  // Try Prisma CustomRole lookup
  try {
    const role = await resolver.prisma.customRole.findUnique({
      where: { organizationDid_name: { organizationDid: orgDid, name: roleName } },
    });

    if (role) {
      const perms: string[] = role.permissions;
      // Cache in Redis
      if (resolver.redis) {
        try {
          await resolver.redis.set(cacheKey, JSON.stringify(perms), 'EX', PERMISSION_CACHE_TTL);
        } catch { /* cache write failure is non-fatal */ }
      }
      return perms;
    }
  } catch {
    // Prisma error — fall through to system role fallback
  }

  // Fallback: use system role defaults
  const systemRole = SYSTEM_ROLES.find(r => r.name === roleName);
  if (systemRole) {
    const perms = [...systemRole.permissions];
    if (resolver.redis) {
      try {
        await resolver.redis.set(cacheKey, JSON.stringify(perms), 'EX', PERMISSION_CACHE_TTL);
      } catch { /* cache write failure is non-fatal */ }
    }
    return perms;
  }

  // Unknown role — return empty permissions (viewer-like)
  return [];
}

/**
 * Invalidate permission cache for a role (or all roles in an org).
 */
export async function invalidateRoleCache(
  redis: PermissionResolver['redis'],
  orgDid: string,
  roleName?: string
): Promise<void> {
  if (!redis) return;
  try {
    if (roleName) {
      await redis.del(`dat:role:perms:${orgDid}:${roleName}`);
    } else {
      const keys = await redis.keys(`dat:role:perms:${orgDid}:*`);
      if (keys.length > 0) {
        await redis.del(keys);
      }
    }
  } catch { /* cache invalidation failure is non-fatal */ }
}

// ============================================================================
// Express Middleware — Permission-Based Access Control
// ============================================================================

/**
 * Create middleware requiring specific permissions.
 * Checks `req.permissions` (set by authenticateAPIKey).
 * Falls back to `req.userRole === 'admin'` for backward compat during migration.
 */
export function createRequirePermission(...requiredPermissions: string[]) {
  return function requirePermission(
    req: Request,
    _res: Response,
    next: NextFunction
  ): void {
    // API key auth (agent/org keys) bypasses permission check — they use scopes
    if (req.apiKeyType === 'agent' || req.apiKeyType === 'organization') {
      return next();
    }

    // Check permissions array (set by session auth in authenticateAPIKey)
    const userPermissions: string[] = (req as any).permissions || [];

    if (userPermissions.length > 0) {
      if (hasAllPermissions(userPermissions, requiredPermissions)) {
        return next();
      }
      throw new DATError(
        ErrorCodes.FORBIDDEN,
        `Insufficient permissions. Required: ${requiredPermissions.join(', ')}`,
        403
      );
    }

    // Backward compat fallback: admin role bypasses during migration window
    const userRole = req.userRole || 'viewer';
    if (userRole === 'admin') {
      return next();
    }

    throw new DATError(
      ErrorCodes.FORBIDDEN,
      'Insufficient permissions for this action',
      403
    );
  };
}
