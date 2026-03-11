// ============================================================================
// AutoTune Admin Routes — Config + Metrics endpoints for skills & governance
// Called by autotune-service metricsCollector to read baselines and proxy metrics
// ============================================================================

import { Router, Request, Response } from 'express';
import { requireAdmin } from '../middleware/auth';
import { redis } from '../lib/redis';
import { prisma } from '../lib/prisma';
import { logger } from '../index';
import {
  SandboxLevel,
  SANDBOX_LEVELS,
  APPROVAL_TIMEOUT_MS,
  MAX_APPROVAL_FAILURES_PER_TOOL,
  MAX_DELEGATION_DEPTH,
  MIN_DELEGATEE_TRUST,
  MAX_CONCURRENT_DELEGATIONS,
  NEGOTIATION_MAX_ROUNDS,
  NEGOTIATION_TIMEOUT_MS,
  COUNTER_ACCEPT_RATIO,
  COUNTER_OFFER_RATIO,
} from '../types';

// ============================================================================
// Redis Override Keys
// ============================================================================

const SKILL_OVERRIDE_PREFIX = 'dat:autotune:override:skill';
const GOV_OVERRIDE_PREFIX = 'dat:autotune:override:gov';

// ============================================================================
// Skills Admin Router — mounted at /api/v1/agent/skills
// ============================================================================

export const skillsAdminRouter = Router();

// -- Default skill parameters (source of truth for baselines) ----------------

const SKILL_PARAM_DEFAULTS: Record<string, number> = {
  safeFetchTimeoutMs: 5000,
  firecrawlTimeoutMs: 12000,
  totalPerUrlBudgetMs: 12000,
  searchMaxResults: 5,
  scrapeMaxUrls: 3,
  minListingConfidence: 0.50,
  maxListingsPerSource: 15,
  toolResultCacheTtl: 300,
  skillMaxSteps: 10,
  skillCodeMaxChars: 1000,
  skillMaxPerOrg: 20,
  skillExpiryDays: 30,
};

const SKILL_PARAM_NAMES = Object.keys(SKILL_PARAM_DEFAULTS);

/**
 * GET /config — Current skill pipeline parameters with Redis overrides merged
 */
