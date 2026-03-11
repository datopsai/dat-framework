// ============================================================================
// Trust Parameters Self-Tuning — AutoTuneFeature implementation
// Tunes ~20 params in the reputation service trust score pipeline
// ============================================================================

import { redis } from '../lib/redis.js';
import { logger } from '../index.js';
import { fetchReputationMetrics, fetchReputationConfig } from './metricsCollector.js';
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
// Parameter Definitions — All tunable trust score params
// ============================================================================

const PARAMETER_BOUNDS: Record<string, ParameterBound> = {
  // Pillar weights (sum to 1.0)
  reliabilityWeight:       { min: 0.10, max: 0.40, description: 'Reliability pillar weight' },
  performanceWeight:       { min: 0.10, max: 0.35, description: 'Performance pillar weight' },
  complianceWeight:        { min: 0.10, max: 0.35, description: 'Compliance pillar weight' },
  securityWeight:          { min: 0.05, max: 0.30, description: 'Security pillar weight' },
  reportingFidelityWeight: { min: 0.10, max: 0.35, description: 'Reporting fidelity pillar weight' },

  // Signal processing
  signalHalfLifeDays:   { min: 7,  max: 30,  description: 'Signal half-life decay in days' },
  signalAdjustmentCap:  { min: 5,  max: 25,  description: 'Max signal adjustment per event (±)' },
  velocityCapDailyMax:  { min: 5,  max: 20,  description: 'Max trust change per day' },

  // Cross-pillar floor/cap
  crossPillarFloor: { min: 10, max: 30, description: 'Cross-pillar minimum floor' },
  crossPillarCap:   { min: 40, max: 70, description: 'Cross-pillar maximum cap' },

  // DR tier thresholds (monotonic: low < mid < high)
  drTierLowThreshold:  { min: 60, max: 79,  description: 'DR low tier threshold' },
  drTierMidThreshold:  { min: 80, max: 94,  description: 'DR mid tier threshold' },
  drTierHighThreshold: { min: 90, max: 99,  description: 'DR high tier threshold' },

  // Reporting fidelity sub-weights (sum to 1.0)
  rfConsistencyWeight: { min: 0.20, max: 0.60, description: 'RF consistency sub-weight' },
  rfIntegrityWeight:   { min: 0.20, max: 0.60, description: 'RF integrity sub-weight' },
  rfLivenessWeight:    { min: 0.10, max: 0.40, description: 'RF liveness sub-weight' },

  // Bond multiplier
  bondMultiplierMax: { min: 0.20, max: 0.80, description: 'Max bond trust multiplier' },
  bondCap:           { min: 50000, max: 200000, description: 'Bond amount cap' },

  // Gap thresholds (monotonic: warning < penalty)
  gapWarningThreshold: { min: 0.20, max: 0.50, description: 'Gap warning threshold' },
  gapPenaltyThreshold: { min: 0.40, max: 0.70, description: 'Gap penalty threshold' },
};

// ============================================================================
// Default parameter values
// ============================================================================

const DEFAULT_PARAMS: Record<string, number> = {
  reliabilityWeight: 0.25,
  performanceWeight: 0.20,
  complianceWeight: 0.20,
  securityWeight: 0.15,
  reportingFidelityWeight: 0.20,
  signalHalfLifeDays: 14,
  signalAdjustmentCap: 15,
  velocityCapDailyMax: 10,
  crossPillarFloor: 20,
  crossPillarCap: 50,
  drTierLowThreshold: 70,
  drTierMidThreshold: 85,
  drTierHighThreshold: 95,
  rfConsistencyWeight: 0.40,
  rfIntegrityWeight: 0.40,
  rfLivenessWeight: 0.20,
  bondMultiplierMax: 0.50,
  bondCap: 100000,
  gapWarningThreshold: 0.30,
  gapPenaltyThreshold: 0.50,
};

// Params that must be integers
const INTEGER_PARAMS = new Set([
  'signalHalfLifeDays', 'signalAdjustmentCap', 'velocityCapDailyMax',
  'crossPillarFloor', 'crossPillarCap',
  'drTierLowThreshold', 'drTierMidThreshold', 'drTierHighThreshold',
  'bondCap',
]);

