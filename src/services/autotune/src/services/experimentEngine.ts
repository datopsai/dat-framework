// ============================================================================
// Experiment Engine — Core iterate → evaluate → keep/discard loop
// Inspired by Karpathy's autoresearch pattern
// ============================================================================

import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { logger } from '../index.js';
import { fullSafetyCheck, enforceSumConstraint, enforceMonotonicOrder } from './safetyGuard.js';
import {
  AutoTuneFeature,
  ExperimentStatus,
  ExperimentCreateInput,
  ExperimentResult,
  StepHistory,
  ParameterBound,
  REDIS_KEYS,
  AUTO_APPROVE_THRESHOLD,
  AUTO_ROLLBACK_THRESHOLD,
  SIEM_EVENTS,
} from '../types/index.js';
import { forwardToSiem } from './siemForwarder.js';

// ============================================================================
// Run Experiment — The core Karpathy loop
// ============================================================================

export async function runExperiment(
  feature: AutoTuneFeature,
  input: ExperimentCreateInput,
): Promise<ExperimentResult> {
  const maxSteps = input.maxSteps || 10;
  const dryRun = input.dryRun || false;

  // ---- Step 1: Capture baseline ----
  logger.info(`[${feature.featureId}] Capturing baseline...`);
  const baseline = await feature.captureBaseline();

  // Create experiment record
  const experiment = await prisma.experiment.create({
    data: {
      featureId: feature.featureId,
      status: 'running',
      description: input.description || `AutoTune ${feature.displayName} experiment`,
      orgDid: input.orgDid || null,
      baselineParams: baseline.params as any,
      proposedParams: baseline.params as any,
      baselineMetrics: baseline.metrics as any,
      startedAt: new Date(),
    },
  });

  await forwardToSiem(SIEM_EVENTS.EXPERIMENT_STARTED, 2, {
    experimentId: experiment.id,
    featureId: feature.featureId,
    paramCount: Object.keys(baseline.params).length,
  });

  // Snapshot baseline
  await prisma.parameterSnapshot.create({
    data: {
      featureId: feature.featureId,
      orgDid: input.orgDid || null,
      parameters: baseline.params as any,
      metrics: baseline.metrics as any,
      source: 'experiment',
      experimentId: experiment.id,
    },
  });

  let currentParams = { ...baseline.params };
  let currentMetrics = { ...baseline.metrics };
  let stepsAccepted = 0;
  let stepNumber = 0;
  const history: StepHistory[] = [];
  const appliedChanges: Record<string, { old: number; new: number }> = {};
  const bounds = feature.getParameterBounds();
  const sumConstraints = feature.getSumConstraints();

  try {
    // ---- Step 2: Iterate ----
    for (stepNumber = 1; stepNumber <= maxSteps; stepNumber++) {
      const stepStart = Date.now();

      // Propose a change
      const proposed = await feature.proposeChange(currentParams, history);
      logger.info(`[${feature.featureId}] Step ${stepNumber}: ${proposed.paramName} ${proposed.oldValue.toFixed(4)} → ${proposed.newValue.toFixed(4)}`);

      // Safety check
      const safetyResult = fullSafetyCheck(
        proposed.paramName,
        proposed.oldValue,
        proposed.newValue,
        baseline.params[proposed.paramName] ?? proposed.oldValue,
        bounds,
      );

      let finalValue = safetyResult.finalValue;

      // Handle sum-to-1 constraints
      for (const constraint of sumConstraints) {
        if (constraint.params.includes(proposed.paramName)) {
          const adjusted = enforceSumConstraint(
            proposed.paramName,
            finalValue,
            currentParams,
            constraint,
            bounds,
          );
          // Apply all adjusted params
          for (const [k, v] of Object.entries(adjusted)) {
            if (k !== proposed.paramName && v !== currentParams[k]) {
              if (!dryRun) {
                await feature.applyChange(k, v);
              }
              currentParams[k] = v;
            }
          }
          finalValue = adjusted[proposed.paramName];
        }
      }

      // Apply the change
      if (!dryRun) {
        await feature.applyChange(proposed.paramName, finalValue);
      }
      const prevValue = currentParams[proposed.paramName];
      currentParams[proposed.paramName] = finalValue;

      // Wait for evaluation window
      const evalWindow = feature.getEvaluationWindowMs();
      if (evalWindow > 0 && !dryRun) {
        logger.info(`[${feature.featureId}] Waiting ${evalWindow / 1000}s for signals to accumulate...`);
        await sleep(evalWindow);
      }

      // Measure new metrics
      const newMetrics = await feature.measureMetrics();

      // Compare
      const improvement = feature.compareMetrics(currentMetrics, newMetrics);
      const accepted = improvement > 0;

      const durationMs = Date.now() - stepStart;

      // Record step
      await prisma.experimentStep.create({
        data: {
          experimentId: experiment.id,
          stepNumber,
          action: 'perturb',
          paramChanges: {
            paramName: proposed.paramName,
            oldValue: prevValue,
            newValue: finalValue,
            violations: safetyResult.violations,
          } as any,
          metricsBefore: currentMetrics as any,
          metricsAfter: newMetrics as any,
          accepted,
          reason: accepted
            ? `Improvement: ${(improvement * 100).toFixed(2)}%`
            : `Regression: ${(improvement * 100).toFixed(2)}%`,
          durationMs,
        },
      });

      if (accepted) {
        // Keep the change
        stepsAccepted++;
        currentMetrics = newMetrics;
        appliedChanges[proposed.paramName] = {
          old: baseline.params[proposed.paramName] ?? prevValue,
          new: finalValue,
        };

        await forwardToSiem(SIEM_EVENTS.STEP_ACCEPTED, 2, {
          experimentId: experiment.id,
          step: stepNumber,
          param: proposed.paramName,
          improvement: `${(improvement * 100).toFixed(2)}%`,
        });

        logger.info(`[${feature.featureId}] Step ${stepNumber}: ACCEPTED (${(improvement * 100).toFixed(2)}% improvement)`);
      } else {
        // Revert the change
        if (!dryRun) {
          await feature.revertChange(proposed.paramName, prevValue);
        }
        currentParams[proposed.paramName] = prevValue;

        await forwardToSiem(SIEM_EVENTS.STEP_REJECTED, 2, {
          experimentId: experiment.id,
          step: stepNumber,
          param: proposed.paramName,
          regression: `${(improvement * 100).toFixed(2)}%`,
        });

        logger.info(`[${feature.featureId}] Step ${stepNumber}: REJECTED (${(improvement * 100).toFixed(2)}% regression)`);
      }

      history.push({
        stepNumber,
        paramName: proposed.paramName,
        oldValue: prevValue,
        newValue: finalValue,
        accepted,
        improvementPct: improvement * 100,
      });
    }

    // ---- Step 3: Determine outcome ----
    const overallImprovement = feature.compareMetrics(baseline.metrics, currentMetrics);
    const totalChangePct = computeTotalChangePct(baseline.params, currentParams, bounds);

    let finalStatus: ExperimentStatus;

    if (stepsAccepted === 0) {
      finalStatus = 'completed'; // No improvements found
    } else if (dryRun) {
      finalStatus = 'completed'; // Dry run, no permanent changes
    } else if (totalChangePct <= AUTO_APPROVE_THRESHOLD) {
      finalStatus = 'approved'; // Auto-approve small changes
      await forwardToSiem(SIEM_EVENTS.EXPERIMENT_AUTO_APPROVED, 4, {
        experimentId: experiment.id,
        featureId: feature.featureId,
        totalChangePct: totalChangePct.toFixed(4),
        improvement: `${(overallImprovement * 100).toFixed(2)}%`,
      });
    } else {
      finalStatus = 'proposed'; // Needs HITL approval
      await forwardToSiem(SIEM_EVENTS.EXPERIMENT_PROPOSED, 3, {
        experimentId: experiment.id,
        featureId: feature.featureId,
        stepsAccepted,
        stepsTotal: stepNumber - 1,
        improvement: `${(overallImprovement * 100).toFixed(2)}%`,
      });
    }

    // Update experiment record
    await prisma.experiment.update({
      where: { id: experiment.id },
      data: {
        status: finalStatus,
        proposedParams: currentParams as any,
        candidateMetrics: currentMetrics as any,
        improvementPct: overallImprovement * 100,
        evaluatedAt: new Date(),
        completedAt: finalStatus !== 'proposed' ? new Date() : null,
        appliedParams: finalStatus === 'approved' ? currentParams as any : null,
        approvedAt: finalStatus === 'approved' ? new Date() : null,
        approvedBy: finalStatus === 'approved' ? '__auto__' : null,
      },
    });

    logger.info(`[${feature.featureId}] Experiment ${experiment.id} complete: ${finalStatus} (${stepsAccepted}/${stepNumber - 1} accepted, ${(overallImprovement * 100).toFixed(2)}% improvement)`);

    return {
      experimentId: experiment.id,
      featureId: feature.featureId,
      status: finalStatus,
      stepsTotal: stepNumber - 1,
      stepsAccepted,
      improvementPct: overallImprovement * 100,
      baselineMetrics: baseline.metrics,
      candidateMetrics: currentMetrics,
      proposedChanges: appliedChanges,
    };

  } catch (err: any) {
    logger.error(`[${feature.featureId}] Experiment failed: ${err.message}`);

    // Revert all changes on failure
    for (const [paramName, { old: oldValue }] of Object.entries(appliedChanges)) {
      try {
        await feature.revertChange(paramName, oldValue);
      } catch { /* best effort */ }
    }

    await prisma.experiment.update({
      where: { id: experiment.id },
      data: {
        status: 'failed',
        rollbackReason: err.message,
        completedAt: new Date(),
      },
    });

    throw err;
  }
}

