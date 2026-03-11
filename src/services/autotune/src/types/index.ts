// ============================================================================
// AutoTune Service — TypeScript Interfaces & Constants
// Karpathy-inspired iterate → evaluate → keep/discard optimization loop
// ============================================================================

// ============================================================================
// Feature Interface — Each tunable feature implements this
// ============================================================================

export interface AutoTuneFeature {
  featureId: string;
  displayName: string;

  /** Capture current parameter values and proxy metrics as baseline */
  captureBaseline(): Promise<BaselineCapture>;

  /** Propose a single parameter change (Gaussian perturbation) */
  proposeChange(
    currentParams: Record<string, number>,
    history: StepHistory[],
  ): Promise<ParamChange>;

  /** Apply a parameter change via Redis override */
  applyChange(paramName: string, value: number): Promise<void>;

  /** Get the evaluation window in milliseconds */
  getEvaluationWindowMs(): number;

  /** Measure current proxy metrics */
  measureMetrics(): Promise<Record<string, number>>;

  /** Compare baseline vs candidate metrics — positive = improvement */
  compareMetrics(
    baseline: Record<string, number>,
    candidate: Record<string, number>,
  ): number;

  /** Revert a parameter change (clear Redis override) */
  revertChange(paramName: string, originalValue: number): Promise<void>;

  /** Get all parameter bounds for safety validation */
  getParameterBounds(): Record<string, ParameterBound>;

  /** Get sum-to-1 constraint groups (e.g., pillar weights must sum to 1) */
  getSumConstraints(): SumConstraintGroup[];
}

// ============================================================================
// Data Types
// ============================================================================

export interface BaselineCapture {
  params: Record<string, number>;
  metrics: Record<string, number>;
}

export interface ParamChange {
  paramName: string;
  oldValue: number;
  newValue: number;
  reason: string;
}

export interface ParameterBound {
  min: number;
  max: number;
  description?: string;
}

export interface SumConstraintGroup {
  name: string;
  params: string[];
  targetSum: number;
}

export interface StepHistory {
  stepNumber: number;
  paramName: string;
  oldValue: number;
  newValue: number;
  accepted: boolean;
  improvementPct: number;
}

// ============================================================================
// Experiment Types
// ============================================================================

export type ExperimentStatus =
  | 'pending'
  | 'running'
  | 'evaluating'
  | 'proposed'
  | 'approved'
  | 'rejected'
  | 'rolled_back'
  | 'completed'
  | 'failed';

export type StepAction = 'perturb' | 'evaluate' | 'apply' | 'rollback';

export interface ExperimentCreateInput {
  featureId: string;
  description?: string;
  orgDid?: string;
  maxSteps?: number;
  dryRun?: boolean;
}

export interface ExperimentResult {
  experimentId: string;
  featureId: string;
  status: ExperimentStatus;
  stepsTotal: number;
  stepsAccepted: number;
  improvementPct: number;
  baselineMetrics: Record<string, number>;
  candidateMetrics: Record<string, number>;
  proposedChanges: Record<string, { old: number; new: number }>;
}

// ============================================================================
// Safety Types
// ============================================================================

export interface BoundViolation {
  paramName: string;
  proposedValue: number;
  min: number;
  max: number;
}

export interface SafetyCheckResult {
  valid: boolean;
  violations: BoundViolation[];
  clampedValue?: number;
}

// ============================================================================
// Feature IDs
// ============================================================================

export const FEATURE_IDS = {
  TRUST_PARAMS: 'trust_params',
  SKILL_OPTIMIZER: 'skill_optimizer',
  ANOMALY_TUNER: 'anomaly_tuner',
  GOV_CALIBRATOR: 'gov_calibrator',
} as const;

export type FeatureId = typeof FEATURE_IDS[keyof typeof FEATURE_IDS];

// ============================================================================
// Constants
// ============================================================================

/** Max percentage change per single step (20%) */
export const MAX_STEP_CHANGE_PCT = 0.20;

/** Max cumulative change per experiment (50% of range) */
export const MAX_EXPERIMENT_RANGE_PCT = 0.50;

/** Default perturbation sigma (5%) */
export const DEFAULT_SIGMA = 0.05;

/** Minimum sigma (shrinks as experiments succeed) */
export const MIN_SIGMA = 0.01;

/** Sigma decay factor on accepted steps */
export const SIGMA_DECAY = 0.95;

/** Auto-rollback threshold — revert if metrics degrade more than 10% */
export const AUTO_ROLLBACK_THRESHOLD = -0.10;

/** Auto-approve threshold — apply without HITL if total change < 2% */
export const AUTO_APPROVE_THRESHOLD = 0.02;

// ============================================================================
// Redis Key Patterns
// ============================================================================

export const REDIS_KEYS = {
  /** Override prefix per feature: dat:autotune:override:{feature}:{param} */
  OVERRIDE_PREFIX: 'dat:autotune:override',

  /** Experiment lock per feature: dat:autotune:lock:{featureId} */
  LOCK_PREFIX: 'dat:autotune:lock',

  /** Feature summary cache: dat:autotune:summary:{featureId} */
  SUMMARY_PREFIX: 'dat:autotune:summary',
} as const;

// ============================================================================
// Worker Constants
// ============================================================================

export const WORKER_CONFIG = {
  [FEATURE_IDS.TRUST_PARAMS]: {
    interval: 4 * 60 * 60 * 1000,     // 4 hours
    startupDelay: 2 * 60 * 1000,       // 2 min
    lockKey: 'dat:autotune:lock:trust_params',
    lockTtl: 3600,                      // 1 hour
  },
  [FEATURE_IDS.SKILL_OPTIMIZER]: {
    interval: 1 * 60 * 60 * 1000,     // 1 hour
    startupDelay: 2.5 * 60 * 1000,     // 2.5 min
    lockKey: 'dat:autotune:lock:skill_optimizer',
    lockTtl: 1800,                      // 30 min
  },
  [FEATURE_IDS.ANOMALY_TUNER]: {
    interval: 2 * 60 * 60 * 1000,     // 2 hours
    startupDelay: 3 * 60 * 1000,       // 3 min
    lockKey: 'dat:autotune:lock:anomaly_tuner',
    lockTtl: 3600,                      // 1 hour
  },
  [FEATURE_IDS.GOV_CALIBRATOR]: {
    interval: 30 * 60 * 1000,         // 30 min
    startupDelay: 3.5 * 60 * 1000,     // 3.5 min
    lockKey: 'dat:autotune:lock:gov_calibrator',
    lockTtl: 900,                       // 15 min
  },
} as const;

// ============================================================================
// SIEM Event Types
// ============================================================================

export const SIEM_EVENTS = {
  EXPERIMENT_STARTED: 'autotune_experiment_started',
  STEP_ACCEPTED: 'autotune_step_accepted',
  STEP_REJECTED: 'autotune_step_rejected',
  EXPERIMENT_PROPOSED: 'autotune_experiment_proposed',
  EXPERIMENT_APPROVED: 'autotune_experiment_approved',
  EXPERIMENT_REJECTED: 'autotune_experiment_rejected',
  EXPERIMENT_AUTO_APPROVED: 'autotune_experiment_auto_approved',
  ROLLBACK: 'autotune_rollback',
  AUTO_ROLLBACK: 'autotune_auto_rollback',
} as const;
