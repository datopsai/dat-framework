// ============================================================================
// Usage Stats Routes
// API Request counting and usage metrics
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
import { logger } from '../index.js';

const router = Router();

// ============================================================================
// Internal service authentication middleware
// ============================================================================

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

function requireInternalAuth(req: Request, res: Response, next: NextFunction): void {
  if (!ADMIN_SECRET) {
    logger.warn('REPUTATION_ADMIN_SECRET not configured — rejecting usage request');
    res.status(503).json({ success: false, error: 'Service not configured for authenticated access' });
    return;
  }

  const provided = req.headers['x-admin-secret'] as string | undefined;
  if (!provided) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  try {
    const expected = Buffer.from(ADMIN_SECRET, 'utf8');
    const actual = Buffer.from(provided, 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
  } catch {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  next();
}
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

// ============================================================================
// Helper: Get all agent DIDs for an organization
// ============================================================================

async function getOrgAgentDids(orgDid: string): Promise<string[]> {
  // Try to get from Redis cache first
  const cachedAgents = await redis.get(`org:agents:${orgDid}`);
  if (cachedAgents) {
    return JSON.parse(cachedAgents);
  }

  // Query agent-registry service (agents moved from identity-service after decomposition)
  try {
    const agentRegistryUrl = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
    const response = await fetch(`${agentRegistryUrl}/api/v1/agents?orgDid=${orgDid}&limit=1000`);
    const data = await response.json() as { data?: { agents?: Array<{ did: string }> } };

    if (data.data?.agents) {
      const agentDids = data.data.agents.map((a) => a.did);
      // Cache for 5 minutes
      await redis.setex(`org:agents:${orgDid}`, 300, JSON.stringify(agentDids));
      return agentDids;
    }
  } catch (error) {
    logger.error('Failed to fetch agents from agent-registry service', { error, orgDid });
  }

  return [];
}

// ============================================================================
// GET /api/v1/usage/stats - Get usage statistics
// ============================================================================

router.get('/stats', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { orgDid, agentDid, period = 'month' } = req.query;

    // Get current month boundaries
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);

    let totalApiRequests = 0;
    let totalAuthorizations = 0;
    let totalAuditEvents = 0;
    let successfulRequests = 0;

    // Determine which agents to count
    let agentDids: string[] = [];

    if (agentDid) {
      agentDids = [agentDid as string];
    } else if (orgDid) {
      agentDids = await getOrgAgentDids(orgDid as string);
    }

    // Count events for each agent
    for (const did of agentDids) {
      // Get all events for this agent from Redis
      const events = await redis.lrange(`events:${did}`, 0, -1);

      for (const eventStr of events) {
        try {
          const event = JSON.parse(eventStr);
          const eventTime = new Date(event.timestamp);

          // Only count events from current month
          if (eventTime >= monthStart && eventTime <= monthEnd) {
            totalApiRequests++;
            totalAuditEvents++;

            if (event.result?.status === 'success') {
              successfulRequests++;
            }

            // Count authorizations (tool_call, transaction, data_access)
            if (['tool_call', 'transaction', 'data_access'].includes(event.action?.type)) {
              totalAuthorizations++;
            }
          }
        } catch (e) {
          // Skip malformed events
        }
      }
    }

    // Also count from Redis usage counters (incremented by services via POST /increment)
    // Check both org-scoped and global counters
    const monthKey = now.toISOString().slice(0, 7);
    if (orgDid) {
      const orgApiRequests = await redis.get(`usage:api_requests:${orgDid}:${monthKey}`);
      const orgAuthorizations = await redis.get(`usage:authorizations:${orgDid}:${monthKey}`);
      const orgAuditEvents = await redis.get(`usage:audit_events:${orgDid}:${monthKey}`);

      if (orgApiRequests) totalApiRequests += parseInt(orgApiRequests);
      if (orgAuthorizations) totalAuthorizations += parseInt(orgAuthorizations);
      if (orgAuditEvents) totalAuditEvents += parseInt(orgAuditEvents);
    }

    // Include global (non-org-scoped) counters — single-tenant deployment
    const globalApiRequests = await redis.get(`usage:api_requests:${monthKey}`);
    const globalAuthorizations = await redis.get(`usage:authorizations:${monthKey}`);
    const globalAuditEvents = await redis.get(`usage:audit_events:${monthKey}`);

    if (globalApiRequests) totalApiRequests += parseInt(globalApiRequests);
    if (globalAuthorizations) totalAuthorizations += parseInt(globalAuthorizations);
    if (globalAuditEvents) totalAuditEvents += parseInt(globalAuditEvents);

    // Define limits (these could be fetched from subscription/billing service)
    const limits = {
      apiRequests: 100000,
      authorizations: 50000,
      auditEvents: null, // unlimited
    };

    res.json({
      success: true,
      data: {
        apiRequests: {
          used: totalApiRequests,
          limit: limits.apiRequests,
          percentage: (totalApiRequests / limits.apiRequests) * 100,
        },
        authorizations: {
          used: totalAuthorizations,
          limit: limits.authorizations,
          percentage: (totalAuthorizations / limits.authorizations) * 100,
        },
        auditEvents: {
          used: totalAuditEvents,
          limit: limits.auditEvents,
          percentage: null,
        },
        successRate: totalApiRequests > 0 ? (successfulRequests / totalApiRequests) * 100 : 0,
        period: now.toISOString().slice(0, 7), // YYYY-MM
        periodStart: monthStart.toISOString(),
        periodEnd: monthEnd.toISOString(),
        agentsTracked: agentDids.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// POST /api/v1/usage/increment - Increment usage counters
// ============================================================================

router.post('/increment', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { type, count = 1, orgDid } = req.body;
    const now = new Date();
    const monthKey = now.toISOString().slice(0, 7);
    const dayKey = now.toISOString().slice(0, 10); // YYYY-MM-DD

    if (!['api_requests', 'authorizations', 'audit_events'].includes(type)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid usage type. Must be: api_requests, authorizations, or audit_events',
      });
    }

    // Increment org-scoped monthly counter if orgDid provided
    const orgScope = orgDid ? `${orgDid}:` : '';
    const monthlyKeyName = `usage:${type}:${orgScope}${monthKey}`;
    const newValue = await redis.incrby(monthlyKeyName, count);
    await redis.expire(monthlyKeyName, 86400 * 90);

    // Increment org-scoped daily counter
    const dailyKeyName = `usage:daily:${type}:${orgScope}${dayKey}`;
    await redis.incrby(dailyKeyName, count);
    await redis.expire(dailyKeyName, 86400 * 30); // Keep daily data for 30 days

    res.json({
      success: true,
      data: {
        type,
        count: newValue,
        month: monthKey,
        day: dayKey,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /api/v1/usage/history - Get usage history (monthly)
// ============================================================================

router.get('/history', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { months = 6 } = req.query;
    const numMonths = Math.min(parseInt(months as string) || 6, 12);

    const history: any[] = [];
    const now = new Date();

    for (let i = 0; i < numMonths; i++) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = date.toISOString().slice(0, 7);

      const apiRequests = await redis.get(`usage:api_requests:${monthKey}`) || '0';
      const authorizations = await redis.get(`usage:authorizations:${monthKey}`) || '0';
      const auditEvents = await redis.get(`usage:audit_events:${monthKey}`) || '0';

      history.push({
        month: monthKey,
        apiRequests: parseInt(apiRequests),
        authorizations: parseInt(authorizations),
        auditEvents: parseInt(auditEvents),
      });
    }

    res.json({
      success: true,
      data: {
        history: history.reverse(), // Oldest first
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /api/v1/usage/daily - Get daily usage history
// ============================================================================

router.get('/daily', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { days = 7 } = req.query;
    const numDays = Math.min(parseInt(days as string) || 7, 30);

    const history: any[] = [];
    const now = new Date();

    for (let i = numDays - 1; i >= 0; i--) {
      const date = new Date(now);
      date.setDate(date.getDate() - i);
      const dayKey = date.toISOString().slice(0, 10); // YYYY-MM-DD

      const apiRequests = await redis.get(`usage:daily:api_requests:${dayKey}`) || '0';
      const authorizations = await redis.get(`usage:daily:authorizations:${dayKey}`) || '0';
      const auditEvents = await redis.get(`usage:daily:audit_events:${dayKey}`) || '0';

      history.push({
        date: dayKey,
        dayOfWeek: date.toLocaleDateString('en-US', { weekday: 'short' }),
        apiRequests: parseInt(apiRequests),
        authorizations: parseInt(authorizations),
        auditEvents: parseInt(auditEvents),
        total: parseInt(apiRequests) + parseInt(authorizations) + parseInt(auditEvents),
      });
    }

    res.json({
      success: true,
      data: {
        history,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/usage/cleanup - Clean all usage data (admin only)
router.post('/cleanup', requireInternalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

    // Get all usage-related keys
    const usageKeys = await redis.keys('usage:*');
    const eventKeys = await redis.keys('events:*');
    const anomalyKeys = await redis.keys('dat:anomaly:*');
    const modelKeys = await redis.keys('dat:models:*');
    const alertKeys = await redis.keys('alerts:*');
    const reputationKeys = await redis.keys('reputation:*');

    const allKeys = [...usageKeys, ...eventKeys, ...anomalyKeys, ...modelKeys, ...alertKeys, ...reputationKeys];

    let deletedCount = 0;
    if (allKeys.length > 0) {
      deletedCount = await redis.del(...allKeys);
    }

    await redis.quit();

    res.json({
      success: true,
      data: {
        message: 'All usage and event data has been cleaned',
        keysDeleted: deletedCount,
        categories: {
          usage: usageKeys.length,
          events: eventKeys.length,
          anomaly: anomalyKeys.length,
          models: modelKeys.length,
          alerts: alertKeys.length,
          reputation: reputationKeys.length,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as usageRoutes };