// ============================================================================
// Approve Experiment — Apply proposed changes permanently
// ============================================================================

export async function approveExperiment(
  experimentId: string,
  approvedBy: string,
): Promise<void> {
  const experiment = await prisma.experiment.findUnique({
    where: { id: experimentId },
  });

  if (!experiment) throw new Error('Experiment not found');
  if (experiment.status !== 'proposed') {
    throw new Error(`Cannot approve experiment in ${experiment.status} state`);
  }

  await prisma.experiment.update({
    where: { id: experimentId },
    data: {
      status: 'approved',
      appliedParams: experiment.proposedParams,
      approvedBy,
      approvedAt: new Date(),
      completedAt: new Date(),
    },
  });

  // Snapshot the applied params
  await prisma.parameterSnapshot.create({
    data: {
      featureId: experiment.featureId,
      orgDid: experiment.orgDid,
      parameters: experiment.proposedParams as any,
      metrics: experiment.candidateMetrics as any,
      source: 'experiment',
      experimentId,
    },
  });

  await forwardToSiem(SIEM_EVENTS.EXPERIMENT_APPROVED, 3, {
    experimentId,
    featureId: experiment.featureId,
    approvedBy,
  });

  logger.info(`Experiment ${experimentId} approved by ${approvedBy}`);
}

