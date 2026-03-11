// ============================================================================
// Trust Params Tuner Background Worker
// Runs every 4 hours, acquires Redis lock, runs experiment cycle
// ============================================================================

import { redis } from '../lib/redis.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { trustParamsTuner } from '../services/trustParamsTuner.js';
import { runExperiment } from '../services/experimentEngine.js';
import { FEATURE_IDS, WORKER_CONFIG } from '../types/index.js';

const config = WORKER_CONFIG[FEATURE_IDS.TRUST_PARAMS];
let intervalId: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Worker Cycle
// ============================================================================

async function runCycle(): Promise<void> {
  const lockKey = config.lockKey;

  try {
    // Check if feature is enabled
    const featureConfig = await prisma.featureConfig.findUnique({
      where: { featureId: FEATURE_IDS.TRUST_PARAMS },
    });

    if (!featureConfig?.enabled) {
      logger.debug(`[trust_params_worker] Feature disabled, skipping cycle`);
      return;
    }

    // Acquire distributed lock (prevents concurrent experiments)
    const acquired = await redis.set(lockKey, 'locked', 'EX', config.lockTtl, 'NX');
    if (!acquired) {
      logger.debug(`[trust_params_worker] Could not acquire lock, another instance running`);
      return;
    }

    logger.info(`[trust_params_worker] Lock acquired, starting experiment cycle`);

    // Check for running experiments (shouldn't exist, but guard against stale state)
    const running = await prisma.experiment.findFirst({
      where: {
        featureId: FEATURE_IDS.TRUST_PARAMS,
        status: 'running',
      },
    });

    if (running) {
      logger.warn(`[trust_params_worker] Found running experiment ${running.id}, skipping`);
      await redis.del(lockKey);
      return;
    }

    // Run experiment
    const maxSteps = featureConfig.maxStepsPerCycle || 10;
    const result = await runExperiment(trustParamsTuner, {
      featureId: FEATURE_IDS.TRUST_PARAMS,
      description: `Automated trust params tuner cycle`,
      maxSteps,
    });

    // Update feature config with last run info
    await prisma.featureConfig.update({
      where: { featureId: FEATURE_IDS.TRUST_PARAMS },
      data: {
        lastRunAt: new Date(),
        lastRunStatus: result.status,
      },
    });

    logger.info(
      `[trust_params_worker] Cycle complete: ${result.status} ` +
      `(${result.stepsAccepted}/${result.stepsTotal} accepted, ` +
      `${result.improvementPct.toFixed(2)}% improvement)`
    );

  } catch (err: any) {
    logger.error(`[trust_params_worker] Cycle failed: ${err.message}`);

    // Update feature config with failure
    try {
      await prisma.featureConfig.update({
        where: { featureId: FEATURE_IDS.TRUST_PARAMS },
        data: {
          lastRunAt: new Date(),
          lastRunStatus: 'failed',
        },
      });
    } catch { /* best effort */ }

  } finally {
    // Always release lock
    await redis.del(config.lockKey).catch(() => {});
  }
}

// ============================================================================
// Start / Stop
// ============================================================================

export function startTrustParamsWorker(): void {
  logger.info(
    `[trust_params_worker] Starting with ${config.interval / 1000 / 60}min interval, ` +
    `${config.startupDelay / 1000}s startup delay`
  );

  // Delayed first run
  setTimeout(() => {
    runCycle().catch(err => logger.error(`[trust_params_worker] First cycle error: ${err.message}`));

    // Subsequent runs on interval
    intervalId = setInterval(() => {
      runCycle().catch(err => logger.error(`[trust_params_worker] Cycle error: ${err.message}`));
    }, config.interval);
  }, config.startupDelay);
}

export function stopTrustParamsWorker(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    logger.info('[trust_params_worker] Stopped');
  }
}
