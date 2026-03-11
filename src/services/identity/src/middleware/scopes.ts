// ============================================================================
// API Key Scopes — Granular permission system for agent API keys
// ============================================================================

import { Request, Response, NextFunction } from 'express';

// ============================================================================
// Scope Definitions
// ============================================================================

export const SCOPES = {
  AGENTS_READ: 'agents:read',
  AGENTS_WRITE: 'agents:write',
  AGENTS_KEYS_MANAGE: 'agents:keys:manage',
  DID_READ: 'did:read',
  DID_WRITE: 'did:write',
  CREDENTIALS_READ: 'credentials:read',
  CREDENTIALS_WRITE: 'credentials:write',
  WEBHOOKS_READ: 'webhooks:read',
  WEBHOOKS_WRITE: 'webhooks:write',
  WEBHOOKS_TEST: 'webhooks:test',
  VERIFICATION_READ: 'verification:read',
  VERIFICATION_WRITE: 'verification:write',
  ORGANIZATIONS_READ: 'organizations:read',
  ORGANIZATIONS_WRITE: 'organizations:write',
  SECURITY_READ: 'security:read',
  ALL: '*',
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];

export const ALL_SCOPES: string[] = Object.values(SCOPES).filter(s => s !== '*');

// ============================================================================
// Legacy Permission Expansion
// ============================================================================

/**
 * Maps legacy "read"/"write" permissions to granular scopes.
 * Existing agent keys with ["read", "write"] retain full access.
 */
export function expandLegacyPermissions(permissions: string[]): string[] {
  if (permissions.includes('*')) return ['*'];

  const expanded: string[] = [];
  for (const perm of permissions) {
    if (perm === 'read') {
      expanded.push(
        SCOPES.AGENTS_READ,
        SCOPES.DID_READ,
        SCOPES.CREDENTIALS_READ,
        SCOPES.WEBHOOKS_READ,
        SCOPES.VERIFICATION_READ,
        SCOPES.ORGANIZATIONS_READ,
        SCOPES.SECURITY_READ
      );
    } else if (perm === 'write') {
      expanded.push(
        SCOPES.AGENTS_WRITE,
        SCOPES.AGENTS_KEYS_MANAGE,
        SCOPES.DID_WRITE,
        SCOPES.CREDENTIALS_WRITE,
        SCOPES.WEBHOOKS_WRITE,
        SCOPES.WEBHOOKS_TEST,
        SCOPES.VERIFICATION_WRITE,
        SCOPES.ORGANIZATIONS_WRITE
      );
    } else {
      // New-style granular scopes pass through directly
      expanded.push(perm);
    }
  }
  return [...new Set(expanded)];
}

// ============================================================================
// Scope Checking
// ============================================================================

/**
 * Check if a key's scopes satisfy the required scopes.
 * Handles wildcard ('*') and legacy expansion.
 */
export function hasRequiredScopes(keyScopes: string[], requiredScopes: string[]): boolean {
  const expanded = expandLegacyPermissions(keyScopes);
  if (expanded.includes('*')) return true;
  return requiredScopes.every(scope => expanded.includes(scope));
}

// ============================================================================
// Express Middleware
// ============================================================================

/**
 * Middleware factory that enforces scope requirements on a route.
 * Organization and session keys bypass scope checks (full access).
 * Agent keys are checked against their scopes.
 *
 * Usage: router.get('/agents', authenticateAPIKey, requireScopes(SCOPES.AGENTS_READ), handler)
 */
export function requireScopes(...requiredScopes: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    // Organization and session keys have full access (backward compatibility)
    const keyType = (req as any).apiKeyType;
    if (keyType === 'organization' || keyType === 'session') {
      return next();
    }

    const keyScopes: string[] = (req as any).apiKeyScopes || [];
    if (!hasRequiredScopes(keyScopes, requiredScopes)) {
      return next({
        code: 'FORBIDDEN',
        message: `Insufficient permissions. Required scopes: ${requiredScopes.join(', ')}`,
        statusCode: 403,
      });
    }
    next();
  };
}