skillsAdminRouter.get('/config', async (req: Request, res: Response) => {
  try {
    if (!(await requireAdmin(req, res))) return;

    // Batch-read all overrides in one round-trip
    const keys = SKILL_PARAM_NAMES.map(p => `${SKILL_OVERRIDE_PREFIX}:${p}`);
    const values = await redis.mget(...keys);

    const config: Record<string, number> = {};
    for (let i = 0; i < SKILL_PARAM_NAMES.length; i++) {
      const param = SKILL_PARAM_NAMES[i];
      config[param] = values[i] !== null ? parseFloat(values[i]!) : SKILL_PARAM_DEFAULTS[param];
    }

    res.json({ success: true, config });
  } catch (err: any) {
    logger.error('Skills config error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/**
 * GET /metrics — Proxy metrics for skill optimizer tuner
 *
 * Computes over the last 30 minutes:
 *   - taskCompletionRate: completed / (completed + failed)
 *   - executionLatencyP50: median task duration in ms
 *   - executionLatencyP95: 95th percentile task duration in ms
 *   - resultCompleteness: fraction of completed tasks with non-empty result
 *   - llmRetryRate: fraction of tasks that hit max iterations (iteration limit)
 */
skillsAdminRouter.get('/metrics', async (req: Request, res: Response) => {
  try {
    if (!(await requireAdmin(req, res))) return;

    const since = new Date(Date.now() - 30 * 60 * 1000); // last 30 min

    // Fetch completed + failed tasks in the window
    const tasks = await prisma.agentTask.findMany({
      where: {
        updatedAt: { gte: since },
        status: { in: ['completed', 'failed'] },
        // Exclude delegated sub-tasks — they're internal plumbing
        delegatorDid: null,
      },
      select: {
        id: true,
        status: true,
        result: true,
        createdAt: true,
        completedAt: true,
        maxIterations: true,
        currentIteration: true,
      },
    });

    const completed = tasks.filter(t => t.status === 'completed');
    const failed = tasks.filter(t => t.status === 'failed');
    const total = completed.length + failed.length;

    // --- taskCompletionRate ---
    const taskCompletionRate = total > 0 ? completed.length / total : 0;

    // --- Latency percentiles (completed tasks only) ---
    const durations = completed
      .filter(t => t.completedAt && t.createdAt)
      .map(t => new Date(t.completedAt!).getTime() - new Date(t.createdAt).getTime())
      .sort((a, b) => a - b);

    const executionLatencyP50 = percentile(durations, 0.50);
    const executionLatencyP95 = percentile(durations, 0.95);

    // --- resultCompleteness ---
    const withResult = completed.filter(t => t.result && t.result.trim().length > 0).length;
    const resultCompleteness = completed.length > 0 ? withResult / completed.length : 0;

    // --- llmRetryRate (tasks that hit iteration limit ≈ maxIterations) ---
    const hitLimit = tasks.filter(t =>
      t.maxIterations && t.currentIteration && t.currentIteration >= t.maxIterations
    ).length;
    const llmRetryRate = total > 0 ? hitLimit / total : 0;

    res.json({
      success: true,
      data: {
        taskCompletionRate: round4(taskCompletionRate),
        executionLatencyP50: Math.round(executionLatencyP50),
        executionLatencyP95: Math.round(executionLatencyP95),
        resultCompleteness: round4(resultCompleteness),
        llmRetryRate: round4(llmRetryRate),
      },
      meta: {
        windowMinutes: 30,
        totalTasks: total,
        completedTasks: completed.length,
        failedTasks: failed.length,
      },
    });
  } catch (err: any) {
    logger.error('Skills metrics error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Governance Admin Router — mounted at /api/v1/agent/governance
// ============================================================================

export const governanceAdminRouter = Router();

// -- Default governance parameters -------------------------------------------

const GOV_PARAM_DEFAULTS: Record<string, number> = {
  sandboxStrictMaxTrust: SANDBOX_LEVELS.STRICT.maxTrust,       // 30
  sandboxAdaptiveMaxTrust: SANDBOX_LEVELS.ADAPTIVE.maxTrust,   // 70
  strictMaxIterations: SANDBOX_LEVELS.STRICT.maxIterations,    // 3
  adaptiveMaxIterations: SANDBOX_LEVELS.ADAPTIVE.maxIterations, // 20
  openMaxIterations: SANDBOX_LEVELS.OPEN.maxIterations,        // 25
  approvalTimeoutMinutes: Math.round(APPROVAL_TIMEOUT_MS / 60000), // 5
  maxApprovalFailures: MAX_APPROVAL_FAILURES_PER_TOOL,         // 2
  minDelegateeTrust: MIN_DELEGATEE_TRUST,                      // 50
  maxDelegationDepth: MAX_DELEGATION_DEPTH,                    // 3
  maxConcurrentDelegations: MAX_CONCURRENT_DELEGATIONS,        // 5
  fleetTrustThreshold: parseInt(process.env.FLEET_TRUST_THRESHOLD || '50', 10),
  negotiationMaxRounds: NEGOTIATION_MAX_ROUNDS,                // 3
  negotiationTimeoutMs: NEGOTIATION_TIMEOUT_MS,                // 60000
  counterAcceptRatio: COUNTER_ACCEPT_RATIO,                    // 0.80
  counterOfferRatio: COUNTER_OFFER_RATIO,                      // 0.90
};

const GOV_PARAM_NAMES = Object.keys(GOV_PARAM_DEFAULTS);

/**
 * GET /config — Current governance parameters with Redis overrides merged
 */
governanceAdminRouter.get('/config', async (req: Request, res: Response) => {
  try {
    if (!(await requireAdmin(req, res))) return;

    const keys = GOV_PARAM_NAMES.map(p => `${GOV_OVERRIDE_PREFIX}:${p}`);
    const values = await redis.mget(...keys);

    const config: Record<string, number> = {};
    for (let i = 0; i < GOV_PARAM_NAMES.length; i++) {
      const param = GOV_PARAM_NAMES[i];
      config[param] = values[i] !== null ? parseFloat(values[i]!) : GOV_PARAM_DEFAULTS[param];
    }

    res.json({ success: true, config });
  } catch (err: any) {
    logger.error('Governance config error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/**
 * GET /metrics — Proxy metrics for governance calibrator tuner
 *
 * Computes over the last 15 minutes:
 *   - approvalResolutionRate: resolved approvals / total approvals
 *   - approvalAvgResponseMs: avg time from creation to resolution
 *   - delegationSuccessRate: successful delegations / total delegations
 *   - negotiationCompletionRate: accepted negotiations / total negotiations
 *   - taskCompletionRate: completed tasks / (completed + failed)
 */
governanceAdminRouter.get('/metrics', async (req: Request, res: Response) => {
  try {
    if (!(await requireAdmin(req, res))) return;

    const since = new Date(Date.now() - 15 * 60 * 1000); // last 15 min

    // --- Approval metrics ---
    const approvals = await prisma.taskApproval.findMany({
      where: { createdAt: { gte: since } },
      select: {
        id: true,
        status: true,
        createdAt: true,
        respondedAt: true,
      },
    });

    const resolvedApprovals = approvals.filter(a => a.status === 'approved' || a.status === 'rejected');
    const approvalResolutionRate = approvals.length > 0
      ? resolvedApprovals.length / approvals.length
      : 0;

    const approvalDurations = resolvedApprovals
      .filter(a => a.respondedAt && a.createdAt)
      .map(a => new Date(a.respondedAt!).getTime() - new Date(a.createdAt).getTime());
    const approvalAvgResponseMs = approvalDurations.length > 0
      ? approvalDurations.reduce((sum, d) => sum + d, 0) / approvalDurations.length
      : 0;

    // --- Delegation metrics ---
    const delegations = await prisma.delegationRecord.findMany({
      where: { createdAt: { gte: since } },
      select: {
        id: true,
        status: true,
      },
    });

    const successfulDelegations = delegations.filter(d => d.status === 'completed');
    const failedDelegations = delegations.filter(d => d.status === 'failed');
    const totalDelegations = successfulDelegations.length + failedDelegations.length;
    const delegationSuccessRate = totalDelegations > 0
      ? successfulDelegations.length / totalDelegations
      : 0;

    // --- Negotiation metrics ---
    const negotiations = await prisma.negotiationSession.findMany({
      where: { createdAt: { gte: since } },
      select: {
        id: true,
        status: true,
      },
    });

    const acceptedNegotiations = negotiations.filter(n => n.status === 'ACCEPTED' || n.status === 'DELEGATED');
    const completedNegotiations = negotiations.filter(n =>
      n.status === 'ACCEPTED' || n.status === 'REJECTED' || n.status === 'DELEGATED' || n.status === 'EXPIRED'
    );
    const negotiationCompletionRate = completedNegotiations.length > 0
      ? acceptedNegotiations.length / completedNegotiations.length
      : 0;

    // --- Overall task completion ---
    const tasks = await prisma.agentTask.findMany({
      where: {
        updatedAt: { gte: since },
        status: { in: ['completed', 'failed'] },
        delegatorDid: null,
      },
      select: { status: true },
    });

    const completedTasks = tasks.filter(t => t.status === 'completed').length;
    const totalTasks = tasks.length;
    const taskCompletionRate = totalTasks > 0 ? completedTasks / totalTasks : 0;

    res.json({
      success: true,
      data: {
        approvalResolutionRate: round4(approvalResolutionRate),
        approvalAvgResponseMs: Math.round(approvalAvgResponseMs),
        delegationSuccessRate: round4(delegationSuccessRate),
        negotiationCompletionRate: round4(negotiationCompletionRate),
        taskCompletionRate: round4(taskCompletionRate),
      },
      meta: {
        windowMinutes: 15,
        totalApprovals: approvals.length,
        resolvedApprovals: resolvedApprovals.length,
        totalDelegations,
        totalNegotiations: negotiations.length,
        totalTasks,
      },
    });
  } catch (err: any) {
    logger.error('Governance metrics error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// Helpers
// ============================================================================

/**
 * Compute a percentile from a sorted array of numbers.
 * Returns 0 for empty arrays.
 */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil(p * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

/**
 * Round to 4 decimal places.
 */
function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

// ============================================================================
// Override Reader — used by other dat-agent modules at runtime
// ============================================================================

/**
 * Read all skill overrides from Redis in one batch.
 * Returns a map of paramName → value (only overridden params included).
 */
export async function getSkillOverrides(): Promise<Record<string, number>> {
  try {
    const keys = SKILL_PARAM_NAMES.map(p => `${SKILL_OVERRIDE_PREFIX}:${p}`);
    const values = await redis.mget(...keys);
    const overrides: Record<string, number> = {};
    for (let i = 0; i < SKILL_PARAM_NAMES.length; i++) {
      if (values[i] !== null) {
        overrides[SKILL_PARAM_NAMES[i]] = parseFloat(values[i]!);
      }
    }
    return overrides;
  } catch (err: any) {
    logger.warn('Failed to read skill overrides', { error: err.message });
    return {};
  }
}

/**
 * Read all governance overrides from Redis in one batch.
 * Returns a map of paramName → value (only overridden params included).
 */
export async function getGovernanceOverrides(): Promise<Record<string, number>> {
  try {
    const keys = GOV_PARAM_NAMES.map(p => `${GOV_OVERRIDE_PREFIX}:${p}`);
    const values = await redis.mget(...keys);
    const overrides: Record<string, number> = {};
    for (let i = 0; i < GOV_PARAM_NAMES.length; i++) {
      if (values[i] !== null) {
        overrides[GOV_PARAM_NAMES[i]] = parseFloat(values[i]!);
      }
    }
    return overrides;
  } catch (err: any) {
    logger.warn('Failed to read governance overrides', { error: err.message });
    return {};
  }
}

/**
 * Get effective value for a single skill parameter (override or default).
 */
export function getSkillDefault(param: string): number {
  return SKILL_PARAM_DEFAULTS[param] ?? 0;
}

/**
 * Get effective value for a single governance parameter (override or default).
 */
export function getGovernanceDefault(param: string): number {
  return GOV_PARAM_DEFAULTS[param] ?? 0;
}

// ============================================================================
// Override-aware sandbox helpers
// Used by orchestrator, delegationService, etc. to apply autotune overrides
// to sandbox level thresholds and iteration limits at runtime.
// ============================================================================

/**
 * Determine sandbox level using autotune-overridden trust thresholds.
 * Falls back to compiled defaults when no overrides are present.
 */
export function getOverriddenSandboxLevel(
  trustScore: number,
  overrides: Record<string, number>,
): SandboxLevel {
  const adaptiveMax = overrides.sandboxAdaptiveMaxTrust ?? SANDBOX_LEVELS.ADAPTIVE.maxTrust;
  const strictMax = overrides.sandboxStrictMaxTrust ?? SANDBOX_LEVELS.STRICT.maxTrust;
  if (trustScore >= adaptiveMax) return 'OPEN';
  if (trustScore >= strictMax) return 'ADAPTIVE';
  return 'STRICT';
}

/**
 * Get max iterations for a sandbox level using autotune-overridden values.
 * Falls back to compiled defaults when no overrides are present.
 */
export function getOverriddenMaxIterations(
  sandboxLevel: SandboxLevel,
  overrides: Record<string, number>,
): number {
  switch (sandboxLevel) {
    case 'STRICT': return overrides.strictMaxIterations ?? SANDBOX_LEVELS.STRICT.maxIterations;
    case 'ADAPTIVE': return overrides.adaptiveMaxIterations ?? SANDBOX_LEVELS.ADAPTIVE.maxIterations;
    case 'OPEN': return overrides.openMaxIterations ?? SANDBOX_LEVELS.OPEN.maxIterations;
  }
}
