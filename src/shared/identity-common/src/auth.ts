// ============================================================================
// Shared Authentication Middleware for identity-derived services
// Uses dependency injection for Prisma client and session storage
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { hashAPIKey } from '@dat/crypto';
import * as crypto from 'crypto';
import { DATError, ErrorCodes } from './errors.js';

// ============================================================================
// Extend Express Request type
// ============================================================================

declare global {
  namespace Express {
    interface Request {
      agentDid?: string;
      organizationDid?: string;
      apiKeyId?: string;
      userId?: string;
      userRole?: string;
      apiKeyScopes?: string[];
      apiKeyType?: 'agent' | 'organization' | 'session' | 'org_api_key';
      permissions?: string[];
    }
  }
}

// ============================================================================
// Session Storage Interface (injectable)
// ============================================================================

export interface SessionKeyData {
  organizationDid: string;
  userId: string;
  expiresAt: Date;
  role?: string;
  permissions?: string[];
  approvalRoles?: string[];
}

export interface SessionStorage {
  getSessionKey(keyHash: string): Promise<SessionKeyData | null>;
  deleteSessionKey(keyHash: string): Promise<void>;
  getUserSession(userId: string): Promise<string | null>;
}

// ============================================================================
// Prisma-like interface for auth (injectable)
// ============================================================================

export interface AuthPrismaClient {
  agentAPIKey: {
    findFirst(args: any): Promise<any>;
    update(args: any): Promise<any>;
  };
  organization: {
    findFirst(args: any): Promise<any>;
    findUnique(args: any): Promise<any>;
  };
  orgApiKey?: {
    findFirst(args: any): Promise<any>;
    update(args: any): Promise<any>;
  };
  customRole?: {
    findUnique(args: any): Promise<any>;
  };
}

// ============================================================================
// CSRF Protection
// ============================================================================

const csrfTokens = new Map<string, { token: string; expiresAt: Date }>();
const CSRF_TOKEN_EXPIRY_MS = 60 * 60 * 1000;

export function generateCSRFToken(sessionId: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + CSRF_TOKEN_EXPIRY_MS);
  csrfTokens.set(sessionId, { token, expiresAt });
  cleanupExpiredCSRFTokens();
  return token;
}

export function verifyCSRFToken(sessionId: string, token: string): boolean {
  const stored = csrfTokens.get(sessionId);
  if (!stored) return false;
  if (stored.expiresAt < new Date()) {
    csrfTokens.delete(sessionId);
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(stored.token), Buffer.from(token));
  } catch {
    return false;
  }
}

function cleanupExpiredCSRFTokens(): void {
  const now = new Date();
  for (const [sessionId, data] of csrfTokens.entries()) {
    if (data.expiresAt < now) {
      csrfTokens.delete(sessionId);
    }
  }
}

export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) return next();

  const authHeader = req.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer dat_')) return next();

  const csrfToken = req.get('X-CSRF-Token') || req.body?._csrf;
  const sessionId = req.cookies?.sessionId || req.get('X-Session-ID');

  if (!sessionId) return next();

  if (!csrfToken) {
    throw new DATError(ErrorCodes.FORBIDDEN, 'CSRF token missing', 403);
  }

  if (!verifyCSRFToken(sessionId, csrfToken)) {
    throw new DATError(ErrorCodes.FORBIDDEN, 'Invalid or expired CSRF token', 403);
  }

  next();
}

// ============================================================================
// Auth Middleware Factory
// ============================================================================

