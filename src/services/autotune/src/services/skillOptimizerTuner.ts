// ============================================================================
// Skill Optimizer Self-Tuning — AutoTuneFeature implementation
// Tunes ~12 params in the dat-agent compound skill pipeline
// ============================================================================

import { redis } from '../lib/redis.js';
import { logger } from '../index.js';
import { fetchSkillMetrics, fetchSkillConfig } from './metricsCollector.js';
import {
  AutoTuneFeature,
  BaselineCapture,
  ParamChange,
  ParameterBound,
  SumConstraintGroup,
  StepHistory,
  FEATURE_IDS,
  REDIS_KEYS,
  DEFAULT_SIGMA,
  MIN_SIGMA,
  SIGMA_DECAY,
} from '../types/index.js';

// ============================================================================
// Parameter Definitions — All tunable skill pipeline params
// ============================================================================

const PARAMETER_BOUNDS: Record<string, ParameterBound> = {
  safeFetchTimeoutMs:    { min: 3000,  max: 10000,  description: 'safeFetch timeout in ms' },
  firecrawlTimeoutMs:    { min: 8000,  max: 20000,  description: 'Firecrawl timeout in ms' },
  totalPerUrlBudgetMs:   { min: 8000,  max: 20000,  description: 'Total per-URL budget in ms' },
  searchMaxResults:      { min: 3,     max: 10,     description: 'Max search results per query' },
  scrapeMaxUrls:         { min: 2,     max: 8,      description: 'Max URLs to scrape per skill' },
  minListingConfidence:  { min: 0.30,  max: 0.80,   description: 'Min confidence for listing extraction' },
  maxListingsPerSource:  { min: 5,     max: 30,     description: 'Max listings per source' },
  toolResultCacheTtl:    { min: 60,    max: 600,    description: 'Tool result cache TTL in seconds' },
  skillMaxSteps:         { min: 5,     max: 20,     description: 'Max steps per skill execution' },
  skillCodeMaxChars:     { min: 200,   max: 1000,   description: 'Max chars for skill code blocks' },
  skillMaxPerOrg:        { min: 10,    max: 50,     description: 'Max dynamic skills per org' },
  skillExpiryDays:       { min: 14,    max: 60,     description: 'Dynamic skill expiry in days' },
};

// ============================================================================
// Default parameter values
// ============================================================================

const DEFAULT_PARAMS: Record<string, number> = {
  safeFetchTimeoutMs: 5000,
  firecrawlTimeoutMs: 12000,
  totalPerUrlBudgetMs: 12000,
  searchMaxResults: 5,
  scrapeMaxUrls: 3,
  minListingConfidence: 0.50,
  maxListingsPerSource: 15,
  toolResultCacheTtl: 300,
  skillMaxSteps: 10,
  skillCodeMaxChars: 500,
  skillMaxPerOrg: 20,
  skillExpiryDays: 30,
};

// All params are integers for skill optimizer
const INTEGER_PARAMS = new Set([
  'safeFetchTimeoutMs', 'firecrawlTimeoutMs', 'totalPerUrlBudgetMs',
  'searchMaxResults', 'scrapeMaxUrls', 'maxListingsPerSource',
  'toolResultCacheTtl', 'skillMaxSteps', 'skillCodeMaxChars',
  'skillMaxPerOrg', 'skillExpiryDays',
]);

// ============================================================================
// No sum constraints or monotonic groups for skill optimizer
// ============================================================================

const SUM_CONSTRAINTS: SumConstraintGroup[] = [];

// ============================================================================
// Metric Weights for comparison (positive = improvement)
// ============================================================================

const METRIC_WEIGHTS: Record<string, { weight: number; direction: 'lower' | 'higher'; target?: number }> = {
  taskCompletionRate:   { weight: 0.30, direction: 'higher', target: 0.85 },
  executionLatencyP50:  { weight: 0.20, direction: 'lower',  target: 15000 },
  executionLatencyP95:  { weight: 0.15, direction: 'lower',  target: 45000 },
  resultCompleteness:   { weight: 0.20, direction: 'higher', target: 0.80 },
  llmRetryRate:         { weight: 0.15, direction: 'lower',  target: 0.05 },
};

// ============================================================================
// Skill Optimizer Feature Implementation
// ============================================================================

export class SkillOptimizerTuner implements AutoTuneFeature {
  featureId = FEATURE_IDS.SKILL_OPTIMIZER;
  displayName = 'Compound Skill Optimizer';

  private sigma = DEFAULT_SIGMA;

  // --------------------------------------------------------------------------
  // Capture baseline — read current config + metrics from dat-agent service
  // --------------------------------------------------------------------------

  async captureBaseline(): Promise<BaselineCapture> {
    const remoteConfig = await fetchSkillConfig();
    const metrics = await fetchSkillMetrics();

    // Merge remote config over defaults (remote may be partial)
    const params = { ...DEFAULT_PARAMS };

    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      if (remoteConfig[paramName] !== undefined) {
        params[paramName] = remoteConfig[paramName];
      }
    }

