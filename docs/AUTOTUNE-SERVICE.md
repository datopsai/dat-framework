# AutoTune Service — Technical Documentation

> Karpathy-inspired automated parameter optimization for the DAT platform.
> Version 2.0.0 | Port 3020 | All 4 Features Deployed

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Database Schema](#database-schema)
4. [Core Experiment Loop](#core-experiment-loop)
5. [Safety Mechanisms](#safety-mechanisms)
6. [Feature 1: Anomaly Detection Self-Tuning](#feature-1-anomaly-detection-self-tuning)
7. [Feature 2: Trust Parameter AutoTune](#feature-2-trust-parameter-autotune)
8. [Feature 3: Skill Optimizer](#feature-3-skill-optimizer)
9. [Feature 4: Governance Calibrator](#feature-4-governance-calibrator)
10. [Metrics Collection](#metrics-collection)
11. [Background Workers](#background-workers)
12. [API Reference](#api-reference)
13. [Redis Key Reference](#redis-key-reference)
14. [SIEM Events](#siem-events)
15. [Dashboard UI](#dashboard-ui)
16. [Infrastructure](#infrastructure)
17. [Configuration](#configuration)
18. [Verification Checklist](#verification-checklist)

---

## Overview

Inspired by Andrej Karpathy's "autoresearch" system — an automated agent optimization loop that found real improvements (11% "Time to GPT-2" improvement) by iterating on hyperparameters, measuring proxy metrics, keeping improvements and discarding regressions.

The DAT platform has 65 tunable parameters across anomaly detection, trust scoring, compound skills, and governance policies that are currently hardcoded. The AutoTune service systematically optimizes these parameters using the same iterate-evaluate-keep/discard pattern.

### Design Principles

1. **Non-invasive**: Target services read Redis overrides at runtime — no code changes needed to revert
2. **Safe by default**: 10-layer safety system prevents runaway parameter drift
3. **Human-in-the-loop**: Admin approval required before applying changes (auto-approve only for < 2% total change)
4. **Observable**: Full experiment audit trail with step-by-step parameter changes, metrics, and SIEM events
5. **Graceful degradation**: If AutoTune stops, all services continue normally using hardcoded defaults (Redis overrides expire after 24h)

### 4 Feature Areas

| # | Feature | Target Service | Parameters | Evaluation Window | Status |
|---|---------|---------------|-----------|------------------|--------|
| 1 | Anomaly Detection Self-Tuning | anomaly-detection:3008 | 18 | 1 hour | Deployed |
| 2 | Trust Parameter AutoTune | reputation:3006 | 20 | 4 hours | Deployed |
| 3 | Skill Optimizer | dat-agent:3018 | 12 | 30 minutes | Deployed |
| 4 | Governance Calibrator | dat-agent:3018 | 15 | 15 minutes | Deployed |

---

## Architecture

### Service Layout

```
src/services/autotune/
  src/
    index.ts                        # Express 5 app, route mounting, seed 4 FeatureConfigs, start/stop 4 workers
    types/index.ts                  # All TypeScript interfaces, constants, FEATURE_IDS, WORKER_CONFIG, SIEM_EVENTS
    lib/
      prisma.ts                     # PrismaPg singleton (dat_autotune database)
      redis.ts                      # ioredis client with retry strategy
      auth.ts                       # Auth DI from @dat/identity-common
      session.ts                    # Redis session storage
    routes/
      experiments.ts                # CRUD + approve/reject/rollback (6 routes)
      features.ts                   # Per-feature status, history, config, metrics (7 routes)
      health.ts                     # Health check (Prisma + Redis)
    services/
      experimentEngine.ts           # Core iterate-evaluate-keep/discard loop
      anomalyTuner.ts               # Feature 1: anomaly detection parameters (18 params)
      trustParamsTuner.ts           # Feature 2: trust scoring parameters (20 params)
      skillOptimizerTuner.ts        # Feature 3: compound skill parameters (12 params)
      govCalibratorTuner.ts         # Feature 4: governance parameters (15 params)
      metricsCollector.ts           # Proxy metric + config collection from target services (8 functions)
      safetyGuard.ts                # Bounds, rollback, sum/monotonic constraints
      siemForwarder.ts              # SIEM event forwarding to org-webhook
    workers/
      anomalyWorker.ts              # 2h interval background worker
      trustParamsWorker.ts          # 4h interval background worker
      skillOptimizerWorker.ts       # 1h interval background worker
      govCalibratorWorker.ts        # 30min interval background worker
  prisma/
    schema.prisma                   # 4 models: Experiment, ExperimentStep, ParameterSnapshot, FeatureConfig
  prisma.config.ts                  # Prisma 7 defineConfig
  Dockerfile                        # Multi-stage build (deps -> builder -> runner)
  tsconfig.json                     # ESM module, target ES2022
  package.json                      # @dat/autotune-service v1.0.0
```

### Data Flow

```
                           +---------------------+
                           |  Dashboard UI        |
                           |  (Settings/Governance)|
                           +--------+-------------+
                                    | REST API
                           +--------v-------------+
                           |  autotune-service     |
                           |  :3020                |
                           |                       |
                           |  +-----------------+  |
                           |  | Experiment Engine|  |
                           |  | (core loop)      |  |
                           |  +---+-------+------+  |
                           |      |       |          |
                           |  +---v--+ +--v--------+ |
                           |  |Safety| |Metrics    | |
                           |  |Guard | |Collector  | |
                           |  +------+ +-----------+ |
                           +--+----------+-----------+
                  Write       |          | Read
              overrides       |          | metrics + config
                    +---------v--+  +----v-----------------+
                    |   Redis    |  | Target Services       |
                    |  overrides |  | (anomaly:3008,        |
                    |  locks     |  |  reputation:3006,     |
                    +-----+------+  |  dat-agent:3018)      |
                          |         +----------+-----------+
                     Read |                    | Read
                 overrides |                   | overrides
                    +------v-------------------v----------+
                    |     Target Service Runtimes          |
                    |  (check Redis before using           |
                    |   hardcoded defaults)                 |
                    +--------------------------------------+
```

---

## Database Schema

Database: `dat_autotune` (PostgreSQL via PgBouncer, pool_size=3, connection limit 5)

### Experiment

Tracks a complete optimization cycle across multiple parameter perturbation steps.

| Column | Type | Description |
|--------|------|-------------|
| id | UUID (PK) | Experiment ID |
| featureId | String | Feature area: `anomaly_tuner`, `trust_params`, `skill_optimizer`, `gov_calibrator` |
| status | String | Lifecycle state (see below) |
| description | Text | Human-readable experiment description |
| orgDid | String? | Org scope (null = platform-wide) |
| baselineParams | Json | Parameter snapshot at experiment start |
| proposedParams | Json | Proposed parameter values after perturbation |
| appliedParams | Json? | Actually applied values (after safety clamping) |
| baselineMetrics | Json? | Proxy metrics at experiment start |
| candidateMetrics | Json? | Proxy metrics after perturbation |
| improvementPct | Decimal(8,4)? | Overall improvement percentage |
| boundViolations | Json? | Safety violations encountered |
| rollbackReason | Text? | Reason for rollback/rejection |
| approvedBy | String? | Admin who approved |
| approvedAt | DateTime? | Approval timestamp |
| startedAt | DateTime? | When experiment began running |
| evaluatedAt | DateTime? | When evaluation completed |
| completedAt | DateTime? | When experiment reached terminal state |
| createdAt | DateTime | Record creation time |
| updatedAt | DateTime | Last update time |

**Indexes**: `[featureId, status]`, `[orgDid, featureId]`

**Status Lifecycle**:
```
pending --> running --> evaluating --> proposed --> approved
                                   |            --> rejected
                                   |            --> rolled_back
                                   --> completed (no improvement / dry run)
                                   --> failed (error)
```

### ExperimentStep

Individual parameter perturbation and evaluation within an experiment.

| Column | Type | Description |
|--------|------|-------------|
| id | UUID (PK) | Step ID |
| experimentId | UUID (FK) | Parent experiment |
| stepNumber | Int | Sequential step number (1-based) |
| action | String | `perturb`, `evaluate`, `apply`, `rollback` |
| paramChanges | Json | `{ paramName, oldValue, newValue, reason }` |
| metricsBefore | Json? | Metrics before this step |
| metricsAfter | Json? | Metrics after this step |
| accepted | Boolean? | Whether the change was kept |
| reason | Text? | Why accepted/rejected |
| durationMs | Int? | Step execution time |
| createdAt | DateTime | Step timestamp |

**Index**: `[experimentId, stepNumber]`

### ParameterSnapshot

Full parameter set captured before experiments, after approvals, or during rollbacks.

| Column | Type | Description |
|--------|------|-------------|
| id | UUID (PK) | Snapshot ID |
| featureId | String | Feature area |
| orgDid | String? | Org scope |
| parameters | Json | Complete parameter set |
| metrics | Json? | Metrics at snapshot time |
| source | String | `manual`, `experiment`, `rollback` |
| experimentId | String? | Associated experiment |
| createdAt | DateTime | Snapshot timestamp |

**Index**: `[featureId, orgDid, createdAt]`

### FeatureConfig

Per-feature configuration controlling worker behavior and auto-approve thresholds.

| Column | Type | Description |
|--------|------|-------------|
| id | UUID (PK) | Config ID |
| featureId | String (unique) | Feature area |
| enabled | Boolean | Whether background worker runs experiments |
| autoApprove | Boolean | Auto-approve below threshold (default false) |
| autoApproveThreshold | Decimal(5,4) | Max total change % for auto-approve (default 0.02) |
| interval | Int | Worker cycle interval in seconds (default 3600) |
| maxStepsPerCycle | Int | Max perturbation steps per experiment (default 10) |
| lastRunAt | DateTime? | Last worker execution |
| lastRunStatus | String? | Last worker result |
| metadata | Json | Additional config (default `{}`) |
| createdAt | DateTime | Record creation |
| updatedAt | DateTime | Last update |

---

## Core Experiment Loop

The experiment engine (`experimentEngine.ts`) implements the Karpathy iterate-evaluate-keep/discard pattern.

### Algorithm

```
function runExperiment(feature, input):
    1. CAPTURE BASELINE
       - baseline = feature.captureBaseline()          // { params, metrics }
       - Create Experiment record (status: 'running')
       - Fire SIEM: 'experiment_started' (severity 2)
       - Create ParameterSnapshot (source: 'experiment')

    2. PERTURBATION LOOP (for i = 1 to maxSteps):
       a. PROPOSE
          - change = feature.proposeChange(currentParams, history)
          - Returns { paramName, oldValue, newValue, reason }

       b. SAFETY CHECK
          - result = fullSafetyCheck(paramName, current, proposed, baseline, bounds)
          - If violations: clamp to safe value, log violations

       c. SUM-TO-1 CONSTRAINTS
          - If param is in a sum group (e.g., model weights):
            enforceSumConstraint() redistributes proportionally

       d. APPLY (skip if dryRun)
          - feature.applyChange(paramName, safeValue)
          - Writes Redis override: dat:autotune:override:{feature}:{param}

       e. WAIT
          - await sleep(feature.getEvaluationWindowMs())
          - Let target service accumulate signals with new params

       f. MEASURE
          - newMetrics = feature.measureMetrics()

       g. COMPARE
          - improvement = feature.compareMetrics(currentMetrics, newMetrics)
          - Positive value = improvement, negative = degradation

       h. DECIDE
          - If improvement > 0:
              ACCEPT: keep change, update currentParams/currentMetrics
              stepsAccepted++, sigma *= SIGMA_DECAY (0.95)
              SIEM: 'step_accepted' (severity 2)
          - If improvement <= 0:
              REJECT: revert via feature.revertChange()
              SIEM: 'step_rejected' (severity 2)

       i. RECORD
          - Create ExperimentStep record in database
          - Push to history array for future proposeChange() calls

    3. DETERMINE OUTCOME
       - If stepsAccepted === 0 OR dryRun:
           status = 'completed' (no improvement found)
       - Else if totalChangePct <= AUTO_APPROVE_THRESHOLD (0.02):
           status = 'approved' (auto-approve)
           SIEM: 'experiment_auto_approved' (severity 4)
       - Else:
           status = 'proposed' (await HITL approval)
           SIEM: 'experiment_proposed' (severity 3)

    4. ON FAILURE (catch block):
       - Revert ALL applied changes to baseline values
       - status = 'failed'
       - Log error details
```

### AutoTuneFeature Interface

All 4 feature tuners implement this interface:

```typescript
interface AutoTuneFeature {
  featureId: string;
  displayName: string;

  captureBaseline(): Promise<BaselineCapture>;        // { params, metrics }
  proposeChange(params, history): Promise<ParamChange>; // { paramName, oldValue, newValue, reason }
  applyChange(paramName, value): Promise<void>;        // Write Redis override
  getEvaluationWindowMs(): number;                     // Wait time between apply and measure
  measureMetrics(): Promise<Record<string, number>>;   // Current proxy metrics
  compareMetrics(baseline, candidate): number;         // Positive = improvement
  revertChange(paramName, originalValue): Promise<void>;// Delete Redis override
  getParameterBounds(): Record<string, ParameterBound>;
  getSumConstraints(): SumConstraintGroup[];
}
```

### Perturbation Strategy

Gaussian perturbation with adaptive sigma:

```
newValue = currentValue * (1 + gaussian(0, sigma))

where:
  sigma starts at DEFAULT_SIGMA (0.05 = 5%)
  sigma *= SIGMA_DECAY (0.95) on each accepted step
  sigma >= MIN_SIGMA (0.01 = 1% floor)
```

Box-Muller transform for Gaussian sampling (pure TypeScript, no external libs):
```typescript
const u1 = Math.random();
const u2 = Math.random();
const gaussian = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
const perturbation = 1 + gaussian * sigma;
newValue = currentValue * perturbation;
```

### Parameter Selection

The `selectParam()` method in each feature tuner:
1. Excludes last 5 tried parameters (avoid thrashing)
2. Weights remaining parameters by cumulative improvement history
3. Selects via weighted random (biased toward historically productive parameters)
4. Falls back to uniform random if all history is non-positive

### Approval Flow

```
Experiment completes with accepted steps
         |
    totalChangePct <= 2%?
      /           \
    YES            NO
     |              |
  Auto-approve    Set status = 'proposed'
  (SIEM sev 4)   (SIEM sev 3)
                    |
              Admin reviews dashboard
               /           \
           Approve        Reject
             |              |
         Keep Redis      Revert ALL overrides
         overrides       to baseline values
         (SIEM sev 4)   (SIEM sev 4)
```

Emergency rollback available at any time: reverts all overrides, sets status `rolled_back` (SIEM severity 6).

---

## Safety Mechanisms

10-layer defense-in-depth preventing runaway parameter drift:

### Layer 1: Parameter Bounds

Every parameter has explicit `[min, max]` bounds. Proposed values outside bounds are clamped.

```typescript
interface ParameterBound {
  min: number;
  max: number;
  description?: string;
}
```

### Layer 2: Max 20% Change Per Step

No single perturbation step can move a parameter more than 20% of its current value:

```
clampedValue = clamp(proposed, current * 0.80, current * 1.20)
```

Constant: `MAX_STEP_CHANGE_PCT = 0.20`

### Layer 3: Max 50% Range Per Experiment

Total cumulative change across all steps cannot exceed 50% of the parameter's range:

```
range = bounds.max - bounds.min
maxDelta = range * MAX_EXPERIMENT_RANGE_PCT   // 0.50
clampedValue = clamp(proposed, baseline - maxDelta, baseline + maxDelta)
```

### Layer 4: Sum-to-1 Constraints

Weight parameters that must sum to 1.0 (e.g., model weights, pillar weights) are automatically redistributed:

```
When changing param P in group [A, B, C] where A + B + C = 1.0:
  1. Apply new value to P
  2. Compute difference: diff = newP - oldP
  3. Redistribute diff proportionally among other params
  4. Fallback: equal distribution if other params sum to 0
  5. Clamp redistributed values to their bounds
```

Active sum constraint groups across all 4 features:
- **Feature 1**: `model_weights` (isolationForestWeight + autoencoderWeight + lstmWeight = 1.0)
- **Feature 2**: `pillar_weights` (reliabilityWeight + performanceWeight + complianceWeight + securityWeight + reportingFidelityWeight = 1.0)
- **Feature 2**: `rf_sub_weights` (rfConsistencyWeight + rfIntegrityWeight + rfLivenessWeight = 1.0)

### Layer 5: Monotonic Ordering

Threshold parameters that must maintain ascending order are enforced with minimum gap:

```
minGap = 0.05
For each adjacent pair [i, i+1]:
  if params[i+1] <= params[i] + minGap:
    params[i+1] = params[i] + minGap
```

Active monotonic groups across all 4 features:
- **Feature 1**: riskThresholds.low < medium < high < critical
- **Feature 2**: drTierLowThreshold < drTierMidThreshold < drTierHighThreshold
- **Feature 2**: gapWarningThreshold < gapPenaltyThreshold
- **Feature 4**: sandboxStrictMaxTrust < sandboxAdaptiveMaxTrust
- **Feature 4**: counterAcceptRatio < counterOfferRatio

### Layer 6: HITL Approval Gate

Default behavior: all experiments with total change > 2% require admin approval before Redis overrides persist. Admin can approve, reject (reverts overrides), or rollback (emergency revert from any state).

### Layer 7: Auto-Rollback Threshold

If proxy metrics degrade more than 10% within 1 hour of an approved experiment, auto-revert all overrides.

Constant: `AUTO_ROLLBACK_THRESHOLD = -0.10`

### Layer 8: Feature Enable/Disable Toggle

Each feature has an `enabled` boolean in `FeatureConfig`. Workers skip disabled features entirely. Dashboard toggle for instant on/off.

### Layer 9: Experiment Lock Guard

Redis distributed lock (`SET NX EX`) prevents concurrent experiments on the same feature. Lock key: `dat:autotune:lock:{featureId}`. Only one running experiment per feature at any time.

### Layer 10: Dry-Run Mode

Experiments can run in dry-run mode (`dryRun: true`) — executes full loop, measures metrics, but never writes Redis overrides. Safe for testing without affecting production.

### Composite Safety Check

```typescript
function fullSafetyCheck(paramName, currentValue, proposedValue, baselineValue, bounds):
  violations = []
  value = proposedValue

  // Layer 1: Bounds
  if value < bounds.min or value > bounds.max:
    violations.push({ check: 'bounds', original: value, clamped: clamp(value) })
    value = clamp(value, bounds.min, bounds.max)

  // Layer 2: Step limit
  maxDelta = currentValue * MAX_STEP_CHANGE_PCT
  if |value - currentValue| > maxDelta:
    violations.push({ check: 'step_limit', original: value, clamped })
    value = clamp(value, current - maxDelta, current + maxDelta)

  // Layer 3: Cumulative limit
  range = bounds.max - bounds.min
  maxCumDelta = range * MAX_EXPERIMENT_RANGE_PCT
  if |value - baselineValue| > maxCumDelta:
    violations.push({ check: 'cumulative_limit', original: value, clamped })
    value = clamp(value, baseline - maxCumDelta, baseline + maxCumDelta)

  return { finalValue: value, violations }
```

---

## Feature 1: Anomaly Detection Self-Tuning

Optimizes the ML anomaly detection pipeline's model weights, risk thresholds, and training hyperparameters.

### Target Service

`anomaly-detection:3008` — 3-model ensemble (Isolation Forest, Autoencoder, LSTM) for behavioral anomaly detection.

### Tunable Parameters (18)

| Category | Parameter | Default | Min | Max | Type |
|----------|-----------|---------|-----|-----|------|
| **Model Weights** | isolationForestWeight | 0.40 | 0.10 | 0.70 | float |
| | autoencoderWeight | 0.35 | 0.10 | 0.70 | float |
| | lstmWeight | 0.25 | 0.10 | 0.70 | float |
| **Risk Thresholds** | riskThresholds.low | 0.25 | 0.10 | 0.50 | float |
| | riskThresholds.medium | 0.50 | 0.30 | 0.70 | float |
| | riskThresholds.high | 0.70 | 0.50 | 0.85 | float |
| | riskThresholds.critical | 0.90 | 0.80 | 0.99 | float |
| **Isolation Forest** | if.numTrees | 100 | 50 | 500 | int |
| | if.sampleSize | 256 | 64 | 512 | int |
| **Autoencoder** | ae.epochs | 50 | 10 | 200 | int |
| | ae.encoderLayer0 | 10 | 6 | 20 | int |
| | ae.encoderLayer1 | 6 | 3 | 12 | int |
| | ae.encoderLayer2 | 3 | 2 | 8 | int |
| **LSTM** | lstm.hiddenSize | 32 | 8 | 128 | int |
| | lstm.sequenceLength | 10 | 5 | 30 | int |
| | lstm.epochs | 30 | 10 | 100 | int |
| **Pipeline** | minEventsForTraining | 100 | 50 | 500 | int |
| | retrainInterval | 24 | 6 | 72 | int (hours) |

### Constraints

- **Sum-to-1**: `isolationForestWeight + autoencoderWeight + lstmWeight = 1.0`
- **Monotonic**: `riskThresholds.low < medium < high < critical` (min gap 0.05)

### Proxy Metrics

| Metric | Weight | Direction | Target | Description |
|--------|--------|-----------|--------|-------------|
| falsePositiveRate | 0.30 | lower | 0.05 | Active agents with trust > 70 flagged high/critical |
| detectionRate | 0.30 | higher | 0.80 | Eventually-frozen agents caught before investigation |
| alertFatigue | 0.20 | lower | 20 | Total high/critical alerts per day |
| modelAgreement | 0.20 | higher | 0.60 | Fraction where all 3 models agree on risk level |

### Redis Override Pattern

- **Prefix**: `dat:autotune:override:anomaly:{paramName}`
- **TTL**: 24 hours
- **Apply**: `redis.set(key, value.toString(), 'EX', 86400)`
- **Revert**: `redis.del(key)`

### Override Consumption

The anomaly-detection service reads overrides via `loadOverrideConfig()`:

```typescript
// In anomalyPipeline.ts
async function loadOverrideConfig(): Promise<Partial<PipelineConfig>> {
  const keys = await redis.keys('dat:autotune:override:anomaly:*');
  for (const key of keys) {
    const paramName = key.replace('dat:autotune:override:anomaly:', '');
    const value = parseFloat(await redis.get(key));
    // Maps paramName to PipelineConfig fields via switch statement
  }
}
```

Two endpoints on anomaly-detection service:
- `GET /api/v1/anomaly/config` — returns active pipeline configuration (including overrides)
- `GET /api/v1/anomaly/metrics` — returns current proxy metrics computed from Redis alert/result data

### Evaluation Window

1 hour (`getEvaluationWindowMs()` returns `3_600_000`). After applying a parameter change, the service waits 1 hour for the anomaly detection pipeline to accumulate signals with the new parameters before measuring metrics.

---

## Feature 2: Trust Parameter AutoTune

Optimizes the reputation service's trust score formula: pillar weights, signal decay, anti-farming thresholds, and reporting fidelity sub-weights.

### Target Service

`reputation:3006` — Trust score calculation with 5-pillar formula, signal decay, anti-farming, bond multiplier, and reporting fidelity.

### Tunable Parameters (20)

| Category | Parameter | Default | Min | Max | Type |
|----------|-----------|---------|-----|-----|------|
| **Pillar Weights** | reliabilityWeight | 0.25 | 0.10 | 0.40 | float |
| | performanceWeight | 0.20 | 0.10 | 0.35 | float |
| | complianceWeight | 0.20 | 0.10 | 0.35 | float |
| | securityWeight | 0.15 | 0.05 | 0.30 | float |
| | reportingFidelityWeight | 0.20 | 0.10 | 0.35 | float |
| **Signal Params** | signalHalfLifeDays | 14 | 7 | 30 | int |
| | signalAdjustmentCap | 15 | 5 | 25 | int |
| | velocityCapDailyMax | 10 | 5 | 20 | int |
| **Cross-Pillar** | crossPillarFloor | 20 | 10 | 30 | int |
| | crossPillarCap | 50 | 40 | 70 | int |
| **DR Tier Thresholds** | drTierHighThreshold | 95 | 90 | 99 | int |
| | drTierMidThreshold | 85 | 80 | 94 | int |
| | drTierLowThreshold | 70 | 60 | 79 | int |
| **RF Sub-Weights** | rfConsistencyWeight | 0.40 | 0.20 | 0.60 | float |
| | rfIntegrityWeight | 0.40 | 0.20 | 0.60 | float |
| | rfLivenessWeight | 0.20 | 0.10 | 0.40 | float |
| **Bond** | bondMultiplierMax | 0.50 | 0.20 | 0.80 | float |
| | bondCap | 100000 | 50000 | 200000 | int |
| **Gap Thresholds** | gapWarningThreshold | 0.30 | 0.20 | 0.50 | float |
| | gapPenaltyThreshold | 0.50 | 0.40 | 0.70 | float |

### Constraints

- **Sum-to-1**: `pillar_weights` group (5 params: reliabilityWeight + performanceWeight + complianceWeight + securityWeight + reportingFidelityWeight = 1.0)
- **Sum-to-1**: `rf_sub_weights` group (3 params: rfConsistencyWeight + rfIntegrityWeight + rfLivenessWeight = 1.0)
- **Monotonic**: `drTierLowThreshold < drTierMidThreshold < drTierHighThreshold`
- **Monotonic**: `gapWarningThreshold < gapPenaltyThreshold`

### Proxy Metrics

| Metric | Weight | Direction | Target | Description |
|--------|--------|-----------|--------|-------------|
| scoreDistributionEntropy | 0.25 | higher | 2.5 | Shannon entropy of trust score distribution |
| goodBadSeparation | 0.30 | higher | 30 | Distance between good and bad agent score clusters |
| scoreStability | 0.20 | lower | 1.0 | Standard deviation of score changes |
| antiFarmingResistance | 0.15 | higher | 80 | Effectiveness of anti-farming measures |
| recoveryRate | 0.10 | higher | 70 | Rate of legitimate agent recovery after penalties |

### Redis Override Pattern

- **Prefix**: `dat:autotune:override:trust:{paramName}`
- **TTL**: 24 hours
- **Consumption**: Reputation service reads all 20 keys via `redis.mget()` in `getEffectiveParams()`, called at top of `recalculateTrustScore()`. Override values replace hardcoded constants throughout the function.

### Evaluation Window

4 hours (`getEvaluationWindowMs()` returns `14_400_000`). Trust score changes propagate slowly through the agent population, requiring a longer observation window.

---

## Feature 3: Skill Optimizer

Optimizes the dat-agent compound skill pipeline parameters: timeouts, search limits, scrape limits, cache TTLs, and skill lifecycle settings.

### Target Service

`dat-agent:3018` — Compound skills MCP server (33 skills), recursive skill builder, and skill lifecycle management.

### Tunable Parameters (12)

| Category | Parameter | Default | Min | Max | Type |
|----------|-----------|---------|-----|-----|------|
| **Timeouts** | safeFetchTimeoutMs | 5000 | 3000 | 10000 | int |
| | firecrawlTimeoutMs | 12000 | 8000 | 20000 | int |
| | totalPerUrlBudgetMs | 12000 | 8000 | 20000 | int |
| **Search** | searchMaxResults | 5 | 3 | 10 | int |
| | scrapeMaxUrls | 3 | 2 | 8 | int |
| **Listings** | minListingConfidence | 0.50 | 0.30 | 0.80 | float |
| | maxListingsPerSource | 15 | 5 | 30 | int |
| **Cache** | toolResultCacheTtl | 300 | 60 | 600 | int (seconds) |
| **Skill Lifecycle** | skillMaxSteps | 10 | 5 | 20 | int |
| | skillCodeMaxChars | 500 | 200 | 1000 | int |
| | skillMaxPerOrg | 20 | 10 | 50 | int |
| | skillExpiryDays | 30 | 14 | 60 | int |

### Constraints

- **No sum-to-1 constraints**
- **No monotonic groups**
- All parameters are integers except `minListingConfidence` (float)

### Proxy Metrics

| Metric | Weight | Direction | Target | Description |
|--------|--------|-----------|--------|-------------|
| taskCompletionRate | 0.30 | higher | 0.85 | Fraction of tasks that complete successfully |
| executionLatencyP50 | 0.20 | lower | 15000 | Median task execution time (ms) |
| executionLatencyP95 | 0.15 | lower | 45000 | 95th percentile execution time (ms) |
| resultCompleteness | 0.20 | higher | 0.80 | Quality score of task results |
| llmRetryRate | 0.15 | lower | 0.05 | Fraction of LLM calls requiring retry |

### Redis Override Pattern

- **Prefix**: `dat:autotune:override:skill:{paramName}`
- **TTL**: 24 hours
- **Consumption**: dat-agent reads overrides via `redis.mget()` at task initialization. Override values replace hardcoded constants in `skillHelpers.ts` and `networkSecurity.ts`.

### Evaluation Window

30 minutes (`getEvaluationWindowMs()` returns `1_800_000`). Skill executions are frequent and results accumulate quickly.

---

## Feature 4: Governance Calibrator

Optimizes the dat-agent governance pipeline parameters: sandbox trust boundaries, iteration limits, approval settings, delegation limits, and negotiation settings.

### Target Service

`dat-agent:3018` — Governance pipeline including trust-adaptive sandbox, HITL approvals, multi-agent delegation, and agent-to-agent negotiation.

### Tunable Parameters (15)

| Category | Parameter | Default | Min | Max | Type |
|----------|-----------|---------|-----|-----|------|
| **Sandbox Boundaries** | sandboxStrictMaxTrust | 30 | 20 | 40 | int |
| | sandboxAdaptiveMaxTrust | 70 | 60 | 80 | int |
| **Iteration Limits** | strictMaxIterations | 3 | 2 | 5 | int |
| | adaptiveMaxIterations | 20 | 15 | 30 | int |
| | openMaxIterations | 25 | 20 | 40 | int |
| **Approval** | approvalTimeoutMinutes | 15 | 5 | 30 | int |
| | maxApprovalFailures | 2 | 1 | 5 | int |
| **Delegation** | minDelegateeTrust | 50 | 30 | 60 | int |
| | maxDelegationDepth | 3 | 2 | 5 | int |
| | maxConcurrentDelegations | 5 | 3 | 10 | int |
| **Fleet** | fleetTrustThreshold | 50 | 30 | 60 | int |
| **Negotiation** | negotiationMaxRounds | 3 | 2 | 5 | int |
| | negotiationTimeoutMs | 60000 | 30000 | 120000 | int |
| **Counter-Offer** | counterAcceptRatio | 0.80 | 0.70 | 0.95 | float |
| | counterOfferRatio | 0.90 | 0.80 | 0.98 | float |

### Constraints

- **No sum-to-1 constraints**
- **Monotonic**: `sandboxStrictMaxTrust < sandboxAdaptiveMaxTrust` (maintains >= 20-point ADAPTIVE band)
- **Monotonic**: `counterAcceptRatio < counterOfferRatio`
- All parameters are integers except `counterAcceptRatio` and `counterOfferRatio` (floats)

### Proxy Metrics

| Metric | Weight | Direction | Target | Description |
|--------|--------|-----------|--------|-------------|
| approvalResolutionRate | 0.25 | higher | 0.90 | Fraction of approval requests resolved (not timed out) |
| approvalAvgResponseMs | 0.20 | lower | 120000 | Average approval response time (ms) |
| delegationSuccessRate | 0.25 | higher | 0.80 | Fraction of delegations that complete successfully |
| negotiationCompletionRate | 0.15 | higher | 0.70 | Fraction of negotiations reaching agreement |
| taskCompletionRate | 0.15 | higher | 0.85 | Overall task completion rate |

### Redis Override Pattern

- **Prefix**: `dat:autotune:override:gov:{paramName}`
- **TTL**: 24 hours
- **Consumption**: dat-agent reads overrides via `redis.mget()` in `orchestrator.ts` at task initialization. Override values replace constants in sandbox level determination, delegation service, and negotiation service.

### Evaluation Window

15 minutes (`getEvaluationWindowMs()` returns `900_000`). Governance actions (approvals, delegations, negotiations) are frequent in active environments.

---

## Metrics Collection

The metrics collector (`metricsCollector.ts`) fetches proxy metrics and current configuration from target services via HTTP.

### Fetch Functions

| Function | Target | Endpoint | Default Values on Failure |
|----------|--------|----------|--------------------------|
| `fetchAnomalyMetrics()` | anomaly-detection:3008 | `GET /api/v1/anomaly/metrics` | FPR=0.10, DR=0.50, fatigue=50, agreement=0.40 |
| `fetchAnomalyConfig()` | anomaly-detection:3008 | `GET /api/v1/anomaly/config` | `{}` |
| `fetchReputationMetrics()` | reputation:3006 | `GET /api/v1/reputation/admin/metrics` | entropy=0, separation=0, stability=5, antiFarming=10, recovery=20 |
| `fetchReputationConfig()` | reputation:3006 | `GET /api/v1/reputation/admin/config` | `{}` |
| `fetchSkillMetrics()` | dat-agent:3018 | `GET /api/v1/agent/skills/metrics` | completeness=0, p50=0, p95=0, retryRate=0, completion=0 |
| `fetchSkillConfig()` | dat-agent:3018 | `GET /api/v1/agent/skills/config` | `{}` |
| `fetchGovernanceMetrics()` | dat-agent:3018 | `GET /api/v1/agent/governance/metrics` | approvalResolution=0, avgResponse=0, delegationSuccess=0, negotiationCompletion=0, taskCompletion=0 |
| `fetchGovernanceConfig()` | dat-agent:3018 | `GET /api/v1/agent/governance/config` | `{}` |

All 8 functions use `fetchWithTimeout()` — a shared helper wrapping `fetch()` with `AbortController` (default 5s timeout). Auth via `X-Admin-Secret` header using `REPUTATION_ADMIN_SECRET` env var. On failure (timeout, non-200 status, network error), returns sensible defaults that won't trigger false improvements.

Note: dat-agent returns `{ success, data: {...}, meta: {...} }` — the collector unwraps via `body.data || body`.

### Service URLs

Resolved from environment variables with Docker-internal defaults:
- `ANOMALY_DETECTION_URL` = `http://anomaly-detection-service:3008`
- `REPUTATION_URL` = `http://reputation-service:3006`
- `DAT_AGENT_URL` = `http://dat-agent-service:3018`

### Metric Comparison Formula

Used by all 4 feature tuners in their `compareMetrics()` method:

```
For each metric m:
  baselineDist = |baseline[m] - target[m]|
  candidateDist = |candidate[m] - target[m]|

  if direction === 'lower':
    improvement[m] = (baselineDist - candidateDist) / max(baselineDist, epsilon)
  else: // 'higher'
    improvement[m] = (baselineDist - candidateDist) / max(baselineDist, epsilon)

totalImprovement = sum(improvement[m] * weight[m]) / sum(weight[m])
```

Positive `totalImprovement` = candidate is closer to targets than baseline.

---

## Background Workers

### Worker Pattern

Each feature has a dedicated background worker following the same pattern:

```typescript
function startWorker():
  1. setTimeout(startupDelay):           // Stagger startup
  2. runCycle()                           // First run
  3. setInterval(runCycle, interval)      // Recurring runs

function runCycle():
  1. Read FeatureConfig from DB           // Skip if disabled
  2. Acquire Redis lock (SET NX EX)       // Skip if locked
  3. Check for running experiments        // Skip if experiment in progress
  4. Run experiment (experimentEngine)
  5. Update FeatureConfig (lastRunAt, lastRunStatus)
  6. Release lock (redis.del) in finally block

function stopWorker():
  clearInterval(handle)
```

### Worker Schedule

| Feature | Worker File | Interval | Startup Delay | Lock Key | Lock TTL | Default maxSteps |
|---------|-------------|----------|---------------|----------|----------|-----------------|
| anomaly_tuner | anomalyWorker.ts | 2h | 3min | `dat:autotune:lock:anomaly_tuner` | 1h (3600s) | from FeatureConfig |
| trust_params | trustParamsWorker.ts | 4h | 2min | `dat:autotune:lock:trust_params` | 1h (3600s) | from FeatureConfig |
| skill_optimizer | skillOptimizerWorker.ts | 1h | 2.5min | `dat:autotune:lock:skill_optimizer` | 30min (1800s) | from FeatureConfig |
| gov_calibrator | govCalibratorWorker.ts | 30min | 3.5min | `dat:autotune:lock:gov_calibrator` | 15min (900s) | 5 (default) |

Startup delays are staggered to avoid thundering herd on service restart. All intervals and delays are defined in `WORKER_CONFIG` in `types/index.ts`.

### Startup Sequence (index.ts)

1. Seed 4 `FeatureConfig` records (upsert, `enabled: false` by default)
2. Start Express server on port 3020
3. Call `startAnomalyWorker()`, `startTrustParamsWorker()`, `startSkillOptimizerWorker()`, `startGovCalibratorWorker()`

### Graceful Shutdown

On SIGTERM/SIGINT:
1. Stop all 4 background workers (`stopAnomalyWorker()`, `stopTrustParamsWorker()`, `stopSkillOptimizerWorker()`, `stopGovCalibratorWorker()`)
2. Disconnect Prisma client
3. Quit Redis client

---

## API Reference

Base URL: `/api/v1/autotune`

### Health

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/health` | None | Service health check (Prisma + Redis connectivity) |

Response:
```json
{
  "status": "healthy",
  "service": "autotune-service",
  "timestamp": "2026-03-09T12:00:00.000Z"
}
```

### Experiments

#### List Experiments

`GET /experiments`

Query parameters:
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| featureId | string | -- | Filter by feature |
| status | string | -- | Filter by status |
| orgDid | string | -- | Filter by organization |
| limit | int | 20 | Max 100 |
| offset | int | 0 | Pagination offset |

Response:
```json
{
  "success": true,
  "data": [
    {
      "id": "uuid",
      "featureId": "anomaly_tuner",
      "status": "proposed",
      "description": "...",
      "improvementPct": "3.4500",
      "startedAt": "...",
      "completedAt": "...",
      "_count": { "steps": 10 }
    }
  ],
  "total": 42
}
```

#### Get Experiment Detail

`GET /experiments/:id`

Response includes all experiment fields plus nested `steps` array ordered by `stepNumber`.

#### Create & Run Experiment

`POST /experiments`

Body (Zod validated):
```json
{
  "featureId": "anomaly_tuner",
  "description": "Manual test",
  "orgDid": null,
  "maxSteps": 10,
  "dryRun": false
}
```

Returns `409 Conflict` if an experiment is already running for the feature (Redis lock held).

#### Approve Experiment

`POST /experiments/:id/approve`

Body:
```json
{
  "approvedBy": "admin@example.com"
}
```

Transitions from `proposed` to `approved`. Existing Redis overrides persist.

#### Reject Experiment

`POST /experiments/:id/reject`

Body:
```json
{
  "reason": "Changes too aggressive for production"
}
```

Transitions from `proposed` to `rejected`. Reverts ALL Redis overrides to baseline values.

#### Rollback Experiment

`POST /experiments/:id/rollback`

Body:
```json
{
  "reason": "Emergency: false positive rate spiked"
}
```

Emergency rollback from any non-terminal state. Reverts ALL Redis overrides. Status: `rolled_back`.

### Features

#### List Features

`GET /features`

Returns all 4 features with latest experiment info:
```json
{
  "success": true,
  "data": [
    {
      "id": "uuid",
      "featureId": "anomaly_tuner",
      "enabled": true,
      "autoApprove": false,
      "autoApproveThreshold": "0.0200",
      "interval": 3600,
      "maxStepsPerCycle": 10,
      "lastRunAt": "...",
      "lastRunStatus": "completed",
      "latestExperiment": { ... },
      "activeOverrideCount": 3
    }
  ]
}
```

#### Get Feature Detail

`GET /features/:featureId`

Returns config + active Redis overrides + recent experiments (10) + recent snapshots (5).

#### Update Feature Config

`PUT /features/:featureId`

Body (all fields optional, Zod validated):
```json
{
  "enabled": true,
  "autoApprove": false,
  "autoApproveThreshold": 0.03,
  "interval": 7200,
  "maxStepsPerCycle": 15
}
```

#### Trigger Experiment

`POST /features/:featureId/run`

Body:
```json
{
  "maxSteps": 10,
  "dryRun": true,
  "description": "..."
}
```

Returns `409 Conflict` if feature is locked.

#### Clear Overrides

`DELETE /features/:featureId/overrides`

Deletes ALL Redis keys matching `dat:autotune:override:{featureId}:*`. Returns count of cleared keys.

#### Get Metrics

`GET /features/:featureId/metrics`

Returns current proxy metrics from the target service (fetched in real-time).

#### List Snapshots

`GET /features/:featureId/snapshots`

Query: `limit` (max 100), `offset`. Returns parameter snapshots ordered by createdAt desc.

---

## Redis Key Reference

### Override Keys (read by target services)

| Pattern | TTL | Description |
|---------|-----|-------------|
| `dat:autotune:override:anomaly:{paramName}` | 24h | Anomaly detection parameter override (18 params) |
| `dat:autotune:override:trust:{paramName}` | 24h | Trust scoring parameter override (20 params) |
| `dat:autotune:override:skill:{paramName}` | 24h | Skill pipeline parameter override (12 params) |
| `dat:autotune:override:gov:{paramName}` | 24h | Governance parameter override (15 params) |

24-hour TTL is a safety net — if AutoTune service stops, overrides expire and services revert to hardcoded defaults.

### Lock Keys

| Pattern | TTL | Description |
|---------|-----|-------------|
| `dat:autotune:lock:anomaly_tuner` | 3600s | Anomaly worker experiment lock |
| `dat:autotune:lock:trust_params` | 3600s | Trust worker experiment lock |
| `dat:autotune:lock:skill_optimizer` | 1800s | Skill worker experiment lock |
| `dat:autotune:lock:gov_calibrator` | 900s | Governance worker experiment lock |

Acquired with `SET NX EX`. Released in `finally` block via `DEL`. Prevents concurrent experiments per feature.

### Summary Keys

| Pattern | TTL | Description |
|---------|-----|-------------|
| `dat:autotune:summary:{featureId}` | -- | HSET with last run stats (stepsAccepted, improvement, etc.) |

---

## SIEM Events

All experiment lifecycle events are forwarded to the SIEM webhook export system via `siemForwarder.ts`.

| Event Type | Severity | Trigger |
|------------|----------|---------|
| `autotune_experiment_started` | 2 | Experiment begins |
| `autotune_step_accepted` | 2 | Step change kept (improvement detected) |
| `autotune_step_rejected` | 2 | Step change reverted (no improvement) |
| `autotune_experiment_proposed` | 3 | Awaiting admin approval |
| `autotune_experiment_approved` | 3 | Admin approved changes |
| `autotune_experiment_rejected` | 3 | Admin rejected changes |
| `autotune_experiment_auto_approved` | 4 | Below threshold, auto-approved |
| `autotune_rollback` | 5 | Manual emergency rollback |
| `autotune_auto_rollback` | 6 | Auto-rollback on metric degradation |

Event format follows `SiemEnvelope` standard:
```json
{
  "eventCategory": "security_event",
  "eventType": "autotune_experiment_started",
  "severity": 2,
  "data": {
    "experimentId": "uuid",
    "featureId": "anomaly_tuner",
    "description": "..."
  }
}
```

Forwarded to `ORG_WEBHOOK_URL/api/v1/siem/events` with `X-Admin-Secret` header.

---

## Dashboard UI

### Location

Settings page > Governance tab > AutoTune sub-tab. Restricted to platform org admins (`data-platform-admin` attribute).

### Feature Cards

4 cards in a responsive grid, one per feature:

| Feature | Icon | Description |
|---------|------|-------------|
| Anomaly Detection | Pulse wave SVG | Self-tune ML model weights, risk thresholds & training params (18 parameters) |
| Trust Parameters | Shield SVG | Optimize pillar weights, signal decay, anti-farming & reporting fidelity (20 parameters) |
| Skill Optimizer | Wrench SVG | Tune search limits, scrape timeouts, cache TTLs & skill lifecycle (12 parameters) |
| Governance Calibrator | Grid SVG | Tune sandbox boundaries, approval limits, delegation & negotiation (15 parameters) |

Each card displays:
- **Status badge**: idle (gray), running (amber), proposed (blue), approved (green)
- **Enable toggle**: on/off switch to enable/disable background worker
- **Last run**: relative timestamp of last experiment
- **Improvement**: percentage with color coding (green positive, red negative, gray neutral)
- **Active overrides**: count of Redis override keys
- **Interval**: worker cycle frequency (human-readable)
- **Action buttons**: Run Now, History, Reset

### Experiment History Modal

Opens from "History" button. Shows table with columns:
- Date, Steps (accepted/total), Improvement %, Status, Actions

Action buttons per row:
- **Approve** (for `proposed` experiments)
- **Reject** (for `proposed` experiments)
- **Rollback** (for `approved` experiments)

### Auto-Refresh

`loadAutoTuneStatus()` polls every 30 seconds while the AutoTune tab is active.

### JavaScript Functions

| Function | Description |
|----------|-------------|
| `loadAutoTuneStatus()` | Fetch all features, render cards, start 30s polling |
| `renderAutotuneFeature(f)` | Update a single feature card's UI elements |
| `toggleAutotuneFeature(featureId, enabled)` | Toggle feature on/off via PUT |
| `runAutotuneExperiment(featureId)` | Trigger manual experiment via POST |
| `viewAutotuneHistory(featureId)` | Open history modal, fetch experiments |
| `approveAutotuneExperiment(id)` | Approve proposed experiment |
| `rejectAutotuneExperiment(id)` | Reject proposed experiment |
| `rollbackAutotuneExperiment(id)` | Emergency rollback with confirm dialog |
| `clearAutotuneOverrides(featureId)` | Clear all Redis overrides with confirm dialog |
| `closeAutotuneHistory()` | Close history modal |

### API Client

`DAT_API.autotune` namespace in `api.js` with 12 methods mapping to all REST endpoints.

---

## Infrastructure

### Docker

Multi-stage build (`node:20-alpine`):
1. **deps**: Install npm dependencies (root + service + shared packages)
2. **builder**: Compile TypeScript, build shared packages, generate Prisma client
3. **runner**: Copy compiled output, run as non-root user `dat:nodejs` (UID 1001)

Health check: `wget --no-verbose --tries=1 --spider http://localhost:3020/health`

### Docker Compose

```yaml
autotune-service:
  build: src/services/autotune
  ports: ["3020:3020"]
  environment:
    DATABASE_URL: postgresql://postgres:${POSTGRES_PASSWORD}@pgbouncer:6432/dat_autotune
    REDIS_URL: redis://:${REDIS_PASSWORD}@redis:6379
    ANOMALY_DETECTION_URL: http://anomaly-detection-service:3008
    REPUTATION_SERVICE_URL: http://reputation-service:3006
    DAT_AGENT_URL: http://dat-agent-service:3018
    ORG_WEBHOOK_URL: http://org-webhook-service:3016
    REPUTATION_ADMIN_SECRET: ${REPUTATION_ADMIN_SECRET}
    COOKIE_SECRET: ${COOKIE_SECRET}
    NODE_ENV: production
  depends_on:
    postgres: { condition: service_healthy }
    redis: { condition: service_healthy }
  restart: unless-stopped
```

### PostgreSQL

- Database: `dat_autotune` (created in `infrastructure/postgres/init.sql`)
- Connection limit: 5
- PgBouncer pool: `pool_size=3` (in `infrastructure/pgbouncer/pgbouncer.ini`)

### Nginx

```nginx
location /api/v1/autotune {
    proxy_pass http://autotune-service:3020;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 300s;  # Long timeout for experiment execution
}
```

Added to both `server` blocks (port 443 Cloudflare tunnel + port 8080 direct).

---

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 3020 | Service port |
| `DATABASE_URL` | `postgresql://...localhost.../dat_autotune` | PostgreSQL via PgBouncer |
| `REDIS_URL` | `redis://localhost:6379` | Redis connection |
| `ANOMALY_DETECTION_URL` | `http://anomaly-detection-service:3008` | Anomaly detection service |
| `REPUTATION_SERVICE_URL` | `http://reputation-service:3006` | Reputation service |
| `DAT_AGENT_URL` | `http://dat-agent-service:3018` | DAT agent service |
| `ORG_WEBHOOK_URL` | `http://org-webhook-service:3016` | SIEM forwarding target |
| `REPUTATION_ADMIN_SECRET` | -- | Admin secret for service-to-service auth |
| `COOKIE_SECRET` | -- | Session cookie secret |
| `NODE_ENV` | `development` | Environment mode |

### Constants (in `types/index.ts`)

| Constant | Value | Description |
|----------|-------|-------------|
| `MAX_STEP_CHANGE_PCT` | 0.20 | Max 20% change per step |
| `MAX_EXPERIMENT_RANGE_PCT` | 0.50 | Max 50% of range per experiment |
| `DEFAULT_SIGMA` | 0.05 | Initial perturbation sigma (5%) |
| `MIN_SIGMA` | 0.01 | Minimum sigma floor (1%) |
| `SIGMA_DECAY` | 0.95 | Sigma decay rate per accepted step |
| `AUTO_ROLLBACK_THRESHOLD` | -0.10 | Auto-rollback at 10% degradation |
| `AUTO_APPROVE_THRESHOLD` | 0.02 | Auto-approve at 2% total change |

### Feature IDs

```typescript
const FEATURE_IDS = {
  ANOMALY_TUNER: 'anomaly_tuner',
  TRUST_PARAMS: 'trust_params',
  SKILL_OPTIMIZER: 'skill_optimizer',
  GOV_CALIBRATOR: 'gov_calibrator',
};
```

---

## Verification Checklist

### Service Health
1. Deploy autotune-service, verify `/health` returns 200
2. Verify 4 `FeatureConfig` records seeded in database
3. Kill autotune-service -> all other services continue normally (graceful degradation)

### Feature 1: Anomaly Tuner
4. `POST /features/anomaly_tuner/run` triggers experiment
5. Verify experiment in DB with status progression: running -> proposed/completed
6. Verify Redis keys `dat:autotune:override:anomaly:*` written
7. Verify anomaly-detection reads overrides via `GET /api/v1/anomaly/config`

### Feature 2: Trust Params
8. `POST /features/trust_params/run` triggers experiment
9. Verify Redis keys `dat:autotune:override:trust:*` written
10. Verify reputation service reads overrides (pillar weights, signal params)
11. Verify sum-to-1 enforcement on pillar weights and RF sub-weights

### Feature 3: Skill Optimizer
12. `POST /features/skill_optimizer/run` triggers experiment
13. Verify Redis keys `dat:autotune:override:skill:*` written
14. Verify dat-agent reads skill overrides (timeouts, limits)

### Feature 4: Governance Calibrator
15. `POST /features/gov_calibrator/run` triggers experiment
16. Verify Redis keys `dat:autotune:override:gov:*` written
17. Verify dat-agent reads governance overrides (sandbox boundaries, delegation limits)
18. Verify monotonic enforcement on sandbox trust thresholds

### Approval & Rollback
19. `POST /experiments/:id/approve` applies changes permanently
20. `POST /experiments/:id/reject` reverts all overrides to baseline
21. `POST /experiments/:id/rollback` emergency reverts from any state

### Dashboard & SIEM
22. Dashboard AutoTune tab renders 4 feature cards with correct param counts
23. "Run Now" triggers experiment, shows spinner, updates on completion
24. Verify SIEM events for each experiment lifecycle stage
25. Enable all 4 features, let workers run 24h, verify no trust score moves > 5 pts

---
