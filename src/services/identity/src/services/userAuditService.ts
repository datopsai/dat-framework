// ============================================================================
// DAT Identity Service - User Audit Service
// Captures, persists, and forwards user action audit logs.
// Fire-and-forget — never block request handling.
// ============================================================================

import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Types
// ============================================================================

export type ActionCategory =
  | 'auth'      // login, logout, signup, me, session
  | 'team'      // invite, remove, role change, approval roles
  | 'settings'  // preferences, llm-config
  | '2fa'       // TOTP enable/disable/verify
  | 'saml'      // SSO configuration
  | 'scim';     // SCIM provisioning

export interface UserAuditData {
  userId?: string;
  email?: string;
  organizationId?: string;
  method: string;
  path: string;
  normalizedPath?: string;
  actionCategory?: ActionCategory;
  statusCode: number;
  responseTimeMs: number;
  ipAddress?: string;
  userAgent?: string;
  requestSummary?: string;
  details?: Record<string, unknown>;
}

// ============================================================================
// Path → Category Mapping
// ============================================================================

const PATH_CATEGORY_MAP: Array<[RegExp, ActionCategory]> = [
  [/^\/api\/v1\/auth\/2fa/, '2fa'],
  [/^\/api\/v1\/auth\/saml/, 'saml'],
  [/^\/api\/v1\/auth\/scim/, 'scim'],
  [/^\/api\/v1\/scim/, 'scim'],
  [/^\/api\/v1\/auth\/team/, 'team'],
  [/^\/api\/v1\/auth\/llm-config/, 'settings'],
  [/^\/api\/v1\/auth\/preferences/, 'settings'],
  [/^\/api\/v1\/auth/, 'auth'],
];

function deriveActionCategory(path: string): ActionCategory {
  for (const [pattern, category] of PATH_CATEGORY_MAP) {
    if (pattern.test(path)) return category;
  }
  return 'auth'; // fallback
}

// ============================================================================
// Path Normalization (replace UUIDs, DIDs with placeholders for aggregation)
// ============================================================================

function normalizePath(path: string): string {
  return path
    .replace(/\/did:dat:[^/]+/g, '/:did')
    .replace(/\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/g, '/:id')
    .replace(/\/[a-f0-9]{24,}/g, '/:id');
}

// ============================================================================
// Excluded Paths & Methods
// ============================================================================

const EXCLUDED_PATHS = new Set([
  '/health',
  '/health/ready',
  '/health/live',
  '/metrics',
]);

const EXCLUDED_METHODS = new Set(['OPTIONS', 'HEAD']);

// ============================================================================
// User Audit Service
// ============================================================================

class UserAuditService {

