// ============================================================================
// Monitoring Job Routes — CRUD + Manual Trigger
// Mounted at /api/v1/agent/monitors
// Same auth pattern as tasks.ts — requireAuthWithUser()
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { requireAuthWithUser } from '../middleware/auth';
import { executeCheck } from '../services/monitoringChecks';
import { DATFrameworkAgent } from '../services/datAgentIdentity';

const router = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const VALID_EMAIL_PROVIDERS = ['microsoft', 'google', 'imap'];

const createMonitorSchema = z.object({
  name: z.string().min(1).max(200),
  type: z.enum(['health_check', 'web_scrape', 'api_poll', 'email_check']),
  target: z.string().min(1),
  intervalMinutes: z.number().int().min(1).max(1440).optional().default(60), // 1 min to 24 hours
  conditions: z.record(z.unknown()).optional(),
  enabled: z.boolean().optional().default(true),
  maxConsecutiveAlerts: z.number().int().min(1).max(100).optional().default(5),
}).superRefine((data, ctx) => {
  // URL-based types require valid URL target
  if (['health_check', 'web_scrape', 'api_poll'].includes(data.type)) {
    try {
      new URL(data.target);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Target must be a valid URL for this check type',
        path: ['target'],
      });
    }
  }
  // email_check requires valid provider name
  if (data.type === 'email_check') {
    if (!VALID_EMAIL_PROVIDERS.includes(data.target)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Target must be a provider name: ${VALID_EMAIL_PROVIDERS.join(', ')}`,
        path: ['target'],
      });
    }
  }
});

const updateMonitorSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  type: z.enum(['health_check', 'web_scrape', 'api_poll', 'email_check']).optional(),
  target: z.string().min(1).optional(),
  intervalMinutes: z.number().int().min(1).max(1440).optional(),
  conditions: z.record(z.unknown()).nullable().optional(),
  enabled: z.boolean().optional(),
  maxConsecutiveAlerts: z.number().int().min(1).max(100).optional(),
});

const listMonitorsSchema = z.object({
  type: z.string().optional(),
  enabled: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

// ============================================================================
// POST / — Create monitoring job
// ============================================================================

router.post('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Viewers cannot create monitors
    if (auth.role === 'viewer') {
      res.status(403).json({
        success: false,
        error: 'Members and admins can create monitors. Viewers have read-only access.',
      });
      return;
    }

    const parsed = createMonitorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { name, type, target, intervalMinutes, conditions, enabled, maxConsecutiveAlerts } = parsed.data;

    // Get agent DID for this monitor
    const agent = DATFrameworkAgent.getInstance();
    const agentDid = agent.isReady() ? agent.getDID() : '';
    const organizationDid = auth.organizationDid || '';

    // Set nextRunAt to now + interval (first check happens at next cycle)
    const nextRunAt = new Date(Date.now() + intervalMinutes * 60 * 1000);

    const monitor = await prisma.monitoringJob.create({
      data: {
        name,
        type,
        target,
        intervalMinutes,
        conditions: conditions ? (conditions as any) : undefined,
        enabled,
        maxConsecutiveAlerts,
        createdBy: auth.userId,
        organizationDid,
        agentDid,
        nextRunAt,
      },
    });

    logger.info('Monitoring job created', { id: monitor.id, name, type, target, intervalMinutes });

    res.status(201).json({
      success: true,
      data: formatMonitor(monitor),
    });
  } catch (error: any) {
    logger.error('Create monitor error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to create monitoring job' });
  }
});

// ============================================================================
// GET / — List monitoring jobs (scoped to user; admin sees all)
// ============================================================================

router.get('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const parsed = listMonitorsSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid query parameters',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { type, enabled, limit = 50, offset = 0 } = parsed.data;

    // Build filter
    const where: any = {};
    if (!auth.isAdmin) {
      where.createdBy = auth.userId;
    }
    if (type) where.type = type;
    if (enabled !== undefined) where.enabled = enabled === 'true';

    const [monitors, total] = await Promise.all([
      prisma.monitoringJob.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.monitoringJob.count({ where }),
    ]);

    res.json({
      success: true,
      data: monitors.map(formatMonitor),
      total,
    });
  } catch (error: any) {
    logger.error('List monitors error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to list monitoring jobs' });
  }
});

// ============================================================================
// GET /:id — Get monitoring job details (ownership check)
// ============================================================================

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const monitor = await prisma.monitoringJob.findUnique({
      where: { id: req.params.id },
    });

    if (!monitor) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    // Ownership check
    if (!auth.isAdmin && monitor.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    res.json({
      success: true,
      data: formatMonitor(monitor),
    });
  } catch (error: any) {
    logger.error('Get monitor error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to get monitoring job' });
  }
});

// ============================================================================
// PUT /:id — Update monitoring job (ownership check)
// ============================================================================

router.put('/:id', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Viewers cannot update monitors
    if (auth.role === 'viewer') {
      res.status(403).json({
        success: false,
        error: 'Members and admins can update monitors. Viewers have read-only access.',
      });
      return;
    }

    const parsed = updateMonitorSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const monitor = await prisma.monitoringJob.findUnique({
      where: { id: req.params.id },
    });

    if (!monitor) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    // Ownership check
    if (!auth.isAdmin && monitor.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    // Build update data
    const updateData: any = {};
    if (parsed.data.name !== undefined) updateData.name = parsed.data.name;
    if (parsed.data.type !== undefined) updateData.type = parsed.data.type;
    if (parsed.data.target !== undefined) updateData.target = parsed.data.target;
    if (parsed.data.intervalMinutes !== undefined) {
      updateData.intervalMinutes = parsed.data.intervalMinutes;
      // Recalculate nextRunAt when interval changes
      updateData.nextRunAt = new Date(Date.now() + parsed.data.intervalMinutes * 60 * 1000);
    }
    if (parsed.data.conditions !== undefined) updateData.conditions = parsed.data.conditions as any;
    if (parsed.data.enabled !== undefined) {
      updateData.enabled = parsed.data.enabled;
      // If re-enabling, schedule next run immediately
      if (parsed.data.enabled && !monitor.enabled) {
        updateData.nextRunAt = new Date();
        updateData.consecutiveFailures = 0; // Reset failures on re-enable
      }
    }
    if (parsed.data.maxConsecutiveAlerts !== undefined) updateData.maxConsecutiveAlerts = parsed.data.maxConsecutiveAlerts;

    const updated = await prisma.monitoringJob.update({
      where: { id: req.params.id },
      data: updateData,
    });

    logger.info('Monitoring job updated', { id: updated.id, updates: Object.keys(updateData) });

    res.json({
      success: true,
      data: formatMonitor(updated),
    });
  } catch (error: any) {
    logger.error('Update monitor error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to update monitoring job' });
  }
});

// ============================================================================
// DELETE /:id — Delete monitoring job (ownership check)
// ============================================================================

router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Viewers cannot delete monitors
    if (auth.role === 'viewer') {
      res.status(403).json({
        success: false,
        error: 'Members and admins can delete monitors. Viewers have read-only access.',
      });
      return;
    }

    const monitor = await prisma.monitoringJob.findUnique({
      where: { id: req.params.id },
    });

    if (!monitor) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    // Ownership check
    if (!auth.isAdmin && monitor.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    await prisma.monitoringJob.delete({
      where: { id: req.params.id },
    });

    logger.info('Monitoring job deleted', { id: monitor.id, name: monitor.name });

    res.json({
      success: true,
      data: { id: monitor.id, deleted: true },
    });
  } catch (error: any) {
    logger.error('Delete monitor error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to delete monitoring job' });
  }
});

// ============================================================================
// POST /:id/run — Manual trigger (execute check immediately)
// ============================================================================

router.post('/:id/run', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Viewers cannot trigger monitors
    if (auth.role === 'viewer') {
      res.status(403).json({
        success: false,
        error: 'Members and admins can trigger monitors. Viewers have read-only access.',
      });
      return;
    }

    const monitor = await prisma.monitoringJob.findUnique({
      where: { id: req.params.id },
    });

    if (!monitor) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    // Ownership check
    if (!auth.isAdmin && monitor.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Monitoring job not found' });
      return;
    }

    // Execute the check (pass organizationDid for email_check auth)
    const result = await executeCheck(monitor.type, monitor.target, monitor.conditions, monitor.organizationDid);

    // Detect change
    const changed = result.hash ? result.hash !== monitor.lastResultHash : false;

    // Update job record with result
    await prisma.monitoringJob.update({
      where: { id: monitor.id },
      data: {
        lastRunAt: new Date(),
        lastResult: {
          success: result.success,
          data: result.data,
          error: result.error,
          responseTimeMs: result.responseTimeMs,
          conditionMet: result.conditionMet,
          changed,
          checkedAt: new Date().toISOString(),
          triggeredBy: 'manual',
        },
        lastResultHash: result.hash || monitor.lastResultHash,
        // Don't update nextRunAt — manual trigger doesn't reset the schedule
        consecutiveFailures: result.success && result.conditionMet !== false
          ? 0
          : monitor.consecutiveFailures + 1,
      },
    });

    logger.info('Monitoring job manually triggered', {
      id: monitor.id,
      name: monitor.name,
      success: result.success,
      changed,
    });

    res.json({
      success: true,
      data: {
        jobId: monitor.id,
        name: monitor.name,
        type: monitor.type,
        target: monitor.target,
        result: {
          success: result.success,
          data: result.data,
          hash: result.hash,
          changed,
          error: result.error,
          responseTimeMs: result.responseTimeMs,
          conditionMet: result.conditionMet,
        },
      },
    });
  } catch (error: any) {
    logger.error('Manual trigger error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to execute monitoring check' });
  }
});

// ============================================================================
// Helpers
// ============================================================================

/**
 * Format a monitoring job for API response.
 */
function formatMonitor(monitor: any) {
  return {
    id: monitor.id,
    name: monitor.name,
    type: monitor.type,
    target: monitor.target,
    intervalMinutes: monitor.intervalMinutes,
    conditions: monitor.conditions,
    enabled: monitor.enabled,
    createdBy: monitor.createdBy,
    organizationDid: monitor.organizationDid,
    agentDid: monitor.agentDid,
    lastRunAt: monitor.lastRunAt,
    lastResult: monitor.lastResult,
    lastResultHash: monitor.lastResultHash,
    nextRunAt: monitor.nextRunAt,
    consecutiveFailures: monitor.consecutiveFailures,
    maxConsecutiveAlerts: monitor.maxConsecutiveAlerts,
    createdAt: monitor.createdAt,
    updatedAt: monitor.updatedAt,
  };
}

export { router as monitorRoutes };
