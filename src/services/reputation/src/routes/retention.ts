// ============================================================================
// DAT Reputation Service - Data Retention Routes
// Admin endpoints for retention stats, configuration, and manual triggers.
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, redis, logger } from '../index.js';
import { RetentionService } from '../services/retentionService.js';
import { createArchiveStorage } from '../services/archiveStorage.js';
import { requireAdmin } from '../middleware/admin.js';

export const retentionRouter = Router();

// Lazy initialization
let _retentionService: RetentionService | null = null;
function getRetentionService(): RetentionService {
  if (!_retentionService) {
    const archiveStorage = createArchiveStorage();
    _retentionService = new RetentionService(prisma as any, redis, archiveStorage);
  }
  return _retentionService;
}

// ============================================================================
// Validation Schemas
// ============================================================================

const UpdateConfigSchema = z.object({
  retentionDays: z.number().int().min(30).max(365),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/retention/stats
 * Get retention statistics: signal/history counts, oldest records, archive size
 */
retentionRouter.get('/stats', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const service = getRetentionService();
    const stats = await service.getRetentionStats();

    res.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    logger.error('Error getting retention stats', { error });
    res.status(500).json({
      success: false,
      error: 'Failed to get retention stats',
    });
  }
});

/**
 * GET /api/v1/retention/config
 * Get current retention configuration
 */
retentionRouter.get('/config', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const service = getRetentionService();
    const config = await service.getRetentionConfig();

    res.json({
      success: true,
      data: config,
    });
  } catch (error) {
    logger.error('Error getting retention config', { error });
    res.status(500).json({
      success: false,
      error: 'Failed to get retention config',
    });
  }
});

/**
 * PUT /api/v1/retention/config
 * Update retention configuration (retention days)
 */
retentionRouter.put('/config', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const parsed = UpdateConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: 'Invalid config',
        details: (parsed as any).error?.issues,
      });
    }

    const service = getRetentionService();
    const config = await service.setRetentionConfig(
      parsed.data.retentionDays,
      'admin',
    );

    logger.info('Retention config updated', { retentionDays: config.retentionDays });

    res.json({
      success: true,
      data: config,
    });
  } catch (error) {
    logger.error('Error updating retention config', { error });
    res.status(500).json({
      success: false,
      error: 'Failed to update retention config',
    });
  }
});

/**
 * POST /api/v1/retention/trigger
 * Manually trigger a retention cycle
 */
retentionRouter.post('/trigger', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    // Try to acquire the distributed lock
    const lockKey = 'dat:retention:lock';
    const acquired = await redis.set(lockKey, '1', 'EX', 1800, 'NX');
    if (!acquired) {
      return res.status(409).json({
        success: false,
        error: 'Retention cycle already running',
      });
    }

    const service = getRetentionService();

    // Run in background — respond immediately
    service.runRetentionCycle()
      .then((result) => {
        logger.info('Manual retention cycle completed', result);
      })
      .catch((error) => {
        logger.error('Manual retention cycle failed', { error });
      })
      .finally(async () => {
        try { await redis.del(lockKey); } catch { /* non-fatal */ }
      });

    res.json({
      success: true,
      message: 'Retention cycle started. Check /api/v1/retention/stats for results.',
    });
  } catch (error) {
    logger.error('Error triggering retention cycle', { error });
    res.status(500).json({
      success: false,
      error: 'Failed to trigger retention cycle',
    });
  }
});
