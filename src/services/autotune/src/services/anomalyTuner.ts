// ============================================================================
// Anomaly Detection Self-Tuning — AutoTuneFeature implementation
// Tunes ~25 params in the anomaly-detection ML pipeline
// ============================================================================

import { redis } from '../lib/redis.js';
import { logger } from '../index.js';
import { fetchAnomalyMetrics, fetchAnomalyConfig } from './metricsCollector.js';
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

const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL || 'http://anomaly-detection-service:3008';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Parameter Definitions — All tunable anomaly detection params
// ============================================================================

const PARAMETER_BOUNDS: Record<string, ParameterBound> = {
  // Model weights (sum to 1.0)
  isolationForestWeight: { min: 0.10, max: 0.70, description: 'Isolation Forest model weight' },
  autoencoderWeight:     { min: 0.10, max: 0.70, description: 'Autoencoder model weight' },
  lstmWeight:            { min: 0.10, max: 0.70, description: 'LSTM predictor model weight' },

  // Risk thresholds (monotonic: low < medium < high < critical)
  'riskThresholds.low':      { min: 0.10, max: 0.50, description: 'Low risk threshold' },
  'riskThresholds.medium':   { min: 0.30, max: 0.70, description: 'Medium risk threshold' },
  'riskThresholds.high':     { min: 0.50, max: 0.85, description: 'High risk threshold' },
  'riskThresholds.critical': { min: 0.80, max: 0.99, description: 'Critical risk threshold' },

  // Isolation Forest hyperparams
  'if.numTrees':    { min: 50, max: 500, description: 'IF number of trees' },
  'if.sampleSize':  { min: 64, max: 512, description: 'IF sample size per tree' },

  // Autoencoder hyperparams
  'ae.epochs':       { min: 10, max: 200, description: 'AE training epochs' },
  'ae.encoderLayer0': { min: 6, max: 20, description: 'AE encoder layer 0 size' },
  'ae.encoderLayer1': { min: 3, max: 12, description: 'AE encoder layer 1 size' },
  'ae.encoderLayer2': { min: 2, max: 8, description: 'AE bottleneck layer size' },

  // LSTM hyperparams
  'lstm.hiddenSize':     { min: 8, max: 128, description: 'LSTM hidden state dimension' },
  'lstm.sequenceLength': { min: 5, max: 30, description: 'LSTM input sequence length' },
  'lstm.epochs':         { min: 10, max: 100, description: 'LSTM training epochs' },

  // Pipeline config
  minEventsForTraining: { min: 50, max: 500, description: 'Min events before training' },
  retrainInterval:      { min: 6, max: 72, description: 'Retrain interval in hours' },
};

// ============================================================================
// Default parameter values (matches anomalyPipeline.ts DEFAULT_CONFIG)
// ============================================================================

const DEFAULT_PARAMS: Record<string, number> = {
  isolationForestWeight: 0.40,
  autoencoderWeight: 0.35,
  lstmWeight: 0.25,
  'riskThresholds.low': 0.30,
  'riskThresholds.medium': 0.50,
  'riskThresholds.high': 0.70,
  'riskThresholds.critical': 0.90,
  'if.numTrees': 100,
  'if.sampleSize': 256,
  'ae.epochs': 50,
  'ae.encoderLayer0': 10,
  'ae.encoderLayer1': 6,
  'ae.encoderLayer2': 3,
  'lstm.hiddenSize': 32,
  'lstm.sequenceLength': 10,
  'lstm.epochs': 30,
  minEventsForTraining: 100,
  retrainInterval: 24,
};

// Params that must be integers (epochs, tree counts, layer sizes, etc.)
const INTEGER_PARAMS = new Set([
  'if.numTrees', 'if.sampleSize',
  'ae.epochs', 'ae.encoderLayer0', 'ae.encoderLayer1', 'ae.encoderLayer2',
  'lstm.hiddenSize', 'lstm.sequenceLength', 'lstm.epochs',
  'minEventsForTraining', 'retrainInterval',
]);

// ============================================================================
// Sum-to-1 and Monotonic Constraint Groups
// ============================================================================

const SUM_CONSTRAINTS: SumConstraintGroup[] = [
  {
    name: 'model_weights',
    params: ['isolationForestWeight', 'autoencoderWeight', 'lstmWeight'],
    targetSum: 1.0,
  },
];

const MONOTONIC_GROUPS = [
  ['riskThresholds.low', 'riskThresholds.medium', 'riskThresholds.high', 'riskThresholds.critical'],
];

// ============================================================================
// Metric Weights for comparison (positive = improvement)
// ============================================================================

