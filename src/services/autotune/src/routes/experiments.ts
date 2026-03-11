// ============================================================================
// Experiment Routes — CRUD + approve/reject/rollback
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { runExperiment, approveExperiment, rejectExperiment, rollbackExperiment } from '../services/experimentEngine.js';
import { anomalyTuner } from '../services/anomalyTuner.js';
import { trustParamsTuner } from '../services/trustParamsTuner.js';
import { skillOptimizerTuner } from '../services/skillOptimizerTuner.js';
import { govCalibratorTuner } from '../services/govCalibratorTuner.js';
import { FEATURE_IDS, AutoTuneFeature } from '../types/index.js';

export const experimentsRouter = Router();

// Helper to resolve feature implementation
function resolveFeature(featureId: string): AutoTuneFeature | null {
  switch (featureId) {
    case FEATURE_IDS.ANOMALY_TUNER: return anomalyTuner;
    case FEATURE_IDS.TRUST_PARAMS: return trustParamsTuner;
    case FEATURE_IDS.SKILL_OPTIMIZER: return skillOptimizerTuner;
    case FEATURE_IDS.GOV_CALIBRATOR: return govCalibratorTuner;
    default: return null;
  }
}

// ============================================================================
// List experiments
// ============================================================================

experimentsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const { featureId, status, orgDid, limit = '20', offset = '0' } = req.query;

    const where: any = {};
    if (featureId) where.featureId = featureId;
    if (status) where.status = status;
    if (orgDid) where.orgDid = orgDid;

    const [experiments, total] = await Promise.all([
      prisma.experiment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: Math.min(parseInt(limit as string) || 20, 100),
        skip: parseInt(offset as string) || 0,
        include: {
          steps: {
            orderBy: { stepNumber: 'asc' },
            take: 50,
          },
        },
      }),
      prisma.experiment.count({ where }),
    ]);

    res.json({ success: true, data: experiments, total });
  } catch (err: any) {
    logger.error(`List experiments error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Get experiment by ID
// ============================================================================

experimentsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const experiment = await prisma.experiment.findUnique({
      where: { id: req.params.id },
      include: {
        steps: {
          orderBy: { stepNumber: 'asc' },
        },
      },
    });

    if (!experiment) {
      res.status(404).json({ success: false, error: 'Experiment not found' });
      return;
    }

    res.json({ success: true, data: experiment });
  } catch (err: any) {
    logger.error(`Get experiment error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Create & start experiment
// ============================================================================

const CreateExperimentSchema = z.object({
  featureId: z.string(),
  description: z.string().optional(),
  orgDid: z.string().optional(),
  maxSteps: z.number().int().min(1).max(50).optional(),
  dryRun: z.boolean().optional(),
});

experimentsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const parsed = CreateExperimentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid input', details: (parsed as any).error?.issues });
      return;
    }

    const { featureId, description, orgDid, maxSteps, dryRun } = parsed.data;

    const feature = resolveFeature(featureId);
    if (!feature) {
      res.status(400).json({ success: false, error: `Unknown feature: ${featureId}` });
      return;
    }

    // Check if feature is enabled
    const featureConfig = await prisma.featureConfig.findUnique({
      where: { featureId },
    });

    if (!featureConfig?.enabled) {
      res.status(400).json({ success: false, error: `Feature ${featureId} is not enabled` });
      return;
    }

    // Check for running experiments
    const running = await prisma.experiment.findFirst({
      where: { featureId, status: 'running' },
    });

    if (running) {
      res.status(409).json({ success: false, error: `Experiment already running for ${featureId}`, experimentId: running.id });
      return;
    }

    // Start experiment (async — responds immediately with experiment ID from first DB insert)
    const result = await runExperiment(feature, {
      featureId,
      description,
      orgDid,
      maxSteps,
      dryRun,
    });

    res.json({ success: true, data: result });
  } catch (err: any) {
    logger.error(`Create experiment error: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// Approve experiment
// ============================================================================

experimentsRouter.post('/:id/approve', async (req: Request, res: Response) => {
  try {
    const approvedBy = req.body.approvedBy || '__admin__';
    await approveExperiment(req.params.id, approvedBy);
    res.json({ success: true, message: 'Experiment approved' });
  } catch (err: any) {
    logger.error(`Approve experiment error: ${err.message}`);
    res.status(400).json({ success: false, error: err.message });
  }
});

// ============================================================================
// Reject experiment
// ============================================================================

experimentsRouter.post('/:id/reject', async (req: Request, res: Response) => {
  try {
    const { reason } = req.body;
    if (!reason) {
      res.status(400).json({ success: false, error: 'Reason required' });
      return;
    }

    const experiment = await prisma.experiment.findUnique({
      where: { id: req.params.id },
    });

    if (!experiment) {
      res.status(404).json({ success: false, error: 'Experiment not found' });
      return;
    }

    const feature = resolveFeature(experiment.featureId);
    if (!feature) {
      res.status(400).json({ success: false, error: `Unknown feature: ${experiment.featureId}` });
      return;
    }

    await rejectExperiment(req.params.id, feature, reason);
    res.json({ success: true, message: 'Experiment rejected and rolled back' });
  } catch (err: any) {
    logger.error(`Reject experiment error: ${err.message}`);
    res.status(400).json({ success: false, error: err.message });
  }
});

// ============================================================================
// Emergency rollback
// ============================================================================

experimentsRouter.post('/:id/rollback', async (req: Request, res: Response) => {
  try {
    const { reason } = req.body;
    if (!reason) {
      res.status(400).json({ success: false, error: 'Reason required' });
      return;
    }

    const experiment = await prisma.experiment.findUnique({
      where: { id: req.params.id },
    });

    if (!experiment) {
      res.status(404).json({ success: false, error: 'Experiment not found' });
      return;
    }

    const feature = resolveFeature(experiment.featureId);
    if (!feature) {
      res.status(400).json({ success: false, error: `Unknown feature: ${experiment.featureId}` });
      return;
    }

    await rollbackExperiment(req.params.id, feature, reason);
    res.json({ success: true, message: 'Experiment rolled back' });
  } catch (err: any) {
    logger.error(`Rollback error: ${err.message}`);
    res.status(400).json({ success: false, error: err.message });
  }
});
