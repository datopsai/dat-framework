// ============================================================================
// Skill Optimizer Background Worker
// Runs every 1 hour, acquires Redis lock, runs experiment cycle
// ============================================================================

import { redis } from '../lib/redis.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { skillOptimizerTuner } from '../services/skillOptimizerTuner.js';
import { runExperiment } from '../services/experimentEngine.js';
import { FEATURE_IDS, WORKER_CONFIG } from '../types/index.js';

const config = WORKER_CONFIG[FEATURE_IDS.SKILL_OPTIMIZER];
let intervalId: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Worker Cycle
// ============================================================================

async function runCycle(): Promise<void> {
  const lockKey = config.lockKey;

  try {
    const featureConfig = await prisma.featureConfig.findUnique({
      where: { featureId: FEATURE_IDS.SKILL_OPTIMIZER },
    });

    if (!featureConfig?.enabled) {
      logger.debug(`[skill_optimizer_worker] Feature disabled, skipping cycle`);
      return;
    }

    const acquired = await redis.set(lockKey, 'locked', 'EX', config.lockTtl, 'NX');
    if (!acquired) {
      logger.debug(`[skill_optimizer_worker] Could not acquire lock, another instance running`);
      return;
    }

    logger.info(`[skill_optimizer_worker] Lock acquired, starting experiment cycle`);

    const running = await prisma.experiment.findFirst({
      where: {
        featureId: FEATURE_IDS.SKILL_OPTIMIZER,
        status: 'running',
      },
    });

    if (running) {
      logger.warn(`[skill_optimizer_worker] Found running experiment ${running.id}, skipping`);
      await redis.del(lockKey);
      return;
    }

    const maxSteps = featureConfig.maxStepsPerCycle || 10;
    const result = await runExperiment(skillOptimizerTuner, {
      featureId: FEATURE_IDS.SKILL_OPTIMIZER,
      description: `Automated skill optimizer cycle`,
      maxSteps,
    });

    await prisma.featureConfig.update({
      where: { featureId: FEATURE_IDS.SKILL_OPTIMIZER },
      data: {
        lastRunAt: new Date(),
        lastRunStatus: result.status,
      },
    });

    logger.info(
      `[skill_optimizer_worker] Cycle complete: ${result.status} ` +
      `(${result.stepsAccepted}/${result.stepsTotal} accepted, ` +
      `${result.improvementPct.toFixed(2)}% improvement)`
    );

  } catch (err: any) {
    logger.error(`[skill_optimizer_worker] Cycle failed: ${err.message}`);

    try {
      await prisma.featureConfig.update({
        where: { featureId: FEATURE_IDS.SKILL_OPTIMIZER },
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

export function startSkillOptimizerWorker(): void {
  logger.info(
    `[skill_optimizer_worker] Starting with ${config.interval / 1000 / 60}min interval, ` +
    `${config.startupDelay / 1000}s startup delay`
  );

  setTimeout(() => {
    runCycle().catch(err => logger.error(`[skill_optimizer_worker] First cycle error: ${err.message}`));

    intervalId = setInterval(() => {
      runCycle().catch(err => logger.error(`[skill_optimizer_worker] Cycle error: ${err.message}`));
    }, config.interval);
  }, config.startupDelay);
}

export function stopSkillOptimizerWorker(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    logger.info('[skill_optimizer_worker] Stopped');
  }
}