const METRIC_WEIGHTS: Record<string, { weight: number; direction: 'lower' | 'higher'; target?: number }> = {
  falsePositiveRate: { weight: 0.30, direction: 'lower', target: 0.05 },
  detectionRate:     { weight: 0.30, direction: 'higher', target: 0.80 },
  alertFatigue:      { weight: 0.20, direction: 'lower', target: 20 },
  modelAgreement:    { weight: 0.20, direction: 'higher', target: 0.60 },
};

// ============================================================================
// Anomaly Tuner Feature Implementation
// ============================================================================

export class AnomalyTuner implements AutoTuneFeature {
  featureId = FEATURE_IDS.ANOMALY_TUNER;
  displayName = 'Anomaly Detection Self-Tuning';

  private sigma = DEFAULT_SIGMA;

  // --------------------------------------------------------------------------
  // Capture baseline — read current config + metrics from anomaly service
  // --------------------------------------------------------------------------

  async captureBaseline(): Promise<BaselineCapture> {
    // Fetch current config from anomaly-detection service
    const remoteConfig = await fetchAnomalyConfig();
    const metrics = await fetchAnomalyMetrics();

    // Merge remote config over defaults (remote may be partial)
    const params = { ...DEFAULT_PARAMS };

    // Map flat config to our dot-notation keys
    if (remoteConfig.isolationForestWeight !== undefined) params.isolationForestWeight = remoteConfig.isolationForestWeight;
    if (remoteConfig.autoencoderWeight !== undefined) params.autoencoderWeight = remoteConfig.autoencoderWeight;
    if (remoteConfig.lstmWeight !== undefined) params.lstmWeight = remoteConfig.lstmWeight;
    if (remoteConfig['riskThresholds.low'] !== undefined) params['riskThresholds.low'] = remoteConfig['riskThresholds.low'];
    if (remoteConfig['riskThresholds.medium'] !== undefined) params['riskThresholds.medium'] = remoteConfig['riskThresholds.medium'];
    if (remoteConfig['riskThresholds.high'] !== undefined) params['riskThresholds.high'] = remoteConfig['riskThresholds.high'];
    if (remoteConfig['riskThresholds.critical'] !== undefined) params['riskThresholds.critical'] = remoteConfig['riskThresholds.critical'];
    if (remoteConfig.minEventsForTraining !== undefined) params.minEventsForTraining = remoteConfig.minEventsForTraining;
    if (remoteConfig.retrainInterval !== undefined) params.retrainInterval = remoteConfig.retrainInterval;

    // Also check for any active Redis overrides
    for (const paramName of Object.keys(DEFAULT_PARAMS)) {
      const override = await redis.get(`${REDIS_KEYS.OVERRIDE_PREFIX}:anomaly:${paramName}`);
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
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:anomaly:${paramName}`;
    await redis.set(key, value.toString(), 'EX', 86400); // 24h TTL as safety net
    logger.info(`[${this.featureId}] Applied override: ${key} = ${value}`);
  }

  // --------------------------------------------------------------------------
  // Evaluation window — time to let signals accumulate after a change
  // --------------------------------------------------------------------------

  getEvaluationWindowMs(): number {
    // 1 hour between steps (anomaly detection needs time to process events)
    return 60 * 60 * 1000;
  }

  // --------------------------------------------------------------------------
  // Measure current proxy metrics
  // --------------------------------------------------------------------------

  async measureMetrics(): Promise<Record<string, number>> {
    return fetchAnomalyMetrics();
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
        // Lower is better — how much closer to target are we?
        const baseDist = Math.abs(baseVal - target);
        const candDist = Math.abs(candVal - target);
        improvement = baseDist > 0 ? (baseDist - candDist) / baseDist : 0;
      } else {
        // Higher is better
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
    const key = `${REDIS_KEYS.OVERRIDE_PREFIX}:anomaly:${paramName}`;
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
  // Get sum constraints (model weights must sum to 1.0)
  // --------------------------------------------------------------------------

  getSumConstraints(): SumConstraintGroup[] {
    return SUM_CONSTRAINTS;
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  /**
   * Select which parameter to perturb.
   * Prefers params that haven't been tried recently, or those that showed promise.
   */
  private selectParam(paramNames: string[], history: StepHistory[]): string {
    // Track which params have been tried recently
    const recentlyTried = new Set(history.slice(-5).map(h => h.paramName));
    const untried = paramNames.filter(p => !recentlyTried.has(p));

    if (untried.length > 0) {
      // Prefer untried params
      return untried[Math.floor(Math.random() * untried.length)];
    }

    // Otherwise, prefer params that have shown improvement
    const improvementMap = new Map<string, number>();
    for (const step of history) {
      const prev = improvementMap.get(step.paramName) || 0;
      if (step.accepted) {
        improvementMap.set(step.paramName, prev + step.improvementPct);
      }
    }

    // Weighted random selection biased toward promising params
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
export const anomalyTuner = new AnomalyTuner();
