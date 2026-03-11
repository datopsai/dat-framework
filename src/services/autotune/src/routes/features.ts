// ============================================================================
// Feature Routes — Per-feature status, config, overrides, manual trigger
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { logger } from '../index.js';
import { anomalyTuner } from '../services/anomalyTuner.js';
import { trustParamsTuner } from '../services/trustParamsTuner.js';
import { skillOptimizerTuner } from '../services/skillOptimizerTuner.js';
import { govCalibratorTuner } from '../services/govCalibratorTuner.js';
import { runExperiment } from '../services/experimentEngine.js';
import {
  fetchAnomalyMetrics,
  fetchReputationMetrics,
  fetchSkillMetrics,
  fetchGovernanceMetrics,
} from '../services/metricsCollector.js';
import { FEATURE_IDS, REDIS_KEYS, AutoTuneFeature } from '../types/index.js';

export const featuresRouter = Router();

// Feature registry
const FEATURES: Record<string, { feature: AutoTuneFeature; metricsCollector: () => Promise<Record<string, number>> }> = {
  [FEATURE_IDS.ANOMALY_TUNER]: {
    feature: anomalyTuner,
    metricsCollector: fetchAnomalyMetrics,
  },
  [FEATURE_IDS.TRUST_PARAMS]: {
    feature: trustParamsTuner,
    metricsCollector: fetchReputationMetrics,
  },
  [FEATURE_IDS.SKILL_OPTIMIZER]: {
    feature: skillOptimizerTuner,
    metricsCollector: fetchSkillMetrics,
  },
  [FEATURE_IDS.GOV_CALIBRATOR]: {
    feature: govCalibratorTuner,
    metricsCollector: fetchGovernanceMetrics,
  },
};

// Helper to resolve feature
function resolveFeature(featureId: string) {
  return FEATURES[featureId] || null;
}

// ============================================================================
// List all features with status
// ============================================================================

featuresRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const configs = await prisma.featureConfig.findMany({
      orderBy: { featureId: 'asc' },
    });

    // Enrich with latest experiment info
    const features = await Promise.all(
      configs.map(async (config) => {
        const latestExperiment = await prisma.experiment.findFirst({
          where: { featureId: config.featureId },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            status: true,
            improvementPct: true,
            createdAt: true,
            completedAt: true,
          },
        });

        // Count active overrides
        const overridePrefix = `${REDIS_KEYS.OVERRIDE_PREFIX}:${config.featureId.replace('_tuner', '').replace('_params', '')}:*`;
        const overrideKeys = await redis.keys(overridePrefix);

        return {
          ...config,
          latestExperiment,
          activeOverrideCount: overrideKeys.length,
        };
      })
    );

    res.json({ success: true, data: features });
  } catch (err: any) {
    logger.error(`List features error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Get feature detail
// ============================================================================

featuresRouter.get('/:featureId', async (req: Request, res: Response) => {
  try {
    const { featureId } = req.params;

    const config = await prisma.featureConfig.findUnique({
      where: { featureId },
    });

    if (!config) {
      res.status(404).json({ success: false, error: 'Feature not found' });
      return;
    }

    // Get active overrides
    const featurePrefix = featureId.replace('_tuner', '').replace('_params', '').replace('_optimizer', '').replace('_calibrator', '');
    const overrideKeys = await redis.keys(`${REDIS_KEYS.OVERRIDE_PREFIX}:${featurePrefix}:*`);
    const overrides: Record<string, string> = {};

    for (const key of overrideKeys) {
      const value = await redis.get(key);
      if (value !== null) {
        const paramName = key.split(':').pop()!;
        overrides[paramName] = value;
      }
    }

    // Recent experiments
    const experiments = await prisma.experiment.findMany({
      where: { featureId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        status: true,
        improvementPct: true,
        createdAt: true,
        completedAt: true,
        description: true,
        _count: { select: { steps: true } },
      },
    });

    // Recent snapshots
    const snapshots = await prisma.parameterSnapshot.findMany({
      where: { featureId },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

    res.json({
      success: true,
      data: {
        config,
        activeOverrides: overrides,
        activeOverrideCount: overrideKeys.length,
        recentExperiments: experiments,
        recentSnapshots: snapshots,
      },
    });
  } catch (err: any) {
    logger.error(`Get feature detail error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Update feature config
// ============================================================================

const UpdateFeatureSchema = z.object({
  enabled: z.boolean().optional(),
  autoApprove: z.boolean().optional(),
  autoApproveThreshold: z.number().min(0).max(1).optional(),
  interval: z.number().int().min(60).max(86400).optional(),
  maxStepsPerCycle: z.number().int().min(1).max(50).optional(),
});

featuresRouter.put('/:featureId', async (req: Request, res: Response) => {
  try {
    const { featureId } = req.params;
    const parsed = UpdateFeatureSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid input', details: (parsed as any).error?.issues });
      return;
    }

    const updated = await prisma.featureConfig.update({
      where: { featureId },
      data: parsed.data,
    });

    logger.info(`Feature ${featureId} config updated: ${JSON.stringify(parsed.data)}`);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    if (err.code === 'P2025') {
      res.status(404).json({ success: false, error: 'Feature not found' });
      return;
    }
    logger.error(`Update feature error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Trigger immediate experiment run
// ============================================================================

featuresRouter.post('/:featureId/run', async (req: Request, res: Response) => {
  try {
    const { featureId } = req.params;
    const featureEntry = resolveFeature(featureId);

    if (!featureEntry) {
      res.status(400).json({ success: false, error: `Unknown feature: ${featureId}` });
      return;
    }

    // Check for running experiments
    const running = await prisma.experiment.findFirst({
      where: { featureId, status: 'running' },
    });

    if (running) {
      res.status(409).json({ success: false, error: 'Experiment already running', experimentId: running.id });
      return;
    }

    const body = req.body || {};
    const maxSteps = body.maxSteps || 10;
    const dryRun = body.dryRun || false;

    const result = await runExperiment(featureEntry.feature, {
      featureId,
      description: body.description || `Manual trigger`,
      maxSteps,
      dryRun,
    });

    res.json({ success: true, data: result });
  } catch (err: any) {
    logger.error(`Manual run error: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// Clear all Redis overrides for a feature
// ============================================================================

featuresRouter.delete('/:featureId/overrides', async (req: Request, res: Response) => {
  try {
    const { featureId } = req.params;
    const featurePrefix = featureId.replace('_tuner', '').replace('_params', '').replace('_optimizer', '').replace('_calibrator', '');
    const pattern = `${REDIS_KEYS.OVERRIDE_PREFIX}:${featurePrefix}:*`;
    const keys = await redis.keys(pattern);

    if (keys.length > 0) {
      await redis.del(...keys);
    }

    logger.info(`Cleared ${keys.length} overrides for ${featureId}`);
    res.json({ success: true, message: `Cleared ${keys.length} overrides`, count: keys.length });
  } catch (err: any) {
    logger.error(`Clear overrides error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Get current proxy metrics for a feature
// ============================================================================

featuresRouter.get('/:featureId/metrics', async (req: Request, res: Response) => {
  try {
    const { featureId } = req.params;
    const featureEntry = resolveFeature(featureId);

    if (!featureEntry) {
      res.status(400).json({ success: false, error: `Unknown feature: ${featureId}` });
      return;
    }

    const metrics = await featureEntry.metricsCollector();
    res.json({ success: true, data: metrics });
  } catch (err: any) {
    logger.error(`Get metrics error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// List parameter snapshots
// ============================================================================

featuresRouter.get('/:featureId/snapshots', async (req: Request, res: Response) => {
  try {
    const { featureId } = req.params;
    const { limit = '20', offset = '0' } = req.query;

    const snapshots = await prisma.parameterSnapshot.findMany({
      where: { featureId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(parseInt(limit as string) || 20, 100),
      skip: parseInt(offset as string) || 0,
    });

    const total = await prisma.parameterSnapshot.count({ where: { featureId } });

    res.json({ success: true, data: snapshots, total });
  } catch (err: any) {
    logger.error(`List snapshots error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});
