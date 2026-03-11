// ============================================================================
// Security Events API Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { authenticateAPIKey } from '../lib/auth.js';
import { securityEventService } from '../services/securityEvents.js';
import { prisma } from '../lib/prisma.js';
import { requireScopes, SCOPES } from '@dat/identity-common';

const router = Router();

// All routes require authentication
router.use(authenticateAPIKey);
router.use(requireScopes(SCOPES.SECURITY_READ));

// ============================================================================
// GET /events — Paginated list with filters
// ============================================================================

router.get('/events', async (req: Request, res: Response) => {
  try {
    const {
      eventType,
      severity,
      startDate,
      endDate,
      limit,
      offset,
    } = req.query;

    const filters: any = {};

    // Scope to current user's org
    if (req.userId) {
      filters.userId = req.userId;
    }

    if (eventType && typeof eventType === 'string') filters.eventType = eventType;
    if (severity && typeof severity === 'string') filters.severity = severity;
    if (startDate && typeof startDate === 'string') filters.startDate = new Date(startDate);
    if (endDate && typeof endDate === 'string') filters.endDate = new Date(endDate);
    if (limit) filters.limit = parseInt(limit as string, 10);
    if (offset) filters.offset = parseInt(offset as string, 10);

    const result = await securityEventService.getEvents(filters);

    res.json({
      success: true,
      data: {
        events: result.events,
        total: result.total,
        limit: filters.limit || 50,
        offset: filters.offset || 0,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch security events' },
    });
  }
});

// ============================================================================
// GET /events/summary — Counts by type for a period
// ============================================================================

router.get('/events/summary', async (req: Request, res: Response) => {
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

    const summary = await securityEventService.getSummary(organizationId, period);

    res.json({
      success: true,
      data: summary,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch security summary' },
    });
  }
});

// ============================================================================
// GET /events/recent — Last 10 critical/warning events
// ============================================================================

router.get('/events/recent', async (req: Request, res: Response) => {
  try {
    const filters: any = {
      limit: 10,
    };

    if (req.userId) {
      filters.userId = req.userId;
    }

    // Get both critical and warning events
    const [critical, warning] = await Promise.all([
      securityEventService.getEvents({ ...filters, severity: 'critical' }),
      securityEventService.getEvents({ ...filters, severity: 'warning' }),
    ]);

    // Merge and sort by date
    const combined = [...critical.events, ...warning.events]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);

    res.json({
      success: true,
      data: {
        events: combined,
        total: combined.length,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: { message: 'Failed to fetch recent security events' },
    });
  }
});

export const securityEventRoutes = router;