// ============================================================================
// Reject Experiment — Rollback all overrides
// ============================================================================

export async function rejectExperiment(
  experimentId: string,
  feature: AutoTuneFeature,
  reason: string,
): Promise<void> {
  const experiment = await prisma.experiment.findUnique({
    where: { id: experimentId },
  });

  if (!experiment) throw new Error('Experiment not found');
  if (experiment.status !== 'proposed') {
    throw new Error(`Cannot reject experiment in ${experiment.status} state`);
  }

  // Revert all overrides
  const baselineParams = experiment.baselineParams as Record<string, number>;
  const proposedParams = experiment.proposedParams as Record<string, number>;

  for (const [param, proposedValue] of Object.entries(proposedParams)) {
    const baselineValue = baselineParams[param];
    if (baselineValue !== undefined && proposedValue !== baselineValue) {
      await feature.revertChange(param, baselineValue);
    }
  }

  await prisma.experiment.update({
    where: { id: experimentId },
    data: {
      status: 'rejected',
      rollbackReason: reason,
      completedAt: new Date(),
    },
  });

  await forwardToSiem(SIEM_EVENTS.EXPERIMENT_REJECTED, 3, {
    experimentId,
    featureId: experiment.featureId,
    reason,
  });

  logger.info(`Experiment ${experimentId} rejected: ${reason}`);
}

// ============================================================================
// Emergency Rollback — Revert any experiment
// ============================================================================

export async function rollbackExperiment(
  experimentId: string,
  feature: AutoTuneFeature,
  reason: string,
): Promise<void> {
  const experiment = await prisma.experiment.findUnique({
    where: { id: experimentId },
  });

  if (!experiment) throw new Error('Experiment not found');

  const baselineParams = experiment.baselineParams as Record<string, number>;
  const appliedParams = (experiment.appliedParams || experiment.proposedParams) as Record<string, number>;

  for (const [param, appliedValue] of Object.entries(appliedParams)) {
    const baselineValue = baselineParams[param];
    if (baselineValue !== undefined && appliedValue !== baselineValue) {
      await feature.revertChange(param, baselineValue);
    }
  }

  await prisma.experiment.update({
    where: { id: experimentId },
    data: {
      status: 'rolled_back',
      rollbackReason: reason,
      completedAt: new Date(),
    },
  });

  // Snapshot the restored baseline
  await prisma.parameterSnapshot.create({
    data: {
      featureId: experiment.featureId,
      orgDid: experiment.orgDid,
      parameters: baselineParams as any,
      source: 'rollback',
      experimentId,
    },
  });

  await forwardToSiem(SIEM_EVENTS.ROLLBACK, 5, {
    experimentId,
    featureId: experiment.featureId,
    reason,
  });

  logger.info(`Experiment ${experimentId} rolled back: ${reason}`);
}

// ============================================================================
// Helpers
// ============================================================================

function computeTotalChangePct(
  baseline: Record<string, number>,
  current: Record<string, number>,
  bounds: Record<string, ParameterBound>,
): number {
  let totalRangePct = 0;
  let count = 0;

  for (const [param, baseValue] of Object.entries(baseline)) {
    const currValue = current[param];
    if (currValue === undefined || currValue === baseValue) continue;

    const bound = bounds[param];
    if (!bound) continue;

    const range = bound.max - bound.min;
    if (range === 0) continue;

    totalRangePct += Math.abs(currValue - baseValue) / range;
    count++;
  }

  return count > 0 ? totalRangePct / count : 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