// ============================================================================
// Sum-to-1 and Monotonic Constraint Groups
// ============================================================================

const SUM_CONSTRAINTS: SumConstraintGroup[] = [
  {
    name: 'pillar_weights',
    params: ['reliabilityWeight', 'performanceWeight', 'complianceWeight', 'securityWeight', 'reportingFidelityWeight'],
    targetSum: 1.0,
  },
  {
    name: 'rf_sub_weights',
    params: ['rfConsistencyWeight', 'rfIntegrityWeight', 'rfLivenessWeight'],
    targetSum: 1.0,
  },
];

const MONOTONIC_GROUPS = [
  ['drTierLowThreshold', 'drTierMidThreshold', 'drTierHighThreshold'],
  ['gapWarningThreshold', 'gapPenaltyThreshold'],
];

// ============================================================================
// Metric Weights for comparison (positive = improvement)
// ============================================================================

const METRIC_WEIGHTS: Record<string, { weight: number; direction: 'lower' | 'higher'; target?: number }> = {
  scoreDistributionEntropy: { weight: 0.25, direction: 'higher', target: 2.5 },
  goodBadSeparation:        { weight: 0.30, direction: 'higher', target: 30 },
  scoreStability:           { weight: 0.20, direction: 'lower', target: 1.0 },
  antiFarmingResistance:    { weight: 0.15, direction: 'higher', target: 80 },
  recoveryRate:             { weight: 0.10, direction: 'higher', target: 70 },
};

// ============================================================================
// Trust Params Tuner Feature Implementation
// ============================================================================

export class TrustParamsTuner implements AutoTuneFeature {
  featureId = FEATURE_IDS.TRUST_PARAMS;
  displayName = 'Trust Parameters Self-Tuning';

  private sigma = DEFAULT_SIGMA;

  // --------------------------------------------------------------------------
  // Capture baseline — read current config + metrics from reputation service
  // --------------------------------------------------------------------------

  async captureBaseline(): Promise<BaselineCapture> {
    const remoteConfig = await fetchReputationConfig();
    const metrics = await fetchReputationMetrics();

    // Merge remote config over defaults (remote may be partial)
    const params = { ...DEFAULT_PARAMS };

    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      if (remoteConfig[paramName] !== undefined) {
        params[paramName] = remoteConfig[paramName];
      }
    }

    // Also check for any active Redis overrides
    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      const override = await redis.get(`${REDIS_KEYS.OVERRIDE_PREFIX}:trust:${paramName}`);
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
    // Adapt sigma based on history
    const accepted = history.filter(h => h.accepted).length;
    if (accepted > 0) {
      this.sigma = Math.max(MIN_SIGMA, this.sigma * SIGMA_DECAY);
    }

    // Choose a parameter to perturb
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
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:trust:${paramName}`;
    await redis.set(key, value.toString(), 'EX', 86400); // 24h TTL as safety net
    logger.info(`[${this.featureId}] Applied override: ${key} = ${value}`);
  }

  // --------------------------------------------------------------------------
  // Evaluation window — time to let signals accumulate after a change
  // --------------------------------------------------------------------------

  getEvaluationWindowMs(): number {
    // 4 hours between steps (trust scores need time to demonstrate impact)
    return 4 * 60 * 60 * 1000;
  }

  // --------------------------------------------------------------------------
  // Measure current proxy metrics
  // --------------------------------------------------------------------------

  async measureMetrics(): Promise<Record<string, number>> {
    return fetchReputationMetrics();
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
  // Revert a change — Clear Redis override, restore original value
  // --------------------------------------------------------------------------

  async revertChange(paramName: string, originalValue: number): Promise<void> {
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:trust:${paramName}`;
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
  // Get sum constraints (pillar weights must sum to 1.0, RF sub-weights must sum to 1.0)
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

/** Box-Muller transform for Gaussian random number */
function gaussianRandom(): number {
  const u1 = Math.random();
  const u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

// Export singleton
export const trustParamsTuner = new TrustParamsTuner();
