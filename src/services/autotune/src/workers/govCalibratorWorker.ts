// ============================================================================
// Governance Calibrator Background Worker
// Runs every 30 minutes, acquires Redis lock, runs experiment cycle
// ============================================================================

import { redis } from '../lib/redis.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { govCalibratorTuner } from '../services/govCalibratorTuner.js';
import { runExperiment } from '../services/experimentEngine.js';
import { FEATURE_IDS, WORKER_CONFIG } from '../types/index.js';

const config = WORKER_CONFIG[FEATURE_IDS.GOV_CALIBRATOR];
let intervalId: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Worker Cycle
// ============================================================================

async function runCycle(): Promise<void> {
  const lockKey = config.lockKey;

  try {
    const featureConfig = await prisma.featureConfig.findUnique({
      where: { featureId: FEATURE_IDS.GOV_CALIBRATOR },
    });

    if (!featureConfig?.enabled) {
      logger.debug(`[gov_calibrator_worker] Feature disabled, skipping cycle`);
      return;
    }

    const acquired = await redis.set(lockKey, 'locked', 'EX', config.lockTtl, 'NX');
    if (!acquired) {
      logger.debug(`[gov_calibrator_worker] Could not acquire lock, another instance running`);
      return;
    }

    logger.info(`[gov_calibrator_worker] Lock acquired, starting experiment cycle`);

    const running = await prisma.experiment.findFirst({
      where: {
        featureId: FEATURE_IDS.GOV_CALIBRATOR,
        status: 'running',
      },
    });

    if (running) {
      logger.warn(`[gov_calibrator_worker] Found running experiment ${running.id}, skipping`);
      await redis.del(lockKey);
      return;
    }

    const maxSteps = featureConfig.maxStepsPerCycle || 5;
    const result = await runExperiment(govCalibratorTuner, {
      featureId: FEATURE_IDS.GOV_CALIBRATOR,
      description: `Automated governance calibrator cycle`,
      maxSteps,
    });

    await prisma.featureConfig.update({
      where: { featureId: FEATURE_IDS.GOV_CALIBRATOR },
      data: {
        lastRunAt: new Date(),
        lastRunStatus: result.status,
      },
    });

    logger.info(
      `[gov_calibrator_worker] Cycle complete: ${result.status} ` +
      `(${result.stepsAccepted}/${result.stepsTotal} accepted, ` +
      `${result.improvementPct.toFixed(2)}% improvement)`
    );

  } catch (err: any) {
    logger.error(`[gov_calibrator_worker] Cycle failed: ${err.message}`);

    try {
      await prisma.featureConfig.update({
        where: { featureId: FEATURE_IDS.GOV_CALIBRATOR },
        data: {
          lastRunAt: new Date(),
          lastRunStatus: 'failed',
        },
      });
    } catch { /* best effort */ }

  } finally {
    await redis.del(config.lockKey).catch(() => {});
  }
}

// ============================================================================
// Start / Stop
// ============================================================================

export function startGovCalibratorWorker(): void {
  logger.info(
    `[gov_calibrator_worker] Starting with ${config.interval / 1000 / 60}min interval, ` +
    `${config.startupDelay / 1000}s startup delay`
  );

  setTimeout(() => {
    runCycle().catch(err => logger.error(`[gov_calibrator_worker] First cycle error: ${err.message}`));

    intervalId = setInterval(() => {
      runCycle().catch(err => logger.error(`[gov_calibrator_worker] Cycle error: ${err.message}`));
    }, config.interval);
  }, config.startupDelay);
}

export function stopGovCalibratorWorker(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    logger.info('[gov_calibrator_worker] Stopped');
  }
}
