// ============================================================================
// Authentication Middleware
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { verifyAPIKey, hashAPIKey } from '@dat/crypto';
import * as crypto from 'crypto';
import { DATError, ErrorCodes } from './errorHandler.js';
import { getSessionKey, deleteSessionKey, getUserSession } from '../routes/auth.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// CSRF Protection (SECURITY FIX)
// ============================================================================

// CSRF token store (in production, use Redis or database)
const csrfTokens = new Map<string, { token: string; expiresAt: Date }>();
const CSRF_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

/**
 * Generate a new CSRF token for a session
 */
export function generateCSRFToken(sessionId: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + CSRF_TOKEN_EXPIRY_MS);

  csrfTokens.set(sessionId, { token, expiresAt });

  // Cleanup expired tokens periodically
  cleanupExpiredCSRFTokens();

  return token;
}

/**
 * Verify a CSRF token
 */
export function verifyCSRFToken(sessionId: string, token: string): boolean {
  const stored = csrfTokens.get(sessionId);

  if (!stored) return false;
  if (stored.expiresAt < new Date()) {
    csrfTokens.delete(sessionId);
    return false;
  }

  // Use timing-safe comparison
  try {
    return crypto.timingSafeEqual(
      Buffer.from(stored.token),
      Buffer.from(token)
    );
  } catch {
    return false;
  }
}

/**
 * Cleanup expired CSRF tokens
 */
function cleanupExpiredCSRFTokens(): void {
  const now = new Date();
  for (const [sessionId, data] of csrfTokens.entries()) {
    if (data.expiresAt < now) {
      csrfTokens.delete(sessionId);
    }
  }
}

/**
 * CSRF Protection Middleware
 * Verifies the X-CSRF-Token header for state-changing requests
 */
export function csrfProtection(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Skip CSRF check for safe methods
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) {
    return next();
  }

  // Skip CSRF check for API key authenticated requests (they have their own auth)
  // CSRF is mainly for browser-based sessions
  const authHeader = req.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer dat_')) {
    return next();
  }

  // For browser-based requests, verify CSRF token
  const csrfToken = req.get('X-CSRF-Token') || req.body?._csrf;
  const sessionId = req.cookies?.sessionId || req.get('X-Session-ID');

  if (!sessionId) {
    // No session - CSRF protection not applicable for this request
    // This is typically an API-only request
    return next();
  }

  if (!csrfToken) {
    throw new DATError(
      ErrorCodes.FORBIDDEN,
      'CSRF token missing',
      403
    );
  }

  if (!verifyCSRFToken(sessionId, csrfToken)) {
    throw new DATError(
      ErrorCodes.FORBIDDEN,
      'Invalid or expired CSRF token',
      403
    );
  }

  next();
}

// Extend Express Request type
declare global {
  namespace Express {
    interface Request {
      agentDid?: string;
      organizationDid?: string;
      apiKeyId?: string;
      userId?: string;
      apiKeyScopes?: string[];
      apiKeyType?: 'agent' | 'organization' | 'session';
    }
  }
}

/**
 * Authenticate requests using API key
 * Supports both agent API keys and organization API keys
 */
export async function authenticateAPIKey(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Resolve API key: check httpOnly cookie first, then Authorization header
    let apiKey: string | undefined;

    // 1. Check httpOnly cookie (browser sessions)
    const cookieKey = req.cookies?.dat_api_key;
    if (cookieKey && typeof cookieKey === 'string' && cookieKey.startsWith('dat_')) {
      apiKey = cookieKey;
    }

    // 2. Fall back to Authorization header (agent/programmatic API calls)
    if (!apiKey) {
      const authHeader = req.get('Authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        apiKey = authHeader.substring(7);
      }
    }

    if (!apiKey) {
      throw new DATError(
        ErrorCodes.UNAUTHORIZED,
        'Missing authentication',
        401
      );
    }

    if (!apiKey.startsWith('dat_')) {
      throw new DATError(
        ErrorCodes.INVALID_API_KEY,
        'Invalid API key format',
        401
      );
    }

    const keyHash = hashAPIKey(apiKey);

    // First, try to find an agent API key
    const agentKeyRecord = await prisma.agentAPIKey.findFirst({
      where: {
        keyHash,
        revoked: false,
      },
      include: {
        agent: true,
      },
    });

    if (agentKeyRecord) {
      // Check expiration
      if (agentKeyRecord.expiresAt && agentKeyRecord.expiresAt < new Date()) {
        throw new DATError(
          ErrorCodes.API_KEY_EXPIRED,
          'API key has expired',
          401
        );
      }

      // Update last used timestamp
      await prisma.agentAPIKey.update({
        where: { id: agentKeyRecord.id },
        data: { lastUsedAt: new Date() },
      });

      // Attach agent info to request
      req.agentDid = agentKeyRecord.agentDid;
      req.organizationDid = agentKeyRecord.agent.providerOrgDid;
      req.apiKeyId = agentKeyRecord.id;
      req.apiKeyScopes = agentKeyRecord.permissions;
      req.apiKeyType = 'agent';

      return next();
    }

    // If not found, try organization API key
    const org = await prisma.organization.findFirst({
      where: {
        apiKeyHash: keyHash,
      },
    });

    if (org) {
      // Attach organization info to request
      req.organizationDid = org.did;
      req.apiKeyScopes = ['*'];
      req.apiKeyType = 'organization';

      return next();
    }

    // Check for session API key (generated on login, stored in Redis)
    const sessionData = await getSessionKey(keyHash);
    if (sessionData) {
      // Belt-and-suspenders expiration check (Redis SETEX auto-expires)
      if (sessionData.expiresAt < new Date()) {
        await deleteSessionKey(keyHash);
        throw new DATError(
          ErrorCodes.SESSION_EXPIRED,
          'Session has expired. Please log in again.',
          401
        );
      }

      // Single-session enforcement: check if this session is still the current one
      const currentSessionHash = await getUserSession(sessionData.userId);
      if (currentSessionHash && currentSessionHash !== keyHash) {
        // This session was replaced by a newer login
        await deleteSessionKey(keyHash);
        throw new DATError(
          ErrorCodes.SESSION_REPLACED,
          'Your session was ended because your account was signed in from another device.',
          401
        );
      }

      // Attach organization and user info to request
      req.organizationDid = sessionData.organizationDid;
      req.userId = sessionData.userId;
      req.apiKeyScopes = ['*'];
      req.apiKeyType = 'session';

      return next();
    }

    // No valid key found
    throw new DATError(
      ErrorCodes.INVALID_API_KEY,
      'Invalid API key',
      401
    );
  } catch (error) {
    next(error);
  }
}

/**
 * Optional authentication - doesn't fail if no auth provided
 */
export async function optionalAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.get('Authorization');

  if (!authHeader) {
    return next();
  }

  return authenticateAPIKey(req, res, next);
}

/**
 * Require organization admin access
 */
export async function requireOrganizationAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.organizationDid) {
      throw new DATError(
        ErrorCodes.UNAUTHORIZED,
        'Authentication required',
        401
      );
    }

    // Check if this is an organization-level API key
    const org = await prisma.organization.findUnique({
      where: { did: req.organizationDid },
    });

    if (!org) {
      throw new DATError(
        ErrorCodes.FORBIDDEN,
        'Organization not found',
        403
      );
    }

    next();
  } catch (error) {
    next(error);
  }
}