export function createAuthenticateAPIKey(
  prisma: AuthPrismaClient,
  sessionStorage: SessionStorage
) {
  return async function authenticateAPIKey(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      let apiKey: string | undefined;

      const cookieKey = req.cookies?.dat_api_key;
      if (cookieKey && typeof cookieKey === 'string' && cookieKey.startsWith('dat_')) {
        apiKey = cookieKey;
      }

      if (!apiKey) {
        const authHeader = req.get('Authorization');
        if (authHeader && authHeader.startsWith('Bearer ')) {
          apiKey = authHeader.substring(7);
        }
      }

      if (!apiKey) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Missing authentication', 401);
      }

      if (!apiKey.startsWith('dat_')) {
        throw new DATError(ErrorCodes.INVALID_API_KEY, 'Invalid API key format', 401);
      }

      const keyHash = hashAPIKey(apiKey);

      // Try agent API key
      const agentKeyRecord = await prisma.agentAPIKey.findFirst({
        where: { keyHash, revoked: false },
        include: { agent: true },
      });

      if (agentKeyRecord) {
        if (agentKeyRecord.expiresAt && agentKeyRecord.expiresAt < new Date()) {
          throw new DATError(ErrorCodes.API_KEY_EXPIRED, 'API key has expired', 401);
        }

        await prisma.agentAPIKey.update({
          where: { id: agentKeyRecord.id },
          data: { lastUsedAt: new Date() },
        });

        req.agentDid = agentKeyRecord.agentDid;
        req.organizationDid = agentKeyRecord.agent.providerOrgDid;
        req.apiKeyId = agentKeyRecord.id;
        req.apiKeyScopes = agentKeyRecord.permissions;
        req.apiKeyType = 'agent';
        return next();
      }

      // Try org-scoped API key (new OrgApiKey model)
      if (prisma.orgApiKey) {
        const orgKey = await prisma.orgApiKey.findFirst({
          where: { keyHash, revoked: false },
        });

        if (orgKey) {
          if (orgKey.expiresAt && orgKey.expiresAt < new Date()) {
            throw new DATError(ErrorCodes.API_KEY_EXPIRED, 'API key has expired', 401);
          }

          await prisma.orgApiKey.update({
            where: { id: orgKey.id },
            data: { lastUsedAt: new Date() },
          });

          req.organizationDid = orgKey.organizationDid;
          req.apiKeyScopes = orgKey.permissions;
          req.permissions = orgKey.permissions;
          req.apiKeyType = 'org_api_key';
          return next();
        }
      }

      // Try legacy organization API key (single key per org)
      const org = await prisma.organization.findFirst({
        where: { apiKeyHash: keyHash },
      });

      if (org) {
        req.organizationDid = org.did;
        req.apiKeyScopes = ['*'];
        req.permissions = ['*'];
        req.apiKeyType = 'organization';
        return next();
      }

      // Try session API key
      const sessionData = await sessionStorage.getSessionKey(keyHash);
      if (sessionData) {
        if (sessionData.expiresAt < new Date()) {
          await sessionStorage.deleteSessionKey(keyHash);
          throw new DATError(ErrorCodes.SESSION_EXPIRED, 'Session has expired. Please log in again.', 401);
        }

        const currentSessionHash = await sessionStorage.getUserSession(sessionData.userId);
        if (currentSessionHash && currentSessionHash !== keyHash) {
          await sessionStorage.deleteSessionKey(keyHash);
          throw new DATError(
            ErrorCodes.SESSION_REPLACED,
            'Your session was ended because your account was signed in from another device.',
            401
          );
        }

        req.organizationDid = sessionData.organizationDid;
        req.userId = sessionData.userId;
        req.userRole = sessionData.role || 'member';
        req.permissions = sessionData.permissions || [];
        req.apiKeyScopes = ['*'];
        req.apiKeyType = 'session';
        return next();
      }

      throw new DATError(ErrorCodes.INVALID_API_KEY, 'Invalid API key', 401);
    } catch (error) {
      next(error);
    }
  };
}

// ============================================================================
// Optional Auth
// ============================================================================

export function createOptionalAuth(authenticateAPIKey: Function) {
  return async function optionalAuth(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const authHeader = req.get('Authorization');
    if (!authHeader) return next();
    return authenticateAPIKey(req, res, next);
  };
}

// ============================================================================
// Organization Admin Check
// ============================================================================

// ============================================================================
// Role-Based Access Control — Hierarchical role check
// ============================================================================

const ROLE_HIERARCHY: Record<string, number> = { viewer: 1, member: 2, admin: 3 };

export function createRequireRole(minRole: 'viewer' | 'member' | 'admin') {
  const minLevel = ROLE_HIERARCHY[minRole] || 0;

  return function requireRole(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    // API key auth (agent/org keys) bypasses role check — they use scopes
    if (req.apiKeyType === 'agent' || req.apiKeyType === 'organization') {
      return next();
    }

    // Session auth — check role set by authenticateAPIKey
    const userRole = req.userRole || 'viewer';
    const userLevel = ROLE_HIERARCHY[userRole] || 0;

    if (userLevel < minLevel) {
      throw new DATError(ErrorCodes.FORBIDDEN, 'Insufficient permissions for this action', 403);
    }
    next();
  };
}

// ============================================================================
// Organization Admin Check
// ============================================================================

export function createRequireOrganizationAdmin(prisma: AuthPrismaClient) {
  return async function requireOrganizationAdmin(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.organizationDid) {
        throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
      }

      const org = await prisma.organization.findUnique({
        where: { did: req.organizationDid },
      });

      if (!org) {
        throw new DATError(ErrorCodes.FORBIDDEN, 'Organization not found', 403);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
