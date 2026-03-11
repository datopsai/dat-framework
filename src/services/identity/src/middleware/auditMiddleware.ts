// ============================================================================
// User Action Audit Middleware
// Captures every API request with user context — fire-and-forget logging.
// Uses res.on('finish') to read req.userId after auth middleware runs.
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { userAuditService } from '../services/userAuditService.js';
import { getClientIP } from './security.js';
import { sanitizeObject } from './requestLogger.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// In-Memory User → Org Cache (5-min TTL, low cardinality, same-process)
// ============================================================================

interface UserOrgCacheEntry {
  orgId?: string;
  email?: string;
  expiresAt: number;
}

const userOrgCache = new Map<string, UserOrgCacheEntry>();
const USER_ORG_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// Periodic cleanup to prevent memory leaks (every 10 minutes)
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of userOrgCache) {
    if (entry.expiresAt <= now) {
      userOrgCache.delete(key);
    }
  }
}, 10 * 60 * 1000);

async function resolveUserOrg(userId: string): Promise<{ orgId?: string; email?: string }> {
  const cached = userOrgCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return { orgId: cached.orgId, email: cached.email };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, organizationId: true },
    });

    const result = {
      orgId: user?.organizationId || undefined,
      email: user?.email || undefined,
    };

    userOrgCache.set(userId, {
      ...result,
      expiresAt: Date.now() + USER_ORG_CACHE_TTL,
    });

    return result;
  } catch {
    return {};
  }
}

// ============================================================================
// Request Summary Builder (for write operations only)
// ============================================================================

function buildRequestSummary(method: string, body: any): string | undefined {
  // Only capture body for mutations
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return undefined;
  if (!body || typeof body !== 'object') return undefined;

  try {
    const sanitized = sanitizeObject(body);
    const summary = JSON.stringify(sanitized);
    return summary.length > 2048 ? summary.substring(0, 2048) : summary;
  } catch {
    return undefined;
  }
}

// ============================================================================
// Audit Middleware
// ============================================================================

export function auditMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Skip excluded paths/methods
  if (!userAuditService.shouldLog(req.method, req.path)) {
    return next();
  }

  const startTime = Date.now();

  // Capture body reference before streaming (Express 5 parses body before routes)
  const body = req.body;

  res.on('finish', () => {
    const responseTimeMs = Date.now() - startTime;

    // Fire-and-forget async IIFE — never blocks response
    (async () => {
      // req.userId is set by auth middleware INSIDE route handlers.
      // res.on('finish') fires AFTER the full request-response cycle,
      // so req.userId WILL be available here for authenticated routes.
      const userId = (req as any).userId || undefined;
      const organizationDid = (req as any).organizationDid || undefined;

      let orgId: string | undefined;
      let email: string | undefined;

      // Resolve org context for authenticated users
      if (userId) {
        const userOrg = await resolveUserOrg(userId);
        orgId = userOrg.orgId;
        email = userOrg.email;
      }

      userAuditService.logAction({
        userId,
        email,
        organizationId: orgId,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: res.statusCode,
        responseTimeMs,
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
        requestSummary: buildRequestSummary(req.method, body),
      });
    })().catch(() => {}); // Never throw from fire-and-forget
  });

  next();
}