  /**
   * Log a user action — persist to DB, forward to SIEM.
   * Designed to be called fire-and-forget (don't await in middleware).
   */
  async logAction(data: UserAuditData): Promise<void> {
    try {
      const actionCategory = data.actionCategory || deriveActionCategory(data.path);
      const normalizedPathVal = data.normalizedPath || normalizePath(data.path);

      await prisma.userAuditLog.create({
        data: {
          userId: data.userId,
          email: data.email,
          organizationId: data.organizationId,
          method: data.method.toUpperCase(),
          path: data.path,
          normalizedPath: normalizedPathVal,
          actionCategory,
          statusCode: data.statusCode,
          responseTimeMs: data.responseTimeMs,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent ? data.userAgent.substring(0, 512) : undefined,
          requestSummary: data.requestSummary
            ? data.requestSummary.substring(0, 2048)
            : undefined,
          details: data.details as any,
        },
      });

      // Forward to SIEM (fire-and-forget)
      this.forwardToSiem(data, actionCategory).catch(() => {});
    } catch (error) {
      logger.error('Failed to log user audit action', {
        method: data.method,
        path: data.path,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  /**
   * Check if a request should be logged.
   */
  shouldLog(method: string, path: string): boolean {
    if (EXCLUDED_METHODS.has(method.toUpperCase())) return false;
    // Check exact match and prefix match for health paths
    if (EXCLUDED_PATHS.has(path)) return false;
    if (path.startsWith('/health')) return false;
    return true;
  }

  /**
   * Query audit logs with filters and pagination.
   */
  async getLogs(filters: {
    userId?: string;
    organizationId?: string;
    actionCategory?: string;
    method?: string;
    path?: string;
    statusCode?: number;
    startDate?: Date;
    endDate?: Date;
    limit?: number;
    offset?: number;
  }): Promise<{ logs: any[]; total: number }> {
    const where: any = {};

    if (filters.userId) where.userId = filters.userId;
    if (filters.organizationId) where.organizationId = filters.organizationId;
    if (filters.actionCategory) where.actionCategory = filters.actionCategory;
    if (filters.method) where.method = filters.method.toUpperCase();
    if (filters.path) where.normalizedPath = { contains: filters.path };
    if (filters.statusCode) where.statusCode = filters.statusCode;
    if (filters.startDate || filters.endDate) {
      where.createdAt = {};
      if (filters.startDate) where.createdAt.gte = filters.startDate;
      if (filters.endDate) where.createdAt.lte = filters.endDate;
    }

    const limit = Math.min(filters.limit || 50, 200);
    const offset = filters.offset || 0;

    const [logs, total] = await Promise.all([
      prisma.userAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.userAuditLog.count({ where }),
    ]);

    return { logs, total };
  }

  /**
   * Get summary counts for a time period, scoped to an organization.
   */
  async getSummary(organizationId: string | undefined, period: string): Promise<{
    period: string;
    byCategory: Record<string, number>;
    byMethod: Record<string, number>;
    totalActions: number;
    uniqueUsers: number;
  }> {
    const periodMs = period === '7d' ? 7 * 24 * 60 * 60 * 1000
      : period === '30d' ? 30 * 24 * 60 * 60 * 1000
      : 24 * 60 * 60 * 1000;

    const since = new Date(Date.now() - periodMs);

    const where: any = {
      createdAt: { gte: since },
    };

    if (organizationId) {
      where.organizationId = organizationId;
    }

    const logs = await prisma.userAuditLog.findMany({
      where,
      select: { actionCategory: true, method: true, userId: true },
    });

    const byCategory: Record<string, number> = {};
    const byMethod: Record<string, number> = {};
    const uniqueUserIds = new Set<string>();

    for (const log of logs) {
      byCategory[log.actionCategory] = (byCategory[log.actionCategory] || 0) + 1;
      byMethod[log.method] = (byMethod[log.method] || 0) + 1;
      if (log.userId) uniqueUserIds.add(log.userId);
    }

    return {
      period,
      byCategory,
      byMethod,
      totalActions: logs.length,
      uniqueUsers: uniqueUserIds.size,
    };
  }

  /**
   * Delete audit logs older than retentionDays.
   */
  async cleanupOldLogs(retentionDays: number = 90): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const result = await prisma.userAuditLog.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return result.count;
  }

  /**
   * Forward audit action to SIEM via org-webhook service.
   * Fire-and-forget — never blocks the caller.
   */
  private async forwardToSiem(data: UserAuditData, actionCategory: string): Promise<void> {
    const orgWebhookUrl = process.env.ORG_WEBHOOK_URL;
    const adminSecret = process.env.REPUTATION_ADMIN_SECRET;
    if (!orgWebhookUrl || !adminSecret) return;

    // Resolve org DID for routing
    let orgDid: string | undefined;
    if (data.userId) {
      try {
        const user = await prisma.user.findUnique({
          where: { id: data.userId },
          select: { organization: { select: { did: true } } },
        });
        orgDid = user?.organization?.did;
      } catch {
        return;
      }
    }

    if (!orgDid) return;

    try {
      await fetch(`${orgWebhookUrl}/api/v1/siem/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': adminSecret,
        },
        body: JSON.stringify({
          orgDid,
          eventCategory: 'user_action',
          eventType: `${data.method.toLowerCase()}_${actionCategory}`,
          data: {
            userId: data.userId,
            email: data.email,
            method: data.method,
            path: data.path,
            statusCode: data.statusCode,
            responseTimeMs: data.responseTimeMs,
            ipAddress: data.ipAddress,
            requestSummary: data.requestSummary,
          },
        }),
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // Best effort
    }
  }
}

export const userAuditService = new UserAuditService();
