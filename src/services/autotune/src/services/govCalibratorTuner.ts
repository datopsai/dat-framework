// ============================================================================
// Governance Calibrator Self-Tuning — AutoTuneFeature implementation
// Tunes ~15 params in the dat-agent governance pipeline
// ============================================================================

import { redis } from '../lib/redis.js';
import { logger } from '../index.js';
import { fetchGovernanceMetrics, fetchGovernanceConfig } from './metricsCollector.js';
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
// Parameter Definitions — All tunable governance params
// ============================================================================

const PARAMETER_BOUNDS: Record<string, ParameterBound> = {
  // Sandbox trust boundaries (monotonic: strict < adaptive)
  sandboxStrictMaxTrust:    { min: 20, max: 40, description: 'STRICT sandbox max trust threshold' },
  sandboxAdaptiveMaxTrust:  { min: 60, max: 80, description: 'ADAPTIVE sandbox max trust threshold' },

  // Iteration limits per sandbox level
  strictMaxIterations:    { min: 2,  max: 5,  description: 'Max iterations in STRICT sandbox' },
  adaptiveMaxIterations:  { min: 15, max: 30, description: 'Max iterations in ADAPTIVE sandbox' },
  openMaxIterations:      { min: 20, max: 40, description: 'Max iterations in OPEN sandbox' },

  // Approval settings
  approvalTimeoutMinutes: { min: 5,  max: 30, description: 'HITL approval timeout in minutes' },
  maxApprovalFailures:    { min: 1,  max: 5,  description: 'Max consecutive approval failures before task abort' },

  // Delegation settings
  minDelegateeTrust:         { min: 30, max: 60,  description: 'Minimum trust for delegation target' },
  maxDelegationDepth:        { min: 2,  max: 5,   description: 'Max delegation chain depth' },
  maxConcurrentDelegations:  { min: 3,  max: 10,  description: 'Max concurrent delegations per task' },

  // Fleet trust
  fleetTrustThreshold: { min: 30, max: 60, description: 'Min trust for fleet agent auto-discovery' },

  // Negotiation settings
  negotiationMaxRounds:   { min: 2,     max: 5,      description: 'Max negotiation rounds' },
  negotiationTimeoutMs:   { min: 30000, max: 120000,  description: 'Negotiation timeout in ms' },

  // Counter-offer ratios (monotonic: accept < offer)
  counterAcceptRatio: { min: 0.70, max: 0.95, description: 'Counter-offer acceptance ratio' },
  counterOfferRatio:  { min: 0.80, max: 0.98, description: 'Counter-offer offer ratio' },
};

// ============================================================================
// Default parameter values
// ============================================================================

const DEFAULT_PARAMS: Record<string, number> = {
  sandboxStrictMaxTrust: 30,
  sandboxAdaptiveMaxTrust: 70,
  strictMaxIterations: 3,
  adaptiveMaxIterations: 20,
  openMaxIterations: 25,
  approvalTimeoutMinutes: 15,
  maxApprovalFailures: 2,
  minDelegateeTrust: 50,
  maxDelegationDepth: 3,
  maxConcurrentDelegations: 5,
  fleetTrustThreshold: 50,
  negotiationMaxRounds: 3,
  negotiationTimeoutMs: 60000,
  counterAcceptRatio: 0.80,
  counterOfferRatio: 0.90,
};

// Params that must be integers
const INTEGER_PARAMS = new Set([
  'sandboxStrictMaxTrust', 'sandboxAdaptiveMaxTrust',
  'strictMaxIterations', 'adaptiveMaxIterations', 'openMaxIterations',
  'approvalTimeoutMinutes', 'maxApprovalFailures',
  'minDelegateeTrust', 'maxDelegationDepth', 'maxConcurrentDelegations',
  'fleetTrustThreshold',
  'negotiationMaxRounds', 'negotiationTimeoutMs',
]);

// ============================================================================
// Monotonic Constraint Groups
// ============================================================================

const SUM_CONSTRAINTS: SumConstraintGroup[] = [];

const MONOTONIC_GROUPS = [
  ['sandboxStrictMaxTrust', 'sandboxAdaptiveMaxTrust'],
  ['counterAcceptRatio', 'counterOfferRatio'],
];

// ============================================================================
// Metric Weights for comparison (positive = improvement)
// ============================================================================

const METRIC_WEIGHTS: Record<string, { weight: number; direction: 'lower' | 'higher'; target?: number }> = {
  approvalResolutionRate:    { weight: 0.25, direction: 'higher', target: 0.90 },
  approvalAvgResponseMs:     { weight: 0.20, direction: 'lower',  target: 120000 },
  delegationSuccessRate:     { weight: 0.25, direction: 'higher', target: 0.80 },
  negotiationCompletionRate: { weight: 0.15, direction: 'higher', target: 0.70 },
  taskCompletionRate:        { weight: 0.15, direction: 'higher', target: 0.85 },
};

// ============================================================================
// Governance Calibrator Feature Implementation
// ============================================================================

export class GovCalibratorTuner implements AutoTuneFeature {
  featureId = FEATURE_IDS.GOV_CALIBRATOR;
  displayName = 'Governance Calibrator';

  private sigma = DEFAULT_SIGMA;

  // --------------------------------------------------------------------------
  // Capture baseline — read current config + metrics from dat-agent service
  // --------------------------------------------------------------------------

  async captureBaseline(): Promise<BaselineCapture> {
    const remoteConfig = await fetchGovernanceConfig();
    const metrics = await fetchGovernanceMetrics();

    const params = { ...DEFAULT_PARAMS };

    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      if (remoteConfig[paramName] !== undefined) {
        params[paramName] = remoteConfig[paramName];
      }
    }

    // Also check for any active Redis overrides
    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      const override = await redis.get(`${REDIS_KEYS.OVERRIDE_PREFIX}:gov:${paramName}`);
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
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:gov:${paramName}`;
    await redis.set(key, value.toString(), 'EX', 86400);
    logger.info(`[${this.featureId}] Applied override: ${key} = ${value}`);
  }

  // --------------------------------------------------------------------------
  // Evaluation window — 15 minutes (governance actions are frequent)
  // --------------------------------------------------------------------------

  getEvaluationWindowMs(): number {
    return 15 * 60 * 1000;
  }

  // --------------------------------------------------------------------------
  // Measure current proxy metrics
  // --------------------------------------------------------------------------

  async measureMetrics(): Promise<Record<string, number>> {
    return fetchGovernanceMetrics();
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
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:gov:${paramName}`;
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
  // Get sum constraints (none for gov calibrator)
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
export const govCalibratorTuner = new GovCalibratorTuner();
