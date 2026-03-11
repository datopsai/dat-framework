// ============================================================================
// DAT Org Webhook Service - User Audit Service (Read-Only)
// Query interface for user action audit logs.
// Writes happen in identity service; this service only reads.
// ============================================================================

import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// User Audit Service (Query Only)
// ============================================================================

class UserAuditService {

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
}

export const userAuditService = new UserAuditService();
