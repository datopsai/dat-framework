// ============================================================================
// Authentication Middleware for DAT Agent Service
// Supports two auth methods:
//   1. X-Admin-Secret header (service-to-service)
//   2. Session cookie (dat_api_key) with role check (dashboard users)
// Matches the pattern from reputation/src/middleware/admin.ts
// ============================================================================

import { Request, Response } from 'express';
import { createHash } from 'crypto';
import { redis } from '../lib/redis';
import { logger } from '../index';

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const SESSION_KEY_PREFIX = 'session:';

/**
 * Hash an API key the same way as @dat/crypto hashAPIKey (SHA-256 hex).
 */
function hashAPIKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Parse a specific cookie value from the raw Cookie header.
 */
function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const match = header.split(';').find(c => c.trim().startsWith(name + '='));
  if (!match) return undefined;
  return decodeURIComponent(match.split('=')[1].trim());
}

/**
 * Session data extracted from Redis.
 */
interface SessionData {
  userId: string;
  role: string;
  expiresAt: string;
  organizationDid?: string;
  approvalRoles?: string[];
  permissions?: string[];
}

/**
 * Auth identity returned by requireAuthWithUser.
 */
export interface AuthIdentity {
  userId: string;
  role: string;
  isAdmin: boolean;
  organizationDid?: string;
  approvalRoles: string[];
  permissions: string[];
}

/**
 * Resolve session from cookie. Returns session data or null.
 */
export async function resolveSession(req: Request): Promise<SessionData | null> {
  const apiKey = getCookie(req, 'dat_api_key');
  if (!apiKey || !apiKey.startsWith('dat_')) return null;

  try {
    const keyHash = hashAPIKey(apiKey);
    const raw = await redis.get(`${SESSION_KEY_PREFIX}${keyHash}`);
    if (!raw) return null;

    const session = JSON.parse(raw);
    if (session.expiresAt && new Date(session.expiresAt) > new Date()) {
      return session as SessionData;
    }
  } catch (err: any) {
    logger.warn('Session resolution error', { error: err.message });
  }
  return null;
}

/**
 * Require admin authentication.
 * Accepts X-Admin-Secret header OR admin session cookie.
 */
export async function requireAdmin(req: Request, res: Response): Promise<boolean> {
  // Method 1: X-Admin-Secret header
  if (ADMIN_SECRET) {
    const provided = req.headers['x-admin-secret'] as string;
    if (provided && provided === ADMIN_SECRET) {
      return true;
    }
  }

  // Method 2: Session cookie with admin role or wildcard permissions
  const session = await resolveSession(req);
  if (session && (session.role === 'admin' || (session.permissions && session.permissions.includes('*')))) {
    return true;
  }

  // Neither method succeeded
  if (!ADMIN_SECRET) {
    res.status(503).json({
      error: 'Service Unavailable',
      message: 'Admin operations are not configured',
    });
  } else {
    res.status(403).json({
      error: 'Forbidden',
      message: 'Admin authentication required',
    });
  }
  return false;
}

/**
 * Require any authenticated session (admin or regular user).
 * Accepts X-Admin-Secret header OR any valid session cookie.
 */
export async function requireAuth(req: Request, res: Response): Promise<boolean> {
  // Method 1: X-Admin-Secret header (service-to-service is always authed)
  if (ADMIN_SECRET) {
    const provided = req.headers['x-admin-secret'] as string;
    if (provided && provided === ADMIN_SECRET) {
      return true;
    }
  }

  // Method 2: Any valid session cookie
  const session = await resolveSession(req);
  if (session) {
    return true;
  }

  res.status(401).json({
    error: 'Unauthorized',
    message: 'Authentication required',
  });
  return false;
}

/**
 * Require auth and return identity with userId.
 * Combines auth check with user identity extraction.
 * Admin-secret callers get synthetic userId '__admin__'.
 * Returns null if not authenticated (response already sent).
 */
export async function requireAuthWithUser(req: Request, res: Response): Promise<AuthIdentity | null> {
  // Method 1: X-Admin-Secret header
  if (ADMIN_SECRET) {
    const provided = req.headers['x-admin-secret'] as string;
    if (provided && provided === ADMIN_SECRET) {
      return { userId: '__admin__', role: 'admin', isAdmin: true, approvalRoles: [], permissions: ['*'] };
    }
  }

  // Method 2: Session cookie
  const session = await resolveSession(req);
  if (session) {
    return {
      userId: session.userId,
      role: session.role,
      isAdmin: session.role === 'admin',
      organizationDid: session.organizationDid,
      approvalRoles: session.approvalRoles || [],
      permissions: session.permissions || [],
    };
  }

  res.status(401).json({
    error: 'Unauthorized',
    message: 'Authentication required',
  });
  return null;
}
