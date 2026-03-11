// ============================================================================
// User Audit Log API Routes (Read-Only)
// Query interface for user action audit logs.
// Writes happen in identity service; this service only reads.
// ============================================================================

import { Router, Request, Response } from 'express';
import { authenticateAPIKey } from '../lib/auth.js';
import { userAuditService } from '../services/userAuditService.js';
import { prisma } from '../lib/prisma.js';
import { requireScopes, SCOPES } from '@dat/identity-common';

const router = Router();

// All routes require authentication
router.use(authenticateAPIKey);
router.use(requireScopes(SCOPES.SECURITY_READ));

// ============================================================================
// GET /user-actions — Paginated list with filters (org-scoped)
// ============================================================================

router.get('/user-actions', async (req: Request, res: Response) => {
  try {
    const {
      actionCategory,
      method,
      userId,
      path,
      statusCode,
      startDate,
      endDate,
      limit,
      offset,
    } = req.query;

    // Resolve organization ID from current user's session
    let organizationId: string | undefined;
    if (req.userId) {
      const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { organizationId: true },
      });
      organizationId = user?.organizationId || undefined;
    }

    const filters: any = {};

    // Always scope to organization
    if (organizationId) filters.organizationId = organizationId;

    if (actionCategory && typeof actionCategory === 'string') filters.actionCategory = actionCategory;
    if (method && typeof method === 'string') filters.method = method;
    if (userId && typeof userId === 'string') filters.userId = userId;
    if (path && typeof path === 'string') filters.path = path;
    if (statusCode && typeof statusCode === 'string') filters.statusCode = parseInt(statusCode, 10);
    if (startDate && typeof startDate === 'string') filters.startDate = new Date(startDate);
    if (endDate && typeof endDate === 'string') filters.endDate = new Date(endDate);
    if (limit) filters.limit = parseInt(limit as string, 10);
    if (offset) filters.offset = parseInt(offset as string, 10);

    const result = await userAuditService.getLogs(filters);

    res.json({
      success: true,
      data: {
        logs: result.logs,
        total: result.total,
        limit: filters.limit || 50,
        offset: filters.offset || 0,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch user audit logs' },
    });
  }
});

// ============================================================================
// GET /user-actions/summary — Counts by category + method for period
// ============================================================================

router.get('/user-actions/summary', async (req: Request, res: Response) => {
  try {
    const period = (req.query.period as string) || '24h';

    if (!['24h', '7d', '30d'].includes(period)) {
      return res.status(400).json({
        success: false,
        error: { message: 'Invalid period. Use 24h, 7d, or 30d.' },
      });
    }

    // Get org ID from user context
    let organizationId: string | undefined;
    if (req.userId) {
      const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { organizationId: true },
      });
      organizationId = user?.organizationId || undefined;
    }

    const summary = await userAuditService.getSummary(organizationId, period);

    res.json({
      success: true,
      data: summary,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch user audit summary' },
    });
  }
});

export const userAuditLogRoutes = router;
