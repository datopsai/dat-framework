// ============================================================================
// DAT Reputation Service - Core Service
// ============================================================================

import { Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
type RedisClient = InstanceType<typeof Redis>;

// ============================================================================
// Types
// ============================================================================

export interface ReputationScore {
  agentDid: string;
  trustScore: number;
  reliabilityScore: number;
  performanceScore: number;
  complianceScore: number;
  securityScore: number;
  reportingFidelityScore: number;
  totalInteractions: number;
  successRate: number;
  avgResponseTime?: number;
  fraudIncidents: number;
  investigationState: string;
  lastActivity: Date;
  bondMultiplier?: number;
  activityTier: string;
  lastHeartbeat?: Date | null;
  expectedActivityDays?: number;
}

export interface TrustSignalInput {
  agentDid: string;
  type: 'positive' | 'negative' | 'neutral';
  category: 'verification' | 'performance' | 'compliance' | 'security' | 'fraud'
    | 'tee_attestation' | 'dvn_consensus' | 'escrow_slash' | 'delegation';
  source: 'system' | 'user_report' | 'third_party' | 'automated'
    | 'tee_service' | 'dvn_service' | 'escrow_service' | 'dat_agent';
  signal: string;
  description?: string;
  weight: number;
  metadata?: Record<string, unknown>;
  evidence?: string;
  expiresAt?: Date;
}

export interface ScoreUpdate {
  agentDid: string;
  event: 'action_success' | 'action_failure' | 'action_blocked' | 'verification' | 'violation' | 'fraud';
  responseTime?: number;
  details?: Record<string, unknown>;
}

export interface LeaderboardEntry {
  rank: number;
  agentDid: string;
  trustScore: number;
  totalInteractions: number;
  successRate: number;
}

// ============================================================================
// Score Calculation Weights
// ============================================================================

const SCORE_WEIGHTS = {
  reliability: 0.25,
  performance: 0.20,
  compliance: 0.20,
  security: 0.15,
  reportingFidelity: 0.20,
};

const SIGNAL_HALF_LIFE_DAYS = 14; // Signal retains 50% weight after this many days (exponential decay)
const SLIDING_WINDOW_SIZE = 500; // Success rate calculated over last N interactions
const CROSS_PILLAR_FLOOR = 20;   // Minimum acceptable component score
const CROSS_PILLAR_CAP = 50;     // Max trust if any component is below the floor
const SIGNAL_ADJUSTMENT_CAP = 15; // Max ±15 points from signal adjustment (prevents signals inflating trust beyond pillar scores)

// ============================================================================
// Proof of Stake: Bond Trust Multiplier
// ============================================================================

const BOND_REDIS_PREFIX = 'dat:reputation:bond:';
const BOND_REDIS_TTL = 86400; // 24 hours (refreshed on every bond change)
const BOND_MULTIPLIER_MAX = 0.5; // Maximum bonus: 1.5x
const BOND_CAP = 100000;         // Bond amount for maximum multiplier

// ============================================================================
// Phase 2: Cross-Reference Monitoring (Gap Ratio)
// ============================================================================

const GAP_WARNING_THRESHOLD = 0.3;   // 30% gap → warning signal (audit only)
const GAP_PENALTY_THRESHOLD = 0.5;   // 50% gap → penalty signal (compliance -3)
const GAP_MIN_AUTHORIZATIONS = 10;   // Minimum auth count before ratio is meaningful
const GAP_WINDOW_DAYS = 7;           // Look-back window (matches expectedActivityDays default)
const GAP_COOLDOWN_PREFIX = 'dat:watchdog:gap:'; // 24h penalty cooldown per agent

// ============================================================================
// Phase 4: Reporting Fidelity (5th Pillar) Sub-Component Weights
// ============================================================================

const RF_CONSISTENCY_WEIGHT = 0.40;   // Signal frequency variance (steady reporting = high)
const RF_INTEGRITY_WEIGHT = 0.40;     // Gap ratio from Phase 2 (low gap = high integrity)
const RF_LIVENESS_WEIGHT = 0.20;      // Heartbeat freshness (fresh = high liveness)
const RF_SIGNAL_WINDOW_DAYS = 7;      // Look-back window for consistency computation

// Diminishing returns: positive adjustments are scaled based on current score tier.
// Higher scores earn gains more slowly, preventing trivial farming to 100.
// Negative adjustments (penalties) are NOT affected — they hit equally hard at all levels.
const DIMINISHING_RETURNS_TIERS = [
  { threshold: 95, multiplier: 0.10 },  // 95-100: minimal gains (~10x slower)
  { threshold: 85, multiplier: 0.25 },  // 85-95:  quarter gains (~4x slower)
  { threshold: 70, multiplier: 0.50 },  // 70-85:  half gains (~2x slower)
  // Below 70: full gains (multiplier 1.0)
];

/**
 * Get the diminishing returns multiplier for a given score level.
 * Exported for unit testing.
 */
export function getDiminishingMultiplier(currentScore: number): number {
  for (const tier of DIMINISHING_RETURNS_TIERS) {
    if (currentScore >= tier.threshold) {
      return tier.multiplier;
    }
  }
  return 1.0;
}

// ============================================================================
// Velocity Cap: max positive trust gain per 24h
// ============================================================================

const VELOCITY_CAP_DAILY_MAX = 10;
const VELOCITY_REDIS_PREFIX = 'dat:reputation:velocity:';
const VELOCITY_TTL_SECONDS = 86400; // 24 hours

const PENALTY_VELOCITY_CAP_DAILY_MAX = -20; // Max -20 points per day per agent (all pillars combined)
const PENALTY_VELOCITY_REDIS_PREFIX = 'dat:reputation:penalty-velocity:';

// ============================================================================
// Time-Based Maturity: agent age multipliers
// ============================================================================

const MATURITY_TIERS = [
  { maxDays: 7,  multiplier: 0.50 },   // Day 0-7: probation
  { maxDays: 30, multiplier: 0.75 },   // Day 7-30: building history
  // Day 30+: 1.0 (mature agent)
];

/**
 * Get the maturity multiplier based on agent age in days.
 * Exported for unit testing.
 */
export function getMaturityMultiplier(ageDays: number): number {
  for (const tier of MATURITY_TIERS) {
    if (ageDays < tier.maxDays) {
      return tier.multiplier;
    }
  }
  return 1.0;
}

// ============================================================================
// Diversity Weighting: repeated identical actions give diminishing trust
// ============================================================================

const DIVERSITY_TIERS = [
  { maxCount: 10, multiplier: 1.00 },  // 1-10: full credit
  { maxCount: 30, multiplier: 0.50 },  // 11-30: half credit
  // 31+: 0.25 (quarter credit)
];
const DIVERSITY_REDIS_PREFIX = 'dat:reputation:diversity:';
const DIVERSITY_TTL_SECONDS = 86400; // 24 hours

// ============================================================================
// Glass Floor Drops: severe penalties for fraud/violation at high trust
// ============================================================================

const GLASS_FLOOR_FRAUD = [
  { minScore: 85, dropTo: 60 },   // Elite fraud: devastating drop
  { minScore: 70, dropTo: 50 },   // Good fraud: back to neutral
  // Below 70: normal penalty
];

const GLASS_FLOOR_VIOLATION = [
  { minScore: 85, dropTo: 70 },   // Elite violation: back to "good"
  { minScore: 70, dropTo: 55 },   // Good violation: just above neutral
  // Below 70: normal penalty
];

// ============================================================================
// Reputation Service Class
// ============================================================================

export class ReputationService {
  private prisma: PrismaClient;
  private redis: RedisClient;
  private cachePrefix = 'dat:reputation:';
  private cacheTTL = 300; // 5 minutes
  private decayCachePrefix = 'dat:reputation:decay:';
  private decayCacheTTL = 1800; // 30 minutes (background refreshes every 15 min)

  constructor(prisma: PrismaClient, redis: RedisClient) {
    this.prisma = prisma;
    this.redis = redis;
  }

  // ==========================================================================
  // AutoTune Override Reading
  // ==========================================================================

  /**
   * Read all 20 tunable parameter overrides from Redis in one round-trip.
   * Returns numeric values for any overrides that exist, undefined otherwise.
   * Called at the top of recalculateTrustScore() so overrides apply everywhere.
   */
  async getEffectiveParams(): Promise<Record<string, number | undefined>> {
    const PARAM_NAMES = [
      'reliabilityWeight', 'performanceWeight', 'complianceWeight',
      'securityWeight', 'reportingFidelityWeight',
      'signalHalfLifeDays', 'signalAdjustmentCap',
      'velocityCapDailyMax', 'crossPillarFloor', 'crossPillarCap',
      'drTierHighThreshold', 'drTierMidThreshold', 'drTierLowThreshold',
      'rfConsistencyWeight', 'rfIntegrityWeight', 'rfLivenessWeight',
      'bondMultiplierMax', 'bondCap',
      'gapWarningThreshold', 'gapPenaltyThreshold',
    ];

    const keys = PARAM_NAMES.map(p => `dat:autotune:override:trust:${p}`);

    try {
      const values = await this.redis.mget(...keys);
      const result: Record<string, number | undefined> = {};
      for (let i = 0; i < PARAM_NAMES.length; i++) {
        result[PARAM_NAMES[i]] = values[i] !== null ? parseFloat(values[i]!) : undefined;
      }
      return result;
    } catch {
      // If Redis fails, return empty — all defaults apply
      return {};
    }
  }

  /**
   * Return all 20 tunable constants as flat JSON for the /admin/config endpoint.
   * Merges defaults with any active Redis overrides.
   */
  async getConfigWithOverrides(): Promise<Record<string, number>> {
    const overrides = await this.getEffectiveParams();
    return {
      reliabilityWeight: overrides.reliabilityWeight ?? SCORE_WEIGHTS.reliability,
      performanceWeight: overrides.performanceWeight ?? SCORE_WEIGHTS.performance,
      complianceWeight: overrides.complianceWeight ?? SCORE_WEIGHTS.compliance,
      securityWeight: overrides.securityWeight ?? SCORE_WEIGHTS.security,
      reportingFidelityWeight: overrides.reportingFidelityWeight ?? SCORE_WEIGHTS.reportingFidelity,
      signalHalfLifeDays: overrides.signalHalfLifeDays ?? SIGNAL_HALF_LIFE_DAYS,
      signalAdjustmentCap: overrides.signalAdjustmentCap ?? SIGNAL_ADJUSTMENT_CAP,
      velocityCapDailyMax: overrides.velocityCapDailyMax ?? VELOCITY_CAP_DAILY_MAX,
      crossPillarFloor: overrides.crossPillarFloor ?? CROSS_PILLAR_FLOOR,
      crossPillarCap: overrides.crossPillarCap ?? CROSS_PILLAR_CAP,
      drTierHighThreshold: overrides.drTierHighThreshold ?? DIMINISHING_RETURNS_TIERS[0].threshold,
      drTierMidThreshold: overrides.drTierMidThreshold ?? DIMINISHING_RETURNS_TIERS[1].threshold,
      drTierLowThreshold: overrides.drTierLowThreshold ?? DIMINISHING_RETURNS_TIERS[2].threshold,
      rfConsistencyWeight: overrides.rfConsistencyWeight ?? RF_CONSISTENCY_WEIGHT,
      rfIntegrityWeight: overrides.rfIntegrityWeight ?? RF_INTEGRITY_WEIGHT,
      rfLivenessWeight: overrides.rfLivenessWeight ?? RF_LIVENESS_WEIGHT,
      bondMultiplierMax: overrides.bondMultiplierMax ?? BOND_MULTIPLIER_MAX,
      bondCap: overrides.bondCap ?? BOND_CAP,
      gapWarningThreshold: overrides.gapWarningThreshold ?? GAP_WARNING_THRESHOLD,
      gapPenaltyThreshold: overrides.gapPenaltyThreshold ?? GAP_PENALTY_THRESHOLD,
    };
  }

  // ==========================================================================
  // Get Reputation Score
  // ==========================================================================

  async getReputationScore(agentDid: string): Promise<ReputationScore | null> {
    // Check cache first
    const cached = await this.redis.get(`${this.cachePrefix}${agentDid}`);
    if (cached) {
      return JSON.parse(cached);
    }

    // Get from database
    const score = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
    });

    if (!score) {
      return null;
    }

    const bondMultiplier = await this.getBondMultiplier(score.agentDid);

    const result: ReputationScore = {
      agentDid: score.agentDid,
      trustScore: Number(score.trustScore),
      reliabilityScore: Number(score.reliabilityScore),
      performanceScore: Number(score.performanceScore),
      complianceScore: Number(score.complianceScore),
      securityScore: Number(score.securityScore),
      reportingFidelityScore: Number(score.reportingFidelityScore),
      totalInteractions: Number(score.totalInteractions),
      successRate: await this.calculateSlidingSuccessRate(score.agentDid),
      avgResponseTime: score.avgResponseTime ?? undefined,
      fraudIncidents: score.fraudIncidents,
      investigationState: score.investigationState,
      lastActivity: score.lastActivity,
      bondMultiplier: bondMultiplier > 1.0 ? bondMultiplier : undefined,
      activityTier: score.activityTier,
      lastHeartbeat: score.lastHeartbeat ?? undefined,
      expectedActivityDays: score.expectedActivityDays,
    };

    // Cache the result
    await this.redis.setex(
      `${this.cachePrefix}${agentDid}`,
      this.cacheTTL,
      JSON.stringify(result)
    );

    return result;
  }

  // ==========================================================================
  // Initialize Reputation for New Agent
  // ==========================================================================

  async initializeReputation(agentDid: string): Promise<ReputationScore> {
    const initialScore = 50; // Start at neutral

    const score = await this.prisma.reputationScore.create({
      data: {
        agentDid,
        trustScore: initialScore,
        reliabilityScore: initialScore,
        performanceScore: initialScore,
        complianceScore: initialScore,
        securityScore: initialScore,
        reportingFidelityScore: initialScore,
        totalInteractions: 0,
        successfulActions: 0,
        failedActions: 0,
        blockedActions: 0,
        fraudIncidents: 0,
        violations: 0,
        warnings: 0,
        endorsements: 0,
      },
    });

    return {
      agentDid: score.agentDid,
      trustScore: Number(score.trustScore),
      reliabilityScore: Number(score.reliabilityScore),
      performanceScore: Number(score.performanceScore),
      complianceScore: Number(score.complianceScore),
      securityScore: Number(score.securityScore),
      reportingFidelityScore: Number(score.reportingFidelityScore),
      totalInteractions: 0,
      successRate: 0, // Start at 0 since there are no interactions yet
      fraudIncidents: 0,
      investigationState: score.investigationState,
      lastActivity: score.lastActivity,
      activityTier: score.activityTier,
    };
  }

  // ==========================================================================
  // Update Score Based on Events
  // ==========================================================================

  async updateScore(update: ScoreUpdate): Promise<ReputationScore> {
    const { agentDid, event, responseTime, details } = update;

    // Get or create reputation score
    let score = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
    });

    if (!score) {
      await this.initializeReputation(agentDid);
      score = await this.prisma.reputationScore.findUnique({
        where: { agentDid },
      });
    }

    if (!score) {
      throw new Error('Failed to initialize reputation score');
    }

    // Block score updates for blacklisted agents (permanent)
    if (score.investigationState === 'blacklisted') {
      throw new Error(`Agent ${agentDid} is blacklisted — score updates blocked`);
    }

    // Shadow scoring for frozen agents: compute adjustments against shadow values
    // instead of real values, write to shadow_* columns, still create signals
    if (score.investigationState === 'frozen') {
      return this.updateShadowScore(score, event, responseTime, details);
    }

    // Activity recovery: if agent was in a non-active watchdog tier, resume them
    if (score.activityTier !== 'active') {
      await this.prisma.reputationScore.update({
        where: { agentDid },
        data: {
          activityTier: 'active',
          silencePenaltyApplied: null,
        },
      });
      // Create audit signal for recovery
      await this.prisma.trustSignal.create({
        data: {
          agentDid,
          type: 'neutral',
          category: 'compliance',
          source: 'system',
          signal: 'silence_recovered',
          weight: 0,
          description: `Agent resumed reporting after ${score.activityTier} tier`,
        },
      });
    }

    // Calculate score adjustments based on event
    const adjustments = await this.calculateAdjustments(event, score, responseTime, details);

    // Update the score
    const updated = await this.prisma.reputationScore.update({
      where: { agentDid },
      data: {
        ...adjustments.data,
        lastActivity: new Date(),
      },
    });

    // Recalculate overall trust score
    await this.recalculateTrustScore(agentDid);

    // Invalidate cache
    await this.redis.del(`${this.cachePrefix}${agentDid}`);

    // Add trust signal
    if (adjustments.signal) {
      await this.addTrustSignal(adjustments.signal);
    }

    return this.getReputationScore(agentDid) as Promise<ReputationScore>;
  }

  // ==========================================================================
  // Shadow Score Update (for frozen agents)
  // ==========================================================================

  /**
   * Apply score updates to shadow fields instead of real scores.
   * The visible scores stay locked at 30. Shadow scores track what
   * the scores would be if the agent weren't frozen.
   */
  private async updateShadowScore(
    score: Prisma.ReputationScoreGetPayload<{}>,
    event: string,
    responseTime?: number,
    details?: Record<string, unknown>,
  ): Promise<ReputationScore> {
    const agentDid = score.agentDid;

    // Use shadow values (fall back to pre-freeze for first update)
    const preFreezeScores = score.preFreezeScores as Record<string, number> | null;
    const shadowR = score.shadowReliability !== null ? Number(score.shadowReliability) : (preFreezeScores?.reliability ?? 50);
    const shadowP = score.shadowPerformance !== null ? Number(score.shadowPerformance) : (preFreezeScores?.performance ?? 50);
    const shadowC = score.shadowCompliance !== null ? Number(score.shadowCompliance) : (preFreezeScores?.compliance ?? 50);
    const shadowS = score.shadowSecurity !== null ? Number(score.shadowSecurity) : (preFreezeScores?.security ?? 50);

    // Create a synthetic score object using shadow values for calculateAdjustments
    const syntheticScore = {
      ...score,
      reliabilityScore: new Prisma.Decimal(shadowR),
      performanceScore: new Prisma.Decimal(shadowP),
      complianceScore: new Prisma.Decimal(shadowC),
      securityScore: new Prisma.Decimal(shadowS),
    };

    const adjustments = await this.calculateAdjustments(event, syntheticScore, responseTime, details);

    // Extract the new shadow values from adjustments
    const shadowData: Record<string, unknown> = {
      lastActivity: new Date(),
    };

    // Map score field updates to shadow field updates
    if (adjustments.data.reliabilityScore !== undefined) {
      shadowData.shadowReliability = adjustments.data.reliabilityScore;
    }
    if (adjustments.data.performanceScore !== undefined) {
      shadowData.shadowPerformance = adjustments.data.performanceScore;
    }
    if (adjustments.data.complianceScore !== undefined) {
      shadowData.shadowCompliance = adjustments.data.complianceScore;
    }
    if (adjustments.data.securityScore !== undefined) {
      shadowData.shadowSecurity = adjustments.data.securityScore;
    }
    if (adjustments.data.reportingFidelityScore !== undefined) {
      shadowData.shadowReportingFidelity = adjustments.data.reportingFidelityScore;
    }

    // Recompute RF for shadow (derived metric, uses live data)
    const shadowRFScore = await this.computeReportingFidelityScore(agentDid, {
      lastHeartbeat: score.lastHeartbeat,
      expectedActivityDays: score.expectedActivityDays,
    });
    shadowData.shadowReportingFidelity = shadowRFScore;

    // Still update real counters (totalInteractions, successfulActions, etc.)
    // These are counter fields with { increment: N } syntax — kept on real record
    const counterFields = ['totalInteractions', 'successfulActions', 'failedActions', 'blockedActions', 'fraudIncidents', 'violations', 'warnings'] as const;
    for (const field of counterFields) {
      if ((adjustments.data as Record<string, unknown>)[field] !== undefined) {
        shadowData[field] = (adjustments.data as Record<string, unknown>)[field];
      }
    }
    if (adjustments.data.avgResponseTime !== undefined) shadowData.avgResponseTime = adjustments.data.avgResponseTime;

    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: shadowData,
    });

    // Still create trust signals (for audit trail)
    if (adjustments.signal) {
      // Direct create to avoid recalculating visible trust score
      await this.prisma.trustSignal.create({
        data: {
          agentDid: adjustments.signal.agentDid,
          type: adjustments.signal.type,
          category: adjustments.signal.category,
          source: adjustments.signal.source,
          signal: adjustments.signal.signal,
          description: adjustments.signal.description,
          weight: adjustments.signal.weight,
          metadata: adjustments.signal.metadata as Prisma.JsonValue,
          evidence: adjustments.signal.evidence,
          expiresAt: adjustments.signal.expiresAt,
        },
      });
      // Refresh decay cache with new signal
      await this.refreshSignalAdjustment(agentDid);
    }

    // DO NOT recalculate visible trust score — it stays at 30
    // Invalidate reputation cache so shadow data is fresh
    await this.redis.del(`${this.cachePrefix}${agentDid}`);

    return this.getReputationScore(agentDid) as Promise<ReputationScore>;
  }

  // ==========================================================================
  // Add Trust Signal
  // ==========================================================================

  async addTrustSignal(signal: TrustSignalInput): Promise<void> {
    // Ed25519 audit signature (graceful: unsigned if signing unavailable)
    let signatureFields: { signature?: string; signedPayload?: string; signerDid?: string } = {};
    try {
      const { signAuditRecord } = await import('../lib/auditSigner.js');
      const createdAt = new Date().toISOString();
      const canonicalPayload = JSON.stringify({
        agentDid: signal.agentDid,
        type: signal.type,
        category: signal.category,
        source: signal.source,
        signal: signal.signal,
        weight: Number(signal.weight),
        description: signal.description || null,
        metadata: signal.metadata || null,
        createdAt,
      });
      const signed = await signAuditRecord(canonicalPayload);
      if (signed) {
        signatureFields = signed;
      }
    } catch { /* signing is non-critical */ }

    await this.prisma.trustSignal.create({
      data: {
        agentDid: signal.agentDid,
        type: signal.type,
        category: signal.category,
        source: signal.source,
        signal: signal.signal,
        description: signal.description,
        weight: signal.weight,
        metadata: signal.metadata as Prisma.JsonValue,
        evidence: signal.evidence,
        expiresAt: signal.expiresAt,
        ...signatureFields,
      },
    });

    // Refresh decay cache with new signal included
    await this.refreshSignalAdjustment(signal.agentDid);

    // Recalculate trust score (will use the fresh cached decay value)
    await this.recalculateTrustScore(signal.agentDid);

    // Invalidate reputation score cache
    await this.redis.del(`${this.cachePrefix}${signal.agentDid}`);
  }

  // ==========================================================================
  // Get Trust Signals
  // ==========================================================================

  async getTrustSignals(
    agentDid: string,
    options?: {
      type?: string;
      category?: string;
      limit?: number;
    }
  ): Promise<unknown[]> {
    const where: Prisma.TrustSignalWhereInput = { agentDid };

    if (options?.type) {
      where.type = options.type;
    }

    if (options?.category) {
      where.category = options.category;
    }

    const signals = await this.prisma.trustSignal.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: options?.limit ?? 100,
    });

    return signals;
  }

  // ==========================================================================
  // Get Leaderboard
  // ==========================================================================

  async getLeaderboard(
    options?: {
      limit?: number;
      offset?: number;
      minInteractions?: number;
    }
  ): Promise<LeaderboardEntry[]> {
    const limit = options?.limit ?? 100;
    const offset = options?.offset ?? 0;
    const minInteractions = options?.minInteractions ?? 10;

    const scores = await this.prisma.reputationScore.findMany({
      where: {
        totalInteractions: { gte: minInteractions },
        investigationState: 'active',
      },
      orderBy: { trustScore: 'desc' },
      take: limit,
      skip: offset,
      select: {
        agentDid: true,
        trustScore: true,
        totalInteractions: true,
        successfulActions: true,
        failedActions: true,
        blockedActions: true,
      },
    });

    return scores.map((score, index) => ({
      rank: offset + index + 1,
      agentDid: score.agentDid,
      trustScore: Number(score.trustScore),
      totalInteractions: Number(score.totalInteractions),
      successRate: this.calculateSuccessRate(score),
    }));
  }

  // ==========================================================================
  // Get Reputation History
  // ==========================================================================

  async getReputationHistory(
    agentDid: string,
    period: 'hourly' | 'daily' | 'weekly' | 'monthly' = 'daily',
    limit: number = 30
  ): Promise<unknown[]> {
    const history = await this.prisma.reputationHistory.findMany({
      where: { agentDid, period },
      orderBy: { periodStart: 'desc' },
      take: limit,
    });

    return history.map((h) => ({
      periodStart: h.periodStart,
      periodEnd: h.periodEnd,
      trustScore: Number(h.trustScore),
      reliabilityScore: Number(h.reliabilityScore),
      performanceScore: Number(h.performanceScore),
      complianceScore: Number(h.complianceScore),
      securityScore: Number(h.securityScore),
      interactions: h.interactions,
      successRate: Number(h.successRate),
    }));
  }

  // ==========================================================================
  // Record History Snapshot
  // ==========================================================================

  async recordHistorySnapshot(
    agentDid: string,
    period: string,
    periodStart: Date,
    periodEnd: Date
  ): Promise<void> {
    const score = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
    });

    if (!score) return;

    await this.prisma.reputationHistory.create({
      data: {
        agentDid,
        trustScore: score.trustScore,
        reliabilityScore: score.reliabilityScore,
        performanceScore: score.performanceScore,
        complianceScore: score.complianceScore,
        securityScore: score.securityScore,
        reportingFidelityScore: score.reportingFidelityScore,
        period,
        periodStart,
        periodEnd,
        interactions: Number(score.totalInteractions),
        successRate: this.calculateSuccessRate(score),
        avgResponseTime: score.avgResponseTime,
      },
    });
  }

  // ==========================================================================
  // Private Helper Methods
  // ==========================================================================

  private calculateSuccessRate(score: {
    successfulActions: bigint;
    failedActions: bigint;
    blockedActions?: bigint;
  }): number {
    const blocked = score.blockedActions ? Number(score.blockedActions) : 0;
    const total = Number(score.successfulActions) + Number(score.failedActions) + blocked;
    if (total === 0) return 0; // Return 0 when there are no interactions yet
    return (Number(score.successfulActions) / total) * 100;
  }

  /**
   * Sliding window success rate: measures success over the last 500 interactions
   * instead of lifetime totals. This ensures recent behavior matters more than
   * ancient history — an agent that improved its behavior sees results faster.
   */
  private async calculateSlidingSuccessRate(agentDid: string): Promise<number> {
    const recentSignals = await this.prisma.trustSignal.findMany({
      where: { agentDid },
      orderBy: { createdAt: 'desc' },
      take: SLIDING_WINDOW_SIZE,
      select: { signal: true, type: true },
    });

    if (recentSignals.length === 0) return 0;

    const successSignals = new Set(['action_success', 'verification_completed']);
    const failureSignals = new Set([
      'action_failure', 'action_blocked', 'policy_violation',
      'fraud_detected', 'fraud_detected_glass_floor', 'violation_glass_floor',
    ]);

    let successes = 0;
    let total = 0;

    for (const sig of recentSignals) {
      if (successSignals.has(sig.signal)) {
        successes++;
        total++;
      } else if (failureSignals.has(sig.signal)) {
        total++;
      }
      // Skip neutral/informational signals
    }

    if (total === 0) return 0;
    return (successes / total) * 100;
  }

  private async calculateAdjustments(
    event: string,
    score: Prisma.ReputationScoreGetPayload<{}>,
    responseTime?: number,
    details?: Record<string, unknown>
  ): Promise<{
    data: Prisma.ReputationScoreUpdateInput;
    signal?: TrustSignalInput;
  }> {
    const agentDid = score.agentDid;
    const firstSeen = score.firstSeen;
    const actionType = (details?.action as string) || event;

    const data: Prisma.ReputationScoreUpdateInput = {
      totalInteractions: { increment: 1 },
    };

    let signal: TrustSignalInput | undefined;

    // === Glass Floor Check for fraud/violation ===
    if (event === 'fraud' || event === 'violation') {
      const glassFloor = this.applyGlassFloorDrop(event as 'fraud' | 'violation', score);

      if (glassFloor) {
        // Glass floor applies: drop all components to reach target trust
        data.reliabilityScore = Math.max(0, Number(score.reliabilityScore) + glassFloor.drop);
        data.performanceScore = Math.max(0, Number(score.performanceScore) + glassFloor.drop);
        data.complianceScore = Math.max(0, Number(score.complianceScore) + glassFloor.drop);
        data.securityScore = Math.max(0, Number(score.securityScore) + glassFloor.drop);
        data.reportingFidelityScore = Math.max(0, Number(score.reportingFidelityScore) + glassFloor.drop);

        if (event === 'fraud') {
          data.fraudIncidents = { increment: 1 };
          signal = {
            agentDid, type: 'negative', category: 'fraud', source: 'system',
            signal: 'fraud_detected_glass_floor', weight: -1.0,
            description: `Glass floor: trust ${Number(score.trustScore).toFixed(1)} → ${glassFloor.targetScore}`,
          };
        } else {
          data.violations = { increment: 1 };
          signal = {
            agentDid, type: 'negative', category: 'compliance', source: 'system',
            signal: 'violation_glass_floor', weight: -0.8,
            description: `Glass floor: trust ${Number(score.trustScore).toFixed(1)} → ${glassFloor.targetScore}`,
          };
        }

        return { data, signal };
      }
      // No glass floor applies — fall through to normal switch logic
    }

    switch (event) {
      case 'action_success':
        data.successfulActions = { increment: 1 };
        data.reliabilityScore = await this.adjustScore(agentDid, Number(score.reliabilityScore), 2.0, firstSeen, actionType);

        // Small compliance boost: successful actions prove the agent follows rules.
        // +0.5 is modest enough to not dominate, but prevents compliance from stagnating at 50.
        data.complianceScore = await this.adjustScore(agentDid, Number(score.complianceScore), 0.5, firstSeen, actionType);

        if (responseTime !== undefined) {
          // Update average response time (exponential moving average)
          const currentAvg = score.avgResponseTime ?? responseTime;
          data.avgResponseTime = Math.round(currentAvg * 0.9 + responseTime * 0.1);

          // Adjust performance score based on response time
          if (responseTime < 100) {
            data.performanceScore = await this.adjustScore(agentDid, Number(score.performanceScore), 3.0, firstSeen, actionType);
          } else if (responseTime < 500) {
            data.performanceScore = await this.adjustScore(agentDid, Number(score.performanceScore), 2.0, firstSeen, actionType);
          } else {
            data.performanceScore = await this.adjustScore(agentDid, Number(score.performanceScore), 1.0, firstSeen, actionType);
          }
        }

        signal = {
          agentDid: score.agentDid,
          type: 'positive',
          category: 'performance',
          source: 'automated',
          signal: 'action_success',
          weight: 0.1,
        };
        break;

      case 'action_failure':
        data.failedActions = { increment: 1 };
        // Reduced from -5.0 to -3.0: with anti-farming damping positive gains (+2.0 → ~0.5 effective),
        // the old -5.0 penalty created a 10:1 effective ratio making recovery nearly impossible.
        // At -3.0, agents with 70%+ success rate can gradually recover reliability.
        data.reliabilityScore = await this.adjustScore(agentDid, Number(score.reliabilityScore), -3.0, firstSeen);

        signal = {
          agentDid: score.agentDid,
          type: 'negative',
          category: 'performance',
          source: 'automated',
          signal: 'action_failure',
          weight: -0.1,
        };
        break;

      case 'action_blocked':
        data.blockedActions = { increment: 1 };
        data.complianceScore = await this.adjustScore(agentDid, Number(score.complianceScore), -0.5, firstSeen);

        signal = {
          agentDid: score.agentDid,
          type: 'negative',
          category: 'compliance',
          source: 'automated',
          signal: 'action_blocked',
          weight: -0.2,
        };
        break;

      case 'delegation_success': {
        // Reward reliability (completed work) and performance (trust in judgment)
        const reliabilityBoost = 3;
        const performanceBoost = 2;
        data.reliabilityScore = await this.adjustScore(agentDid, Number(score.reliabilityScore), reliabilityBoost, firstSeen, actionType);
        data.performanceScore = await this.adjustScore(agentDid, Number(score.performanceScore), performanceBoost, firstSeen, actionType);
        data.successfulActions = { increment: 1 };

        signal = {
          agentDid: score.agentDid,
          type: 'positive',
          category: 'delegation' as TrustSignalInput['category'],
          source: (details?.source as TrustSignalInput['source']) || 'system',
          signal: (details?.type as string) === 'delegation_judgment' ? 'delegation_judgment_good' : 'delegation_execution_success',
          weight: 0.5,
          description: `Delegation ${(details?.type as string) === 'delegation_judgment' ? 'judgment' : 'execution'} succeeded`,
        };
        break;
      }

      case 'delegation_failure': {
        // Penalize reliability and performance
        const reliabilityPenalty = -4;
        const performancePenalty = -3;
        data.reliabilityScore = await this.adjustScore(agentDid, Number(score.reliabilityScore), reliabilityPenalty, firstSeen, actionType);
        data.performanceScore = await this.adjustScore(agentDid, Number(score.performanceScore), performancePenalty, firstSeen, actionType);
        data.failedActions = { increment: 1 };

        signal = {
          agentDid: score.agentDid,
          type: 'negative',
          category: 'delegation' as TrustSignalInput['category'],
          source: (details?.source as TrustSignalInput['source']) || 'system',
          signal: (details?.type as string) === 'delegation_judgment' ? 'delegation_judgment_bad' : 'delegation_execution_failure',
          weight: -0.6,
          description: `Delegation ${(details?.type as string) === 'delegation_judgment' ? 'judgment' : 'execution'} failed`,
        };
        break;
      }

      case 'verification':
        data.complianceScore = await this.adjustScore(agentDid, Number(score.complianceScore), 2.0, firstSeen, actionType);

        signal = {
          agentDid: score.agentDid,
          type: 'positive',
          category: 'verification',
          source: 'system',
          signal: 'verification_completed',
          weight: 0.5,
        };
        break;

      case 'violation':
        data.violations = { increment: 1 };
        data.complianceScore = await this.adjustScore(agentDid, Number(score.complianceScore), -5.0, firstSeen);
        data.securityScore = await this.adjustScore(agentDid, Number(score.securityScore), -2.0, firstSeen);

        signal = {
          agentDid: score.agentDid,
          type: 'negative',
          category: 'compliance',
          source: 'system',
          signal: 'policy_violation',
          weight: -0.8,
        };
        break;

      case 'fraud':
        data.fraudIncidents = { increment: 1 };
        data.securityScore = await this.adjustScore(agentDid, Number(score.securityScore), -10.0, firstSeen);
        data.trustScore = await this.adjustScore(agentDid, Number(score.trustScore), -15.0, firstSeen);

        signal = {
          agentDid: score.agentDid,
          type: 'negative',
          category: 'fraud',
          source: 'system',
          signal: 'fraud_detected',
          weight: -1.0,
        };
        break;
    }

    // === Signal metadata enrichment ===
    // Tag signals with source-specific metadata for audit trail traceability.
    if (signal && details?.source) {
      const integrationSource = details.source as string;

      if (integrationSource === 'okta_event_hook') {
        // Okta third-party integration
        signal.source = 'third_party';
        signal.description = `Okta: ${details.oktaEventType || event} (${details.oktaOutcome || 'unknown'})`;
        signal.metadata = {
          integration: 'okta',
          oktaEventType: details.oktaEventType,
          oktaEventId: details.oktaEventId,
          oktaSeverity: details.oktaSeverity,
          oktaOutcome: details.oktaOutcome,
          actorDisplayName: details.actorDisplayName,
          pillar: details.pillar,
          timestamp: details.timestamp,
        };
      } else if (integrationSource === 'dat_agent_framework') {
        // DAT agent tool execution — capture tool name, task ID, action for audit trail
        signal.metadata = {
          source: integrationSource,
          tool: details.tool,
          taskId: details.taskId,
          action: details.action,
          ...(details.totalSteps !== undefined ? { totalSteps: details.totalSteps } : {}),
          ...(details.type ? { type: details.type } : {}),
        };
      } else if (integrationSource === 'openclaw_tool_call' || integrationSource === 'openclaw_conversation') {
        // OpenClaw plugin — capture tool name, error, and source for audit trail
        signal.source = 'third_party';
        signal.metadata = {
          integration: 'openclaw',
          source: integrationSource,
          ...(details.tool ? { tool: details.tool } : {}),
          ...(details.type ? { type: details.type } : {}),
          ...(details.note ? { note: details.note } : {}),
          ...(details.error ? { error: details.error } : {}),
        };
      }
    }

    return { data, signal };
  }

  // ==========================================================================
  // Score Adjustment with Anti-Farming Pipeline
  // ==========================================================================

  private async adjustScore(
    agentDid: string,
    current: number,
    adjustment: number,
    firstSeen: Date,
    actionType?: string
  ): Promise<number> {
    // Negative adjustments bypass diminishing/maturity/diversity but are velocity-capped
    if (adjustment <= 0) {
      try {
        const penaltyKey = `${PENALTY_VELOCITY_REDIS_PREFIX}${agentDid}`;
        const currentPenaltyStr = await this.redis.get(penaltyKey);
        const currentPenalty = currentPenaltyStr ? parseFloat(currentPenaltyStr) : 0;
        const remaining = PENALTY_VELOCITY_CAP_DAILY_MAX - currentPenalty; // remaining is negative or zero
        if (remaining >= 0) {
          return current; // Penalty cap exhausted for today
        }
        let effectivePenalty = adjustment;
        if (effectivePenalty < remaining) {
          effectivePenalty = remaining; // Clamp to remaining cap
        }
        const exists = await this.redis.exists(penaltyKey);
        await this.redis.incrbyfloat(penaltyKey, effectivePenalty);
        if (!exists) {
          await this.redis.expire(penaltyKey, VELOCITY_TTL_SECONDS);
        }
        return Math.max(0, Math.min(100, current + effectivePenalty));
      } catch {
        // Redis error: fall through to uncapped penalty (safe default)
        return Math.max(0, Math.min(100, current + adjustment));
      }
    }

    // === Positive adjustment pipeline ===

    // Step 1: Diminishing returns (based on current component score)
    let effective = adjustment * getDiminishingMultiplier(current);

    // Step 2: Maturity multiplier (based on agent age)
    const ageDays = this.getAgentAgeDays(firstSeen);
    effective *= getMaturityMultiplier(ageDays);

    // Step 3: Diversity multiplier (based on action type repetition)
    if (actionType) {
      try {
        const diversityMult = await this.getDiversityMultiplier(agentDid, actionType);
        effective *= diversityMult;
      } catch {
        // Redis error: skip diversity check, allow full gain
      }
    }

    // Step 4: Velocity cap (max daily positive gain)
    try {
      const remaining = await this.getVelocityRemaining(agentDid);
      if (remaining <= 0) {
        return current; // Daily cap reached, no positive gain
      }
      if (effective > remaining) {
        effective = remaining; // Clamp to remaining cap
      }
      await this.recordVelocityGain(agentDid, effective);
    } catch {
      // Redis error: skip velocity cap, allow full gain
    }

    return Math.max(0, Math.min(100, current + effective));
  }

  // ==========================================================================
  // Anti-Farming Helper Methods
  // ==========================================================================

  private getAgentAgeDays(firstSeen: Date): number {
    return (Date.now() - firstSeen.getTime()) / (1000 * 60 * 60 * 24);
  }

  private async getDiversityMultiplier(agentDid: string, actionType: string): Promise<number> {
    const key = `${DIVERSITY_REDIS_PREFIX}${agentDid}`;
    const count = await this.redis.hincrby(key, actionType, 1);

    // Set TTL on first action type for this key
    if (count === 1) {
      const ttl = await this.redis.ttl(key);
      if (ttl === -1) {
        await this.redis.expire(key, DIVERSITY_TTL_SECONDS);
      }
    }

    for (const tier of DIVERSITY_TIERS) {
      if (count <= tier.maxCount) {
        return tier.multiplier;
      }
    }
    return 0.25; // 31+ repetitions: quarter credit
  }

  private async getVelocityRemaining(agentDid: string): Promise<number> {
    const key = `${VELOCITY_REDIS_PREFIX}${agentDid}`;
    const currentStr = await this.redis.get(key);
    const current = currentStr ? parseFloat(currentStr) : 0;
    return Math.max(0, VELOCITY_CAP_DAILY_MAX - current);
  }

  private async recordVelocityGain(agentDid: string, gain: number): Promise<void> {
    const key = `${VELOCITY_REDIS_PREFIX}${agentDid}`;
    const exists = await this.redis.exists(key);
    await this.redis.incrbyfloat(key, gain);
    if (!exists) {
      await this.redis.expire(key, VELOCITY_TTL_SECONDS);
    }
  }

  private applyGlassFloorDrop(
    event: 'fraud' | 'violation',
    score: Prisma.ReputationScoreGetPayload<{}>
  ): { drop: number; targetScore: number } | null {
    const floors = event === 'fraud' ? GLASS_FLOOR_FRAUD : GLASS_FLOOR_VIOLATION;
    const currentTrust = Number(score.trustScore);

    for (const floor of floors) {
      if (currentTrust >= floor.minScore) {
        const totalDrop = currentTrust - floor.dropTo;
        if (totalDrop <= 0) return null;
        // Each component drops by totalDrop (weights sum to 1.0,
        // so dropping each component by D reduces trust by D)
        return { drop: -totalDrop, targetScore: floor.dropTo };
      }
    }
    return null; // No glass floor applies, use normal penalty
  }

  // ==========================================================================
  // Signal Decay Cache (Materialized View)
  // ==========================================================================

  /**
   * Compute signal adjustment from database (full calculation).
   * Queries all active trust signals and applies exponential half-life decay.
   * This is the source-of-truth computation — cached results are derived from this.
   */
  async computeSignalAdjustment(agentDid: string, ov: Record<string, number | undefined> = {}): Promise<number> {
    const signals = await this.prisma.trustSignal.findMany({
      where: {
        agentDid,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { weight: true, createdAt: true },
    });

    let signalAdjustment = 0;
    const now = new Date();
    const halfLife = ov.signalHalfLifeDays ?? SIGNAL_HALF_LIFE_DAYS;

    for (const signal of signals) {
      const ageInDays =
        (now.getTime() - signal.createdAt.getTime()) / (1000 * 60 * 60 * 24);
      // Half-life exponential decay: signal retains 50% weight every halfLife days.
      // Unlike linear decay (which drops to zero), signals asymptotically approach zero
      // but never fully disappear — giving historical context while prioritizing recency.
      const decay = Math.pow(0.5, ageInDays / halfLife);
      signalAdjustment += Number(signal.weight) * decay * 10; // Scale weight to score impact
    }

    return signalAdjustment;
  }

  /**
   * Get cached signal adjustment or compute fresh if cache miss.
   * Background worker refreshes every 15 minutes to account for decay drift.
   */
  private async getCachedSignalAdjustment(agentDid: string, ov: Record<string, number | undefined> = {}): Promise<number> {
    // When AutoTune overrides are active for signalHalfLifeDays, skip the cache
    // to ensure the override takes effect immediately
    if (ov.signalHalfLifeDays === undefined) {
      const cached = await this.redis.get(`${this.decayCachePrefix}${agentDid}`);
      if (cached) {
        return JSON.parse(cached).signalAdjustment;
      }
    }

    // Compute fresh and cache
    const signalAdjustment = await this.computeSignalAdjustment(agentDid, ov);
    await this.redis.setex(
      `${this.decayCachePrefix}${agentDid}`,
      this.decayCacheTTL,
      JSON.stringify({ signalAdjustment, calculatedAt: new Date().toISOString() })
    );
    return signalAdjustment;
  }

  /**
   * Refresh decay cache for a single agent.
   * Called after signal mutations (addTrustSignal) to ensure immediate accuracy.
   */
  async refreshSignalAdjustment(agentDid: string): Promise<void> {
    const signalAdjustment = await this.computeSignalAdjustment(agentDid);
    await this.redis.setex(
      `${this.decayCachePrefix}${agentDid}`,
      this.decayCacheTTL,
      JSON.stringify({ signalAdjustment, calculatedAt: new Date().toISOString() })
    );
  }

  /**
   * Refresh decay cache for ALL agents with trust signals.
   * Called by the background worker every 15 minutes to account for
   * natural decay drift (signals age even without new events).
   */
  async refreshAllSignalAdjustments(): Promise<{ agentsRefreshed: number; durationMs: number }> {
    const start = Date.now();

    const agents = await this.prisma.trustSignal.findMany({
      distinct: ['agentDid'],
      select: { agentDid: true },
    });

    for (const { agentDid } of agents) {
      await this.refreshSignalAdjustment(agentDid);
    }

    return {
      agentsRefreshed: agents.length,
      durationMs: Date.now() - start,
    };
  }

  // ==========================================================================
  // Oracle Sync Job (Background Worker)
  // ==========================================================================

  async runOracleSyncJob(): Promise<{
    expiredVerifications: number;
    expiredBadges: number;
    top100Changes: { entered: string[]; exited: string[] };
    expiringSoon: number;
    durationMs: number;
  }> {
    const start = Date.now();
    let expiredVerifications = 0;
    let expiredBadges = 0;

    // 1. Auto-expire overdue verifications (pending/in_progress past expiresAt)
    const overdueVerifications = await this.prisma.oracleVerification.findMany({
      where: {
        status: { in: ['pending', 'in_progress'] },
        expiresAt: { lt: new Date() },
      },
      select: { id: true, agentDid: true },
    });

    for (const v of overdueVerifications) {
      await this.prisma.oracleVerification.update({
        where: { id: v.id },
        data: { status: 'expired' },
      });
      expiredVerifications++;
    }

    // 2. Auto-expire oracle_verified badges past their expiresAt
    const expiredOracleBadges = await this.prisma.badge.findMany({
      where: {
        badgeType: 'oracle_verified',
        expiresAt: { not: null, lt: new Date() },
      },
      select: { id: true, agentDid: true },
    });

    for (const b of expiredOracleBadges) {
      try {
        await this.prisma.badge.delete({ where: { id: b.id } });
      } catch {
        // Badge may have been manually revoked — ignore
        continue;
      }

      // Reset oracleVerificationStatus if no active badge remains
      const stillHasBadge = await this.prisma.badge.findFirst({
        where: {
          agentDid: b.agentDid,
          badgeType: 'oracle_verified',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });

      if (!stillHasBadge) {
        await this.prisma.reputationScore.update({
          where: { agentDid: b.agentDid },
          data: { oracleVerificationStatus: null, lastOracleVerifiedAt: null },
        });
      }

      await this.redis.del(`${this.cachePrefix}${b.agentDid}`);
      expiredBadges++;
    }

    // 3. Detect top-100 changes (diff against cached list)
    const currentTop100 = await this.prisma.reputationScore.findMany({
      where: { investigationState: 'active' },
      orderBy: { trustScore: 'desc' },
      take: 100,
      select: { agentDid: true },
    });
    const currentDids = new Set(currentTop100.map(a => a.agentDid));

    const cachedRaw = await this.redis.get('dat:oracle:top100');
    const previousDids: Set<string> = cachedRaw
      ? new Set(JSON.parse(cachedRaw) as string[])
      : new Set();

    const entered = [...currentDids].filter(d => !previousDids.has(d));
    const exited = [...previousDids].filter(d => !currentDids.has(d));

    await this.redis.set('dat:oracle:top100', JSON.stringify([...currentDids]));

    // 4. Count badges expiring within 7 days
    const sevenDaysFromNow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const expiringSoonCount = await this.prisma.badge.count({
      where: {
        badgeType: 'oracle_verified',
        expiresAt: { gt: new Date(), lt: sevenDaysFromNow },
      },
    });

    return {
      expiredVerifications,
      expiredBadges,
      top100Changes: { entered, exited },
      expiringSoon: expiringSoonCount,
      durationMs: Date.now() - start,
    };
  }

  // ==========================================================================
  // Activity Watchdog (Background Worker)
  // ==========================================================================

  /**
   * Run the activity watchdog: scan all agents, detect silence, apply tier transitions.
   * Called by the background worker every 15 minutes.
   *
   * Silence tiers based on `daysSinceActivity / expectedActivityDays`:
   * - active:    < 1× (normal operation)
   * - warning:   ≥ 1× and < 2× (neutral signal, no score impact)
   * - penalized: ≥ 2× and < 4× (reliability -3/day via penalty signal)
   * - dormant:   ≥ 4× (reliability -5, compliance -2/day, auto-escalate to investigating)
   *
   * Grace period: If silencePenaltyApplied is null (never penalized before),
   * first assessment applies warning regardless of computed tier.
   */
  async runActivityWatchdog(): Promise<{
    scanned: number;
    warnings: number;
    penalized: number;
    dormant: number;
    escalated: number;
    recovered: number;
    gapWarnings: number;
    gapPenalties: number;
    durationMs: number;
  }> {
    const start = Date.now();
    let scanned = 0;
    let warnings = 0;
    let penalized = 0;
    let dormant = 0;
    let escalated = 0;
    let recovered = 0;
    let gapWarnings = 0;
    let gapPenalties = 0;
    const scannedAgentDids: string[] = []; // Collect for gap ratio pass

    const BATCH_SIZE = 100;
    let skip = 0;
    let hasMore = true;

    while (hasMore) {
      const agents = await this.prisma.reputationScore.findMany({
        where: {
          investigationState: { in: ['active', 'investigating'] },
        },
        take: BATCH_SIZE,
        skip,
        select: {
          agentDid: true,
          activityTier: true,
          lastActivity: true,
          lastHeartbeat: true,
          silencePenaltyApplied: true,
          expectedActivityDays: true,
          investigationState: true,
        },
      });

      if (agents.length < BATCH_SIZE) {
        hasMore = false;
      }
      skip += BATCH_SIZE;

      for (const agent of agents) {
        scanned++;
        scannedAgentDids.push(agent.agentDid);

        // "Last proof of life" = max(lastActivity, lastHeartbeat) with null-safety
        const lastProofOfLife = agent.lastHeartbeat
          ? new Date(Math.max(agent.lastActivity.getTime(), agent.lastHeartbeat.getTime()))
          : agent.lastActivity;

        const daysSilent = (Date.now() - lastProofOfLife.getTime()) / (1000 * 60 * 60 * 24);
        const ratio = daysSilent / agent.expectedActivityDays;

        // Determine target tier
        let targetTier: string;
        if (ratio >= 4) {
          targetTier = 'dormant';
        } else if (ratio >= 2) {
          targetTier = 'penalized';
        } else if (ratio >= 1) {
          targetTier = 'warning';
        } else {
          targetTier = 'active';
        }

        // Grace period: first assessment applies warning regardless of computed tier
        if (agent.silencePenaltyApplied === null && targetTier !== 'active' && agent.activityTier === 'active') {
          targetTier = 'warning';
        }

        const currentTier = agent.activityTier;

        // Tier changed — apply transition
        if (targetTier !== currentTier) {
          const updateData: Record<string, unknown> = {
            activityTier: targetTier,
          };

          if (targetTier === 'active') {
            // Recovered — clear penalty timestamp
            updateData.silencePenaltyApplied = null;
            recovered++;
          } else if (targetTier === 'warning') {
            warnings++;
            // Create neutral warning signal (no score impact)
            await this.prisma.trustSignal.create({
              data: {
                agentDid: agent.agentDid,
                type: 'neutral',
                category: 'compliance',
                source: 'system',
                signal: 'silence_warning',
                weight: 0,
                description: `Agent silent for ${Math.round(daysSilent)}d (expected: ${agent.expectedActivityDays}d)`,
                metadata: { daysSilent: Math.round(daysSilent * 10) / 10, tier: 'warning' } as unknown as Prisma.JsonValue,
              },
            });
          } else if (targetTier === 'penalized') {
            penalized++;
            // Apply penalty signal
            updateData.silencePenaltyApplied = new Date();
            await this.applyWatchdogPenalty(agent.agentDid, daysSilent, 'penalized');
          } else if (targetTier === 'dormant') {
            dormant++;
            // Apply dormant penalty + auto-escalate to investigating
            updateData.silencePenaltyApplied = new Date();
            await this.applyWatchdogPenalty(agent.agentDid, daysSilent, 'dormant');

            // Auto-escalate to investigating if currently active
            if (agent.investigationState === 'active') {
              updateData.investigationState = 'investigating';
              escalated++;
            }

            // Award dormant_agent badge (idempotent — check if exists)
            const existingBadge = await this.prisma.badge.findFirst({
              where: { agentDid: agent.agentDid, badgeType: 'dormant_agent' },
            });
            if (!existingBadge) {
              await this.prisma.badge.create({
                data: {
                  agentDid: agent.agentDid,
                  badgeType: 'dormant_agent',
                  name: 'Dormant Agent',
                  description: `Agent dormant: silent for ${Math.round(daysSilent)}d`,
                  tier: 'bronze',
                },
              });
            }
          }

          await this.prisma.reputationScore.update({
            where: { agentDid: agent.agentDid },
            data: updateData,
          });

          // Invalidate cache
          await this.redis.del(`${this.cachePrefix}${agent.agentDid}`);
        } else if (
          // Already in penalized/dormant tier — apply recurring penalty (24h cooldown)
          (currentTier === 'penalized' || currentTier === 'dormant') &&
          agent.silencePenaltyApplied &&
          (Date.now() - agent.silencePenaltyApplied.getTime()) > 24 * 60 * 60 * 1000
        ) {
          await this.applyWatchdogPenalty(agent.agentDid, daysSilent, currentTier);
          await this.prisma.reputationScore.update({
            where: { agentDid: agent.agentDid },
            data: { silencePenaltyApplied: new Date() },
          });

          if (currentTier === 'penalized') penalized++;
          if (currentTier === 'dormant') dormant++;
        }
      }
    }

    // ========================================================================
    // Phase 2: Cross-reference gap ratio check
    // Compare per-agent authorization counts (from authorization-service via Redis)
    // against reported events (TrustSignal table). High gap = selective reporting.
    // ========================================================================
    for (const agentDid of scannedAgentDids) {
      try {
        // 24h cooldown — max 1 gap signal per agent per day
        const cooldownKey = `${GAP_COOLDOWN_PREFIX}${agentDid}`;
        const hasCooldown = await this.redis.get(cooldownKey);
        if (hasCooldown) continue;

        const gap = await this.computeGapRatio(agentDid);
        if (gap.status === 'insufficient_data') continue;

        if (gap.status === 'penalty') {
          // 50%+ gap — compliance penalty
          await this.prisma.trustSignal.create({
            data: {
              agentDid,
              type: 'negative',
              category: 'compliance',
              source: 'system',
              signal: 'selective_reporting_penalty',
              weight: -0.3,
              description: `Selective reporting: ${Math.round(gap.gapRatio * 100)}% gap (${gap.totalReported}/${gap.totalAuthorizations} events reported)`,
              metadata: {
                totalAuthorizations: gap.totalAuthorizations,
                totalReported: gap.totalReported,
                gapRatio: gap.gapRatio,
                windowDays: GAP_WINDOW_DAYS,
              } as unknown as Prisma.JsonValue,
            },
          });
          await this.redis.setex(cooldownKey, 86400, '1');
          gapPenalties++;
        } else if (gap.status === 'warning') {
          // 30-50% gap — neutral warning (audit trail, no score impact)
          await this.prisma.trustSignal.create({
            data: {
              agentDid,
              type: 'neutral',
              category: 'compliance',
              source: 'system',
              signal: 'selective_reporting_warning',
              weight: 0,
              description: `Reporting gap detected: ${Math.round(gap.gapRatio * 100)}% gap (${gap.totalReported}/${gap.totalAuthorizations} events reported)`,
              metadata: {
                totalAuthorizations: gap.totalAuthorizations,
                totalReported: gap.totalReported,
                gapRatio: gap.gapRatio,
                windowDays: GAP_WINDOW_DAYS,
              } as unknown as Prisma.JsonValue,
            },
          });
          await this.redis.setex(cooldownKey, 86400, '1');
          gapWarnings++;
        }
      } catch (error) {
        // Non-fatal — don't let one agent's gap check break the whole cycle
      }
    }

    // Cache summary for admin endpoint
    const summary = { scanned, warnings, penalized, dormant, escalated, recovered, gapWarnings, gapPenalties, durationMs: Date.now() - start };
    try {
      await this.redis.setex('dat:watchdog:summary', 900, JSON.stringify(summary));
    } catch {
      // Non-fatal
    }

    return summary;
  }

  /**
   * Apply watchdog penalty signals (direct create, bypass anti-farming pipeline).
   */
  private async applyWatchdogPenalty(
    agentDid: string,
    daysSilent: number,
    tier: 'penalized' | 'dormant',
  ): Promise<void> {
    if (tier === 'penalized') {
      // Reliability -3 per penalty cycle
      await this.prisma.trustSignal.create({
        data: {
          agentDid,
          type: 'negative',
          category: 'performance',
          source: 'system',
          signal: 'silence_penalty',
          weight: -0.3,
          description: `Silence penalty (penalized tier): ${Math.round(daysSilent)}d silent`,
          metadata: { daysSilent: Math.round(daysSilent * 10) / 10, tier } as unknown as Prisma.JsonValue,
        },
      });
    } else {
      // Dormant: Reliability -5, Compliance -2 per penalty cycle
      await this.prisma.trustSignal.create({
        data: {
          agentDid,
          type: 'negative',
          category: 'performance',
          source: 'system',
          signal: 'silence_penalty',
          weight: -0.5,
          description: `Silence penalty (dormant tier): ${Math.round(daysSilent)}d silent`,
          metadata: { daysSilent: Math.round(daysSilent * 10) / 10, tier } as unknown as Prisma.JsonValue,
        },
      });
      await this.prisma.trustSignal.create({
        data: {
          agentDid,
          type: 'negative',
          category: 'compliance',
          source: 'system',
          signal: 'silence_compliance_penalty',
          weight: -0.2,
          description: `Compliance penalty (dormant tier): ${Math.round(daysSilent)}d silent`,
          metadata: { daysSilent: Math.round(daysSilent * 10) / 10, tier } as unknown as Prisma.JsonValue,
        },
      });
    }

    // Refresh decay cache and recalculate trust score
    await this.refreshSignalAdjustment(agentDid);
    await this.recalculateTrustScore(agentDid);
    await this.redis.del(`${this.cachePrefix}${agentDid}`);
  }

  // ==========================================================================
  // Cross-Reference Monitoring (Phase 2): Gap Ratio
  // ==========================================================================

  /**
   * Compute the gap ratio between authorizations issued and events reported.
   * Reads authorization counts from Redis (written by authorization-service).
   * Reads reported event count from TrustSignal table.
   */
  async computeGapRatio(agentDid: string, ov: Record<string, number | undefined> = {}): Promise<{
    totalAuthorizations: number;
    totalReported: number;
    gapRatio: number;
    status: 'warning' | 'penalty' | 'ok' | 'insufficient_data';
  }> {
    // Sum authorization counts over the last GAP_WINDOW_DAYS days
    let totalAuthorizations = 0;
    const now = new Date();
    const pipeline = this.redis.pipeline();
    for (let i = 0; i < GAP_WINDOW_DAYS; i++) {
      const d = new Date(now.getTime() - i * 86400000);
      const dateStr = d.toISOString().slice(0, 10);
      pipeline.get(`dat:authz:count:${agentDid}:${dateStr}`);
    }
    const results = await pipeline.exec();
    if (results) {
      for (const [err, val] of results) {
        if (!err && val) totalAuthorizations += parseInt(val as string, 10) || 0;
      }
    }

    // Not enough data to compute a meaningful ratio
    if (totalAuthorizations < GAP_MIN_AUTHORIZATIONS) {
      return { totalAuthorizations, totalReported: 0, gapRatio: 0, status: 'insufficient_data' };
    }

    // Count reported events in the same window
    const windowStart = new Date(now.getTime() - GAP_WINDOW_DAYS * 86400000);
    const totalReported = await this.prisma.trustSignal.count({
      where: {
        agentDid,
        createdAt: { gte: windowStart },
        source: { not: 'system' }, // Exclude system-generated signals (watchdog, governance)
      },
    });

    const gapRatio = totalAuthorizations > 0
      ? (totalAuthorizations - totalReported) / totalAuthorizations
      : 0;

    const effectivePenaltyThreshold = ov.gapPenaltyThreshold ?? GAP_PENALTY_THRESHOLD;
    const effectiveWarningThreshold = ov.gapWarningThreshold ?? GAP_WARNING_THRESHOLD;

    let status: 'warning' | 'penalty' | 'ok' | 'insufficient_data' = 'ok';
    if (gapRatio >= effectivePenaltyThreshold) {
      status = 'penalty';
    } else if (gapRatio >= effectiveWarningThreshold) {
      status = 'warning';
    }

    return { totalAuthorizations, totalReported, gapRatio: Math.round(gapRatio * 1000) / 1000, status };
  }

  // ==========================================================================
  // Reporting Fidelity Score (5th Pillar — Phase 4)
  // ==========================================================================

  /**
   * Compute the Reporting Fidelity score from 3 sub-components:
   * 1. Consistency (40%) — signal frequency variance over last 7 days
   * 2. Integrity (40%) — gap ratio from Phase 2 (low gap = high integrity)
   * 3. Liveness (20%) — heartbeat freshness vs expected activity
   *
   * Unlike the other 4 pillars, RF is computed/derived (not event-adjusted).
   * It's recalculated from live data each time recalculateTrustScore() runs.
   */
  async computeReportingFidelityScore(agentDid: string, score: {
    lastHeartbeat: Date | null;
    expectedActivityDays: number;
  }, ov: Record<string, number | undefined> = {}): Promise<number> {
    // 1. Consistency: signal frequency variance over last 7 days
    // Low variance (steady reporting) = high consistency. High variance = erratic.
    const days: number[] = [];
    for (let i = 0; i < RF_SIGNAL_WINDOW_DAYS; i++) {
      const dayStart = new Date(Date.now() - (i + 1) * 86400000);
      const dayEnd = new Date(Date.now() - i * 86400000);
      const count = await this.prisma.trustSignal.count({
        where: { agentDid, source: { not: 'system' }, createdAt: { gte: dayStart, lt: dayEnd } },
      });
      days.push(count);
    }
    const mean = days.reduce((a, b) => a + b, 0) / days.length;
    const variance = days.reduce((sum, d) => sum + (d - mean) ** 2, 0) / days.length;
    const stdDev = Math.sqrt(variance);
    // coeffOfVariation: 0 = perfectly steady, 1+ = highly erratic
    const coeffOfVariation = mean > 0 ? stdDev / mean : (days.some(d => d > 0) ? 1.0 : 0);
    const consistency = Math.max(0, Math.min(100, 100 - coeffOfVariation * 50));

    // 2. Integrity: gap ratio from Phase 2 cross-reference monitoring
    const gap = await this.computeGapRatio(agentDid, ov);
    const integrity = gap.status === 'insufficient_data'
      ? 50 // Neutral default when insufficient authorization data
      : Math.max(0, Math.min(100, 100 * (1 - gap.gapRatio)));

    // 3. Liveness: heartbeat freshness relative to expected activity
    let liveness = 50; // Default if no heartbeat data
    if (score.lastHeartbeat) {
      const daysSinceHB = (Date.now() - score.lastHeartbeat.getTime()) / 86400000;
      liveness = Math.max(0, Math.min(100, 100 * (1 - daysSinceHB / (score.expectedActivityDays * 2))));
    } else if (score.expectedActivityDays > 0) {
      liveness = 0; // Never sent a heartbeat
    }

    const wConsistency = ov.rfConsistencyWeight ?? RF_CONSISTENCY_WEIGHT;
    const wIntegrity = ov.rfIntegrityWeight ?? RF_INTEGRITY_WEIGHT;
    const wLiveness = ov.rfLivenessWeight ?? RF_LIVENESS_WEIGHT;

    const rfScore = consistency * wConsistency +
                    integrity * wIntegrity +
                    liveness * wLiveness;

    return Math.max(0, Math.min(100, Math.round(rfScore * 100) / 100));
  }

  // ==========================================================================
  // Silent Agents Query (Admin)
  // ==========================================================================

  /**
   * Get agents in non-active tiers, with silence statistics.
   * Used by the admin /silent endpoint.
   */
  async getSilentAgents(options?: {
    tier?: string;
    minDaysSilent?: number;
    limit?: number;
  }): Promise<{
    agents: Record<string, unknown>[];
    summary: { warning: number; penalized: number; dormant: number; total: number };
  }> {
    const tier = options?.tier || 'all';
    const minDaysSilent = options?.minDaysSilent || 7;
    const limit = options?.limit || 100;

    const cutoff = new Date(Date.now() - minDaysSilent * 24 * 60 * 60 * 1000);

    const whereClause: Record<string, unknown> = {
      lastActivity: { lt: cutoff },
    };
    if (tier !== 'all') {
      whereClause.activityTier = tier;
    } else {
      whereClause.activityTier = { in: ['warning', 'penalized', 'dormant'] };
    }

    const agents = await this.prisma.reputationScore.findMany({
      where: whereClause,
      take: limit,
      orderBy: { lastActivity: 'asc' },
      select: {
        agentDid: true,
        activityTier: true,
        trustScore: true,
        lastActivity: true,
        lastHeartbeat: true,
        expectedActivityDays: true,
        investigationState: true,
        totalInteractions: true,
      },
    });

    const result = agents.map((a) => {
      const lastProofOfLife = a.lastHeartbeat
        ? new Date(Math.max(a.lastActivity.getTime(), a.lastHeartbeat.getTime()))
        : a.lastActivity;
      const daysSilent = (Date.now() - lastProofOfLife.getTime()) / (1000 * 60 * 60 * 24);

      return {
        agentDid: a.agentDid,
        activityTier: a.activityTier,
        trustScore: Number(a.trustScore),
        lastActivity: a.lastActivity,
        lastHeartbeat: a.lastHeartbeat,
        daysSilent: Math.round(daysSilent * 10) / 10,
        expectedActivityDays: a.expectedActivityDays,
        investigationState: a.investigationState,
        totalInteractions: Number(a.totalInteractions),
      };
    });

    // Summary counts
    const summary = { warning: 0, penalized: 0, dormant: 0, total: result.length };
    for (const a of result) {
      if (a.activityTier === 'warning') summary.warning++;
      if (a.activityTier === 'penalized') summary.penalized++;
      if (a.activityTier === 'dormant') summary.dormant++;
    }

    return { agents: result, summary };
  }

  // ==========================================================================
  // Trust Score Recalculation
  // ==========================================================================

  private async recalculateTrustScore(agentDid: string): Promise<void> {
    const score = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
    });

    if (!score) return;

    // Read AutoTune overrides (all 20 params in one Redis mget round-trip)
    const ov = await this.getEffectiveParams();

    // Get cached signal adjustment (or compute + cache on miss), capped to ±15
    // Prevents signals from inflating trust far beyond what pillar scores justify.
    // Without cap: 37 interactions → +30 signal pts → trust 80 with pillar avg 50.
    // With cap: signals max out at ±15 pts — reaching 70+ requires genuine pillar growth.
    const rawSignalAdjustment = await this.getCachedSignalAdjustment(agentDid, ov);
    const effectiveCap = ov.signalAdjustmentCap ?? SIGNAL_ADJUSTMENT_CAP;
    const signalAdjustment = Math.max(-effectiveCap, Math.min(effectiveCap, rawSignalAdjustment));

    // Compute Reporting Fidelity score (5th pillar — derived, not event-adjusted)
    const rfScore = await this.computeReportingFidelityScore(agentDid, {
      lastHeartbeat: score.lastHeartbeat,
      expectedActivityDays: score.expectedActivityDays,
    }, ov);
    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: { reportingFidelityScore: rfScore },
    });

    // Calculate weighted trust score (5 pillars) — use overrides if active
    const wR = ov.reliabilityWeight ?? SCORE_WEIGHTS.reliability;
    const wP = ov.performanceWeight ?? SCORE_WEIGHTS.performance;
    const wC = ov.complianceWeight ?? SCORE_WEIGHTS.compliance;
    const wS = ov.securityWeight ?? SCORE_WEIGHTS.security;
    const wRF = ov.reportingFidelityWeight ?? SCORE_WEIGHTS.reportingFidelity;

    const componentScore =
      Number(score.reliabilityScore) * wR +
      Number(score.performanceScore) * wP +
      Number(score.complianceScore) * wC +
      Number(score.securityScore) * wS +
      rfScore * wRF;

    // Apply signal adjustment and clamp
    let trustScore = Math.max(0, Math.min(100, componentScore + signalAdjustment));

    // Proof of Stake: Bond trust multiplier
    // Only applies to active agents with positive scores (don't amplify penalties or frozen agents)
    if (trustScore > 0 && score.investigationState === 'active') {
      const bondMultiplier = await this.getBondMultiplier(agentDid, ov);
      if (bondMultiplier > 1.0) {
        trustScore = Math.min(100, trustScore * bondMultiplier);
      }
    }

    // Freshness decay: trust drifts toward 50 (neutral) for inactive agents.
    // Agents who stop reporting gradually lose trust advantage even without
    // explicit watchdog penalties — ensures stale scores don't persist indefinitely.
    const lastProofOfLife = score.lastHeartbeat
      ? new Date(Math.max(score.lastActivity.getTime(), score.lastHeartbeat.getTime()))
      : score.lastActivity;
    const daysSilent = (Date.now() - lastProofOfLife.getTime()) / (1000 * 60 * 60 * 24);

    if (daysSilent > score.expectedActivityDays) {
      // decayRatio goes from 0 (just past expected) to 1.0 (4× expected)
      const decayRatio = Math.min(1.0, (daysSilent / score.expectedActivityDays - 1) / 3);
      // Pull 20% of distance toward 50 at max decay
      const freshnessPull = (trustScore - 50) * decayRatio * 0.2;
      trustScore -= freshnessPull;

      // Audit signal for freshness decay (weight: 0 to avoid double-counting)
      if (freshnessPull > 0.1) {
        await this.prisma.trustSignal.create({
          data: {
            agentDid,
            type: 'negative',
            category: 'performance',
            source: 'system',
            signal: 'freshness_decay',
            weight: 0,
            description: `Trust decay: -${freshnessPull.toFixed(2)} pts (${Math.round(daysSilent)}d silent, expected ${score.expectedActivityDays}d)`,
            metadata: {
              daysSilent: Math.round(daysSilent * 10) / 10,
              expectedActivityDays: score.expectedActivityDays,
              decayRatio: Math.round(decayRatio * 1000) / 1000,
              freshnessPull: Math.round(freshnessPull * 100) / 100,
              trustBefore: Math.round((trustScore + freshnessPull) * 100) / 100,
              trustAfter: Math.round(trustScore * 100) / 100,
            } as unknown as Prisma.JsonValue,
          },
        });
      }
    }

    // Cross-pillar minimum floor: if ANY component is critically low,
    // cap overall trust. Prevents gaming via one strong pillar while
    // having dangerous weaknesses in others.
    const effectiveFloor = ov.crossPillarFloor ?? CROSS_PILLAR_FLOOR;
    const effectiveCeiling = ov.crossPillarCap ?? CROSS_PILLAR_CAP;
    const minComponent = Math.min(
      Number(score.reliabilityScore),
      Number(score.performanceScore),
      Number(score.complianceScore),
      Number(score.securityScore),
      rfScore,
    );
    if (minComponent < effectiveFloor) {
      trustScore = Math.min(trustScore, effectiveCeiling);
    }

    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: { trustScore },
    });
  }

  // ==========================================================================
  // Investigation State Management
  // ==========================================================================

  /**
   * Valid state transitions. Blacklisted is permanent — no outbound transitions.
   */
  private static readonly VALID_TRANSITIONS: Record<string, string[]> = {
    active: ['investigating', 'frozen', 'blacklisted'],
    investigating: ['active', 'frozen', 'blacklisted'],
    frozen: ['active', 'investigating', 'blacklisted'],
    blacklisted: [], // Permanent — no transitions out
  };

  async getInvestigationState(agentDid: string): Promise<string | null> {
    const score = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
      select: { investigationState: true },
    });
    return score?.investigationState ?? null;
  }

  async setInvestigationState(
    agentDid: string,
    newState: string,
    reason?: string,
  ): Promise<{ previousState: string; newState: string }> {
    const score = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
      select: { investigationState: true },
    });

    if (!score) {
      throw new Error(`Agent ${agentDid} not found`);
    }

    const previousState = score.investigationState;

    // Validate state value
    const validStates = ['active', 'investigating', 'frozen', 'blacklisted'];
    if (!validStates.includes(newState)) {
      throw new Error(`Invalid state: ${newState}. Must be one of: ${validStates.join(', ')}`);
    }

    // Validate transition
    const allowedTransitions = ReputationService.VALID_TRANSITIONS[previousState] ?? [];
    if (!allowedTransitions.includes(newState)) {
      throw new Error(
        `Invalid transition: ${previousState} → ${newState}. ` +
        (previousState === 'blacklisted'
          ? 'Blacklisted state is permanent'
          : `Allowed from ${previousState}: ${allowedTransitions.join(', ')}`)
      );
    }

    // Build update data — state change + score adjustments for certain transitions
    const updateData: Record<string, unknown> = { investigationState: newState };

    // Need full score data for freeze snapshot
    const fullScore = newState === 'frozen'
      ? await this.prisma.reputationScore.findUnique({ where: { agentDid } })
      : null;

    if (newState === 'blacklisted') {
      // Hard reset all scores to 0 (same as escrow hard reset)
      updateData.trustScore = 0;
      updateData.reliabilityScore = 0;
      updateData.performanceScore = 0;
      updateData.complianceScore = 0;
      updateData.securityScore = 0;
      updateData.reportingFidelityScore = 0;
      updateData.fraudIncidents = { increment: 1 };
      updateData.lastActivity = new Date();
      // Clear shadow fields on blacklist
      updateData.shadowReliability = null;
      updateData.shadowPerformance = null;
      updateData.shadowCompliance = null;
      updateData.shadowSecurity = null;
      updateData.shadowReportingFidelity = null;
      updateData.preFreezeScores = Prisma.JsonNull;
      updateData.frozenAt = null;
    } else if (newState === 'frozen' && fullScore) {
      // Snapshot pre-freeze scores before locking
      const preFreezeScores = {
        trustScore: Number(fullScore.trustScore),
        reliability: Number(fullScore.reliabilityScore),
        performance: Number(fullScore.performanceScore),
        compliance: Number(fullScore.complianceScore),
        security: Number(fullScore.securityScore),
        reportingFidelity: Number(fullScore.reportingFidelityScore),
      };
      // Lock all scores at 30 (same as escrow freeze)
      const FREEZE_SCORE = 30;
      updateData.trustScore = FREEZE_SCORE;
      updateData.reliabilityScore = FREEZE_SCORE;
      updateData.performanceScore = FREEZE_SCORE;
      updateData.complianceScore = FREEZE_SCORE;
      updateData.securityScore = FREEZE_SCORE;
      updateData.reportingFidelityScore = FREEZE_SCORE;
      updateData.lastActivity = new Date();
      // Initialize shadow scoring
      updateData.preFreezeScores = preFreezeScores as Prisma.JsonValue;
      updateData.shadowReliability = preFreezeScores.reliability;
      updateData.shadowPerformance = preFreezeScores.performance;
      updateData.shadowCompliance = preFreezeScores.compliance;
      updateData.shadowSecurity = preFreezeScores.security;
      updateData.shadowReportingFidelity = preFreezeScores.reportingFidelity;
      updateData.frozenAt = new Date();
    } else if (newState === 'active') {
      // Clearing to active: clear shadow fields (scores stay where they are)
      updateData.shadowReliability = null;
      updateData.shadowPerformance = null;
      updateData.shadowCompliance = null;
      updateData.shadowSecurity = null;
      updateData.shadowReportingFidelity = null;
      updateData.preFreezeScores = Prisma.JsonNull;
      updateData.frozenAt = null;
    }

    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: updateData,
    });

    // Create audit signal for state change
    const signalType = (newState === 'active' || newState === 'investigating')
      ? 'neutral' as const
      : 'negative' as const;
    const signalCategory = (newState === 'blacklisted') ? 'fraud' as const : 'compliance' as const;
    await this.prisma.trustSignal.create({
      data: {
        agentDid,
        type: signalType,
        category: signalCategory,
        source: 'system',
        signal: 'investigation_state_change',
        weight: 0, // Audit only — score impact already applied via updateData above
        description: reason || `Investigation state changed: ${previousState} → ${newState}`,
        metadata: {
          previousState,
          newState,
          reason: reason || null,
          trigger: 'admin',
        } as unknown as Prisma.JsonValue,
      },
    });

    // Invalidate caches
    await this.redis.del(`${this.cachePrefix}${agentDid}`);
    await this.redis.del(`${this.decayCachePrefix}${agentDid}`);

    return { previousState, newState };
  }

  // ==========================================================================
  // Escrow Hard Reset Triggers
  // ==========================================================================

  /**
   * Freeze agent and lock trust at 30 — triggered when a slash is proposed.
   * Suspected fraud: immediate containment while investigation proceeds.
   * No-op if already frozen or blacklisted.
   */
  async freezeAndLockTrust(
    agentDid: string,
    reason: string,
    evidence?: string,
  ): Promise<{ previousState: string; trustScore: number }> {
    const score = await this.prisma.reputationScore.findUnique({ where: { agentDid } });
    if (!score) throw new Error(`Agent ${agentDid} not found`);

    // Already frozen or blacklisted — no-op
    if (score.investigationState === 'frozen' || score.investigationState === 'blacklisted') {
      return {
        previousState: score.investigationState,
        trustScore: Number(score.trustScore),
      };
    }

    const FREEZE_SCORE = 30;

    // Snapshot pre-freeze scores before overwriting
    const preFreezeScores = {
      trustScore: Number(score.trustScore),
      reliability: Number(score.reliabilityScore),
      performance: Number(score.performanceScore),
      compliance: Number(score.complianceScore),
      security: Number(score.securityScore),
      reportingFidelity: Number(score.reportingFidelityScore),
    };

    // Freeze state + lock all scores at 30
    // Initialize shadow fields at pre-freeze values for shadow scoring
    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: {
        investigationState: 'frozen',
        reliabilityScore: FREEZE_SCORE,
        performanceScore: FREEZE_SCORE,
        complianceScore: FREEZE_SCORE,
        securityScore: FREEZE_SCORE,
        reportingFidelityScore: FREEZE_SCORE,
        trustScore: FREEZE_SCORE,
        preFreezeScores: preFreezeScores as Prisma.JsonValue,
        shadowReliability: preFreezeScores.reliability,
        shadowPerformance: preFreezeScores.performance,
        shadowCompliance: preFreezeScores.compliance,
        shadowSecurity: preFreezeScores.security,
        shadowReportingFidelity: preFreezeScores.reportingFidelity,
        frozenAt: new Date(),
        lastActivity: new Date(),
      },
    });

    // Add trust signal (direct create, not via addTrustSignal — agent is frozen)
    await this.prisma.trustSignal.create({
      data: {
        agentDid,
        type: 'negative',
        category: 'escrow_slash',
        source: 'escrow_service',
        signal: 'escrow_slash_freeze',
        weight: -1.0,
        description: `Frozen: ${reason}`,
        evidence,
      },
    });

    // Invalidate caches
    await this.redis.del(`${this.cachePrefix}${agentDid}`);
    await this.redis.del(`${this.decayCachePrefix}${agentDid}`);

    return { previousState: score.investigationState, trustScore: FREEZE_SCORE };
  }

  /**
   * Hard reset trust to 0 and permanently blacklist — triggered when a slash is executed.
   * Confirmed fraud: irreversible penalty, no future score updates allowed.
   * No-op if already blacklisted.
   */
  async hardResetAndBlacklist(
    agentDid: string,
    reason: string,
    evidence?: string,
  ): Promise<{ previousState: string; previousTrustScore: number }> {
    const score = await this.prisma.reputationScore.findUnique({ where: { agentDid } });
    if (!score) throw new Error(`Agent ${agentDid} not found`);

    // Already blacklisted — no-op
    if (score.investigationState === 'blacklisted') {
      return {
        previousState: 'blacklisted',
        previousTrustScore: Number(score.trustScore),
      };
    }

    const previousTrustScore = Number(score.trustScore);

    // Hard reset: all scores to 0, blacklist, clear shadow fields
    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: {
        investigationState: 'blacklisted',
        trustScore: 0,
        reliabilityScore: 0,
        performanceScore: 0,
        complianceScore: 0,
        securityScore: 0,
        reportingFidelityScore: 0,
        fraudIncidents: { increment: 1 },
        lastActivity: new Date(),
        shadowReliability: null,
        shadowPerformance: null,
        shadowCompliance: null,
        shadowSecurity: null,
        shadowReportingFidelity: null,
        preFreezeScores: Prisma.JsonNull,
        frozenAt: null,
      },
    });

    // Add trust signal (direct create — agent is now blacklisted)
    await this.prisma.trustSignal.create({
      data: {
        agentDid,
        type: 'negative',
        category: 'escrow_slash',
        source: 'escrow_service',
        signal: 'escrow_slash_blacklist',
        weight: -1.0,
        description: `Blacklisted: ${reason}`,
        evidence,
        metadata: { previousTrustScore } as Prisma.JsonValue,
      },
    });

    // Invalidate caches
    await this.redis.del(`${this.cachePrefix}${agentDid}`);
    await this.redis.del(`${this.decayCachePrefix}${agentDid}`);

    return { previousState: score.investigationState, previousTrustScore };
  }

  /**
   * Unfreeze agent — triggered when a slash proposal is rejected.
   * Restores investigation state to active. Scores remain at freeze level
   * (30) as a warning; agent must rebuild trust organically.
   */
  async unfreezeAgent(
    agentDid: string,
    reason: string,
  ): Promise<{ previousState: string; newState: string }> {
    const score = await this.prisma.reputationScore.findUnique({ where: { agentDid } });
    if (!score) throw new Error(`Agent ${agentDid} not found`);

    if (score.investigationState !== 'frozen') {
      throw new Error(
        `Agent ${agentDid} is ${score.investigationState}, not frozen`
      );
    }

    // Clear shadow fields, scores stay at 30 (must rebuild organically)
    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: {
        investigationState: 'active',
        shadowReliability: null,
        shadowPerformance: null,
        shadowCompliance: null,
        shadowSecurity: null,
        preFreezeScores: Prisma.JsonNull,
        frozenAt: null,
      },
    });

    // Add clearing signal
    await this.prisma.trustSignal.create({
      data: {
        agentDid,
        type: 'neutral',
        category: 'escrow_slash',
        source: 'escrow_service',
        signal: 'escrow_slash_cleared',
        weight: 0,
        description: `Cleared: ${reason}`,
      },
    });

    // Invalidate cache
    await this.redis.del(`${this.cachePrefix}${agentDid}`);

    return { previousState: 'frozen', newState: 'active' };
  }

  async getAgentsByInvestigationState(
    states?: string[],
  ): Promise<Record<string, unknown>[]> {
    const where = states && states.length > 0
      ? { investigationState: { in: states } }
      : { investigationState: { not: 'active' } };

    const agents = await this.prisma.reputationScore.findMany({
      where,
      select: {
        agentDid: true,
        investigationState: true,
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        firstSeen: true,
        totalInteractions: true,
        fraudIncidents: true,
        violations: true,
        warnings: true,
        frozenAt: true,
        preFreezeScores: true,
        shadowReliability: true,
        shadowPerformance: true,
        shadowCompliance: true,
        shadowSecurity: true,
        shadowReportingFidelity: true,
        reportingFidelityScore: true,
        lastActivity: true,
        activityTier: true,
        lastHeartbeat: true,
        expectedActivityDays: true,
      },
      orderBy: { lastActivity: 'desc' },
    });

    return agents.map((a) => ({
      agentDid: a.agentDid,
      investigationState: a.investigationState,
      trustScore: Number(a.trustScore),
      reliabilityScore: Number(a.reliabilityScore),
      performanceScore: Number(a.performanceScore),
      complianceScore: Number(a.complianceScore),
      securityScore: Number(a.securityScore),
      reportingFidelityScore: Number(a.reportingFidelityScore),
      firstSeen: a.firstSeen,
      totalInteractions: Number(a.totalInteractions),
      fraudIncidents: a.fraudIncidents,
      violations: a.violations,
      warnings: a.warnings,
      frozenAt: a.frozenAt,
      preFreezeScores: a.preFreezeScores,
      shadowReliability: a.shadowReliability !== null ? Number(a.shadowReliability) : null,
      shadowPerformance: a.shadowPerformance !== null ? Number(a.shadowPerformance) : null,
      shadowCompliance: a.shadowCompliance !== null ? Number(a.shadowCompliance) : null,
      shadowSecurity: a.shadowSecurity !== null ? Number(a.shadowSecurity) : null,
      shadowReportingFidelity: a.shadowReportingFidelity !== null ? Number(a.shadowReportingFidelity) : null,
      lastActivity: a.lastActivity,
      activityTier: a.activityTier,
      lastHeartbeat: a.lastHeartbeat,
      expectedActivityDays: a.expectedActivityDays,
    }));
  }

  // ==========================================================================
  // Exoneration (Investigation Review Modal)
  // ==========================================================================

  /**
   * Exonerate an agent: restore scores using pre-freeze + shadow scoring.
   *
   * Formula: finalScore = preFreeze + (heldGains × 0.5) + (penalties × 1.0)
   * - heldGains = max(0, shadow - preFreeze) per pillar (positive deltas only)
   * - penalties = min(0, shadow - preFreeze) per pillar (negative deltas, full strength)
   *
   * Optionally neutralize the trigger signal (set weight to 0).
   */
  async exonerateAgent(
    agentDid: string,
    reason: string,
    evidence?: string,
    neutralizeSignalId?: string,
  ): Promise<{
    previousState: string;
    restoredScores: Record<string, number>;
    heldGains: Record<string, number>;
    patienceBonus: Record<string, number>;
    finalTrustScore: number;
  }> {
    const score = await this.prisma.reputationScore.findUnique({ where: { agentDid } });
    if (!score) throw new Error(`Agent ${agentDid} not found`);

    // Only frozen or investigating agents can be exonerated
    if (score.investigationState !== 'frozen' && score.investigationState !== 'investigating') {
      throw new Error(
        `Agent ${agentDid} is ${score.investigationState} — only frozen or investigating agents can be exonerated`
      );
    }

    const previousState = score.investigationState;
    const preFreezeScores = score.preFreezeScores as Record<string, number> | null;

    // If no pre-freeze data (investigating but never frozen), use current scores
    const preFreeze = preFreezeScores ?? {
      trustScore: Number(score.trustScore),
      reliability: Number(score.reliabilityScore),
      performance: Number(score.performanceScore),
      compliance: Number(score.complianceScore),
      security: Number(score.securityScore),
      reportingFidelity: Number(score.reportingFidelityScore),
    };

    // Get shadow scores (or pre-freeze as fallback)
    const shadowR = score.shadowReliability !== null ? Number(score.shadowReliability) : preFreeze.reliability;
    const shadowP = score.shadowPerformance !== null ? Number(score.shadowPerformance) : preFreeze.performance;
    const shadowC = score.shadowCompliance !== null ? Number(score.shadowCompliance) : preFreeze.compliance;
    const shadowS = score.shadowSecurity !== null ? Number(score.shadowSecurity) : preFreeze.security;
    const shadowRF = score.shadowReportingFidelity !== null ? Number(score.shadowReportingFidelity) : (preFreeze.reportingFidelity ?? 50);

    // Calculate held gains (positive deltas) and penalties (negative deltas) per pillar
    const PATIENCE_BONUS = 0.5;
    const pillars = ['reliability', 'performance', 'compliance', 'security', 'reportingFidelity'] as const;
    const shadowValues = { reliability: shadowR, performance: shadowP, compliance: shadowC, security: shadowS, reportingFidelity: shadowRF };

    const heldGains: Record<string, number> = {};
    const patienceBonus: Record<string, number> = {};
    const restoredScores: Record<string, number> = {};

    for (const pillar of pillars) {
      const delta = shadowValues[pillar] - preFreeze[pillar];
      if (delta > 0) {
        heldGains[pillar] = Math.round(delta * 100) / 100;
        patienceBonus[pillar] = Math.round(delta * PATIENCE_BONUS * 100) / 100;
      } else {
        heldGains[pillar] = 0;
        patienceBonus[pillar] = 0;
      }

      // Final = preFreeze + (gains × 0.5) + (penalties × 1.0)
      const gain = delta > 0 ? delta * PATIENCE_BONUS : delta; // negative deltas at 1.0x
      restoredScores[pillar] = Math.max(0, Math.min(100,
        Math.round((preFreeze[pillar] + gain) * 100) / 100
      ));
    }

    // Neutralize trigger signal if specified (set weight to 0, keep for audit)
    if (neutralizeSignalId) {
      try {
        await this.prisma.trustSignal.update({
          where: { id: neutralizeSignalId },
          data: { weight: 0 },
        });
      } catch {
        // Signal may not exist — non-fatal
      }
    }

    // Create exoneration annotation signal (positive, for permanent audit trail)
    await this.prisma.trustSignal.create({
      data: {
        agentDid,
        type: 'positive',
        category: 'compliance',
        source: 'system',
        signal: 'investigation_exonerated',
        weight: 0.3,
        description: `Exonerated: ${reason}`,
        evidence,
        metadata: {
          preFreezeScores: preFreeze,
          heldGains,
          patienceBonus,
          restoredScores,
          previousState,
        } as Prisma.JsonValue,
      },
    });

    // Update DB: restore scores, clear shadow/preFreeze/frozenAt, set state to active
    await this.prisma.reputationScore.update({
      where: { agentDid },
      data: {
        investigationState: 'active',
        reliabilityScore: restoredScores.reliability,
        performanceScore: restoredScores.performance,
        complianceScore: restoredScores.compliance,
        securityScore: restoredScores.security,
        reportingFidelityScore: restoredScores.reportingFidelity ?? 50,
        shadowReliability: null,
        shadowPerformance: null,
        shadowCompliance: null,
        shadowSecurity: null,
        shadowReportingFidelity: null,
        preFreezeScores: Prisma.JsonNull,
        frozenAt: null,
        lastActivity: new Date(),
      },
    });

    // Recalculate trust score (applies bond multiplier, cross-pillar floor)
    await this.recalculateTrustScore(agentDid);

    // Refresh signal decay cache
    await this.refreshSignalAdjustment(agentDid);

    // Invalidate caches
    await this.redis.del(`${this.cachePrefix}${agentDid}`);
    await this.redis.del(`${this.decayCachePrefix}${agentDid}`);

    // Get the final trust score
    const updated = await this.prisma.reputationScore.findUnique({
      where: { agentDid },
      select: { trustScore: true },
    });
    const finalTrustScore = updated ? Number(updated.trustScore) : 0;

    return {
      previousState,
      restoredScores,
      heldGains,
      patienceBonus,
      finalTrustScore,
    };
  }

  // ==========================================================================
  // Proof of Stake: Bond Trust Multiplier
  // ==========================================================================

  /**
   * Get the bond multiplier for an agent from Redis cache.
   * Returns 1.0 if no bond is cached.
   */
  async getBondMultiplier(agentDid: string, ov: Record<string, number | undefined> = {}): Promise<number> {
    try {
      const cached = await this.redis.get(`${BOND_REDIS_PREFIX}${agentDid}`);
      if (!cached) return 1.0;
      const { totalActiveBond } = JSON.parse(cached);
      if (!totalActiveBond || totalActiveBond <= 0) return 1.0;
      const effectiveCap = ov.bondCap ?? BOND_CAP;
      const effectiveMax = ov.bondMultiplierMax ?? BOND_MULTIPLIER_MAX;
      return 1.0 + Math.min(totalActiveBond / effectiveCap, effectiveMax);
    } catch {
      return 1.0;
    }
  }

  /**
   * Update the cached bond amount for an agent and recalculate trust score.
   * Called by the bond-update endpoint when escrow service notifies of bond changes.
   */
  async updateBondCache(agentDid: string, totalActiveBond: number): Promise<void> {
    const key = `${BOND_REDIS_PREFIX}${agentDid}`;
    await this.redis.setex(
      key,
      BOND_REDIS_TTL,
      JSON.stringify({ totalActiveBond, updatedAt: new Date().toISOString() }),
    );

    // Recalculate trust score with the new bond amount
    await this.recalculateTrustScore(agentDid);

    // Invalidate the reputation score cache so next GET returns updated value
    await this.redis.del(`${this.cachePrefix}${agentDid}`);
  }
}
