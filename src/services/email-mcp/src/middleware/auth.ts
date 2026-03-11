// ============================================================================
// Authentication Middleware for Email MCP Service
// Supports three auth methods:
//   1. X-Admin-Secret header (service-to-service)
//   2. Session cookie (dat_api_key) for dashboard users
//   3. Service auth (Bearer email-mcp:{orgDid}:{provider}:{secret}) for dat-agent
// ============================================================================

import { Request, Response } from 'express';
import { createHash } from 'crypto';
import { redis } from '../lib/redis';
import { logger } from '../index';

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const EMAIL_MCP_SECRET = process.env.EMAIL_MCP_SERVICE_SECRET || '';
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
}

/**
 * Auth identity returned by requireAuthWithUser.
 */
export interface AuthIdentity {
  userId: string;
  role: string;
  isAdmin: boolean;
  organizationDid?: string;
}

/**
 * Service auth identity — extracted from Bearer email-mcp:{orgDid}:{provider}:{secret}
 */
export interface ServiceAuthIdentity {
  orgDid: string;
  provider: string;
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

  // Method 2: Session cookie with admin role
  const session = await resolveSession(req);
  if (session && session.role === 'admin') {
    return true;
  }

  if (!ADMIN_SECRET) {
    res.status(503).json({ error: 'Service Unavailable', message: 'Admin operations are not configured' });
  } else {
    res.status(403).json({ error: 'Forbidden', message: 'Admin authentication required' });
  }
  return false;
}

/**
 * Require any authenticated session (admin or regular user).
 */
export async function requireAuth(req: Request, res: Response): Promise<boolean> {
  if (ADMIN_SECRET) {
    const provided = req.headers['x-admin-secret'] as string;
    if (provided && provided === ADMIN_SECRET) return true;
  }

  const session = await resolveSession(req);
  if (session) return true;

  res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
  return false;
}

/**
 * Require auth and return identity with userId.
 */
export async function requireAuthWithUser(req: Request, res: Response): Promise<AuthIdentity | null> {
  if (ADMIN_SECRET) {
    const provided = req.headers['x-admin-secret'] as string;
    if (provided && provided === ADMIN_SECRET) {
      return { userId: '__admin__', role: 'admin', isAdmin: true };
    }
  }

  const session = await resolveSession(req);
  if (session) {
    return {
      userId: session.userId,
      role: session.role,
      isAdmin: session.role === 'admin',
      organizationDid: session.organizationDid,
    };
  }

  res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
  return null;
}

/**
 * Validate service-to-service auth from dat-agent.
 * Expected format: Authorization: Bearer email-mcp:{orgDid}:{provider}:{secret}
 * Returns { orgDid, provider } or null if invalid.
 */
export function validateServiceAuth(req: Request): ServiceAuthIdentity | null {
  if (!EMAIL_MCP_SECRET) return null;

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer email-mcp:')) return null;

  const token = authHeader.slice(7); // Remove 'Bearer '
  // Expected: email-mcp:{orgDid}:{provider}:{secret}
  // orgDid contains colons (e.g. did:dat:testnet:org_xxx), so we can't just split on ':'
  // Parse from the ends: prefix is 'email-mcp', secret is last segment, provider is second-to-last
  const parts = token.split(':');
  if (parts.length < 4) return null;

  const prefix = parts[0];
  if (prefix !== 'email-mcp') return null;

  const secret = parts[parts.length - 1];
  if (secret !== EMAIL_MCP_SECRET) return null;

  const provider = parts[parts.length - 2];
  if (!provider || !['microsoft', 'google', 'imap'].includes(provider)) return null;

  // Everything between prefix and provider:secret is the orgDid
  const orgDid = parts.slice(1, parts.length - 2).join(':');
  if (!orgDid) return null;

  return { orgDid, provider };
}