    // Also check for any active Redis overrides
    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      const override = await redis.get(`${REDIS_KEYS.OVERRIDE_PREFIX}:skill:${paramName}`);
      if (override !== null) {
        params[paramName] = parseFloat(override);
      }
    }

    logger.info(`[${this.featureId}] Baseline captured: ${Object.keys(params).length} params, ${Object.keys(metrics).length} metrics`);
    return { params, metrics };
  }

  // --------------------------------------------------------------------------
  // Propose a change — Gaussian perturbation with adaptive sigma
  // --------------------------------------------------------------------------

  async proposeChange(
    currentParams: Record<string, number>,
    history: StepHistory[],
  ): Promise<ParamChange> {
    const accepted = history.filter(h => h.accepted).length;
    if (accepted > 0) {
      this.sigma = Math.max(MIN_SIGMA, this.sigma * SIGMA_DECAY);
    }

    const paramNames = Object.keys(PARAMETER_BOUNDS);
    const paramName = this.selectParam(paramNames, history);
    const currentValue = currentParams[paramName] ?? DEFAULT_PARAMS[paramName];

    // Gaussian perturbation
    const noise = gaussianRandom() * this.sigma;
    let newValue = currentValue * (1 + noise);

    // Round integers
    if (INTEGER_PARAMS.has(paramName)) {
      newValue = Math.round(newValue);
    }

    // Clamp to bounds
    const bound = PARAMETER_BOUNDS[paramName];
    if (bound) {
      newValue = Math.max(bound.min, Math.min(bound.max, newValue));
    }

    return {
      paramName,
      oldValue: currentValue,
      newValue,
      reason: `Gaussian perturbation σ=${this.sigma.toFixed(4)}: ${currentValue.toFixed(4)} → ${newValue.toFixed(4)}`,
    };
  }

  // --------------------------------------------------------------------------
  // Apply a change — Write Redis override key
  // --------------------------------------------------------------------------

  async applyChange(paramName: string, value: number): Promise<void> {
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:skill:${paramName}`;
    await redis.set(key, value.toString(), 'EX', 86400);
    logger.info(`[${this.featureId}] Applied override: ${key} = ${value}`);
  }

  // --------------------------------------------------------------------------
  // Evaluation window — 30 minutes (skills execute frequently)
  // --------------------------------------------------------------------------

  getEvaluationWindowMs(): number {
    return 30 * 60 * 1000;
  }

  // --------------------------------------------------------------------------
  // Measure current proxy metrics
  // --------------------------------------------------------------------------

  async measureMetrics(): Promise<Record<string, number>> {
    return fetchSkillMetrics();
  }

  // --------------------------------------------------------------------------
  // Compare metrics — positive = improvement, negative = regression
  // --------------------------------------------------------------------------

  compareMetrics(
    baseline: Record<string, number>,
    candidate: Record<string, number>,
  ): number {
    let totalImprovement = 0;
    let totalWeight = 0;

    for (const [metricName, config] of Object.entries(METRIC_WEIGHTS)) {
      const baseVal = baseline[metricName] ?? 0;
      const candVal = candidate[metricName] ?? 0;
      const target = config.target ?? 0;

      let improvement: number;

      if (config.direction === 'lower') {
        const baseDist = Math.abs(baseVal - target);
        const candDist = Math.abs(candVal - target);
        improvement = baseDist > 0 ? (baseDist - candDist) / baseDist : 0;
      } else {
        const baseDist = Math.abs(target - baseVal);
        const candDist = Math.abs(target - candVal);
        improvement = baseDist > 0 ? (baseDist - candDist) / baseDist : 0;
      }

      totalImprovement += improvement * config.weight;
      totalWeight += config.weight;
    }

    return totalWeight > 0 ? totalImprovement / totalWeight : 0;
  }

  // --------------------------------------------------------------------------
  // Revert a change
  // --------------------------------------------------------------------------

  async revertChange(paramName: string, originalValue: number): Promise<void> {
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:skill:${paramName}`;
    await redis.del(key);
    logger.info(`[${this.featureId}] Reverted override: ${key} (restored ${originalValue})`);
  }

  // --------------------------------------------------------------------------
  // Get parameter bounds
  // --------------------------------------------------------------------------

  getParameterBounds(): Record<string, ParameterBound> {
    return PARAMETER_BOUNDS;
  }

  // --------------------------------------------------------------------------
  // Get sum constraints (none for skill optimizer)
  // --------------------------------------------------------------------------

  getSumConstraints(): SumConstraintGroup[] {
    return SUM_CONSTRAINTS;
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  private selectParam(paramNames: string[], history: StepHistory[]): string {
    const recentlyTried = new Set(history.slice(-5).map(h => h.paramName));
    const untried = paramNames.filter(p => !recentlyTried.has(p));

    if (untried.length > 0) {
      return untried[Math.floor(Math.random() * untried.length)];
    }

    const improvementMap = new Map<string, number>();
    for (const step of history) {
      const prev = improvementMap.get(step.paramName) || 0;
      if (step.accepted) {
        improvementMap.set(step.paramName, prev + step.improvementPct);
      }
    }

    const weights = paramNames.map(p => Math.max(1, (improvementMap.get(p) || 0) + 10));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * totalWeight;

    for (let i = 0; i < paramNames.length; i++) {
      r -= weights[i];
      if (r <= 0) return paramNames[i];
    }

    return paramNames[Math.floor(Math.random() * paramNames.length)];
  }
}

// ============================================================================
// Helpers
// ============================================================================

function gaussianRandom(): number {
  const u1 = Math.random();
  const u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

// Export singleton
export const skillOptimizerTuner = new SkillOptimizerTuner();
