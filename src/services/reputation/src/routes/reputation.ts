// ============================================================================
// DAT Reputation Service - Reputation Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, redis, logger } from '../index.js';
import { ReputationService } from '../services/reputationService.js';
import { requireAdmin } from '../middleware/admin.js';

export const reputationRouter = Router();

// ============================================================================
// Anomaly Detection Event Forwarding
// ============================================================================

const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL;
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

/**
 * Map reputation event type to anomaly-detection status enum.
 */
function mapEventToStatus(event: string): 'success' | 'failure' | 'blocked' | null {
  switch (event) {
    case 'action_success':
    case 'verification':
      return 'success';
    case 'action_failure':
    case 'violation':
    case 'fraud':
      return 'failure';
    case 'action_blocked':
      return 'blocked';
    default:
      return null;
  }
}

/**
 * Forward a reputation event to anomaly-detection webhook.
 * Fire-and-forget with 2s timeout — never blocks the response.
 */
async function forwardToAnomalyDetection(
  agentDid: string,
  event: string,
  responseTime?: number,
  details?: Record<string, unknown>,
): Promise<void> {
  if (!ANOMALY_DETECTION_URL) return;
  if (!agentDid.startsWith('did:dat:')) return;

  const status = mapEventToStatus(event);
  if (!status) return;

  const transformed = {
    eventId: `rep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    agentDid,
    timestamp: new Date().toISOString(),
    actionType: details?.type || event,
    actionName: details?.source || 'reputation_update',
    target: 'reputation',
    responseTime,
    status,
  };

  try {
    await fetch(`${ANOMALY_DETECTION_URL}/api/v1/webhook/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [transformed] }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Best effort — don't block score updates
  }
}

/**
 * Forward a trust signal event to SIEM via org-webhook service.
 * Fire-and-forget — never blocks the response.
 */
async function forwardToSiem(
  agentDid: string,
  event: string,
  details?: Record<string, unknown>,
): Promise<void> {
  if (!ORG_WEBHOOK_URL || !REPUTATION_ADMIN_SECRET) return;
  try {
    await fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
      },
      body: JSON.stringify({
        agentDid,
        eventCategory: 'trust_signal',
        eventType: event,
        data: {
          source: details?.source || 'reputation',
          description: details?.description || event,
          ...details,
        },
      }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Best effort — don't block score updates
  }
}

// Lazy initialization to ensure redis is connected
let _reputationService: ReputationService | null = null;
function getReputationService(): ReputationService {
  if (!_reputationService) {
    _reputationService = new ReputationService(prisma, redis);
  }
  return _reputationService;
}

// ============================================================================
// Validation Schemas
// ============================================================================

const UpdateScoreSchema = z.object({
  event: z.enum([
    'action_success',
    'action_failure',
    'action_blocked',
    'verification',
    'violation',
    'fraud',
  ]),
  responseTime: z.number().positive().max(60000).optional(), // Max 60 seconds
  details: z.record(z.unknown()).optional(),
});

// ============================================================================
// Admin Routes (must be declared BEFORE parameterized /:agentDid routes)
// ============================================================================

/**
 * GET /api/v1/reputation/admin/investigating
 * List all agents under investigation, frozen, or blacklisted (admin only)
 */
reputationRouter.get('/admin/investigating', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const states = req.query.states
      ? (req.query.states as string).split(',')
      : undefined;

    const agents = await getReputationService().getAgentsByInvestigationState(states);

    res.json({ agents, count: agents.length });
  } catch (error) {
    logger.error('Error listing investigated agents', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to list investigated agents',
    });
  }
});

// ============================================================================
// Admin: Silent Agents (Activity Watchdog)
// ============================================================================

/**
 * GET /api/v1/reputation/admin/silent
 * List agents in warning/penalized/dormant tiers (admin only)
 */
reputationRouter.get('/admin/silent', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const tier = (req.query.tier as string) || 'all';
    const minDaysSilent = parseInt(req.query.minDaysSilent as string) || 7;
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);

    if (tier !== 'all' && !['warning', 'penalized', 'dormant'].includes(tier)) {
      return res.status(400).json({
        error: 'Invalid Tier',
        message: 'Tier must be warning, penalized, dormant, or all',
      });
    }

    const result = await getReputationService().getSilentAgents({ tier, minDaysSilent, limit });

    // Include last watchdog run summary if available
    let lastRun = null;
    try {
      const cached = await redis.get('dat:watchdog:summary');
      if (cached) lastRun = JSON.parse(cached);
    } catch {
      // Non-fatal
    }

    res.json({
      ...result,
      lastWatchdogRun: lastRun,
    });
  } catch (error) {
    logger.error('Error listing silent agents', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to list silent agents',
    });
  }
});

// ============================================================================
// Admin: Gap Ratio (Cross-Reference Monitoring)
// ============================================================================

/**
 * GET /api/v1/reputation/admin/gap
 * Query gap ratio for a specific agent or all agents with gaps (admin only)
 */
reputationRouter.get('/admin/gap', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const agentDid = req.query.agentDid as string;

    if (agentDid) {
      // Single agent lookup
      const gap = await getReputationService().computeGapRatio(agentDid);
      res.json({ success: true, data: gap });
    } else {
      res.status(400).json({
        error: 'Missing Parameter',
        message: 'agentDid query parameter is required',
      });
    }
  } catch (error) {
    logger.error('Error computing gap ratio', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to compute gap ratio',
    });
  }
});

// ============================================================================
// Admin: AutoTune Config (current parameter values with overrides)
// ============================================================================

/**
 * GET /api/v1/reputation/admin/config
 * Returns all 20 tunable trust-score parameters with current effective values.
 * AutoTune reads this to capture baseline before an experiment.
 */
reputationRouter.get('/admin/config', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const config = await getReputationService().getConfigWithOverrides();
    res.json(config);
  } catch (error) {
    logger.error('Error fetching admin config', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to fetch config',
    });
  }
});

// ============================================================================
// Admin: AutoTune Metrics (proxy quality signals for trust scoring)
// ============================================================================

/**
 * GET /api/v1/reputation/admin/metrics
 * Computes proxy metrics that AutoTune uses to evaluate trust-score quality:
 *   - scoreDistributionEntropy: higher → more spread (target ~2.5)
 *   - goodBadSeparation: higher → clearer gap between good & bad agents (target ~30)
 *   - scoreStability: lower → less noise in short-term score changes (target ~1.0)
 *   - antiFarmingResistance: higher → fewer high-trust agents with low activity (target ~80%)
 *   - recoveryRate: higher → more frozen agents successfully exonerated (target ~70%)
 */
reputationRouter.get('/admin/metrics', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    // Fetch all active reputation scores
    const scores = await prisma.reputationScore.findMany({
      where: { investigationState: 'active' },
      select: {
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        reportingFidelityScore: true,
      },
    });

    // -- 1. Score Distribution Entropy --
    // Bin scores into 10 buckets (0-10, 10-20, ..., 90-100), compute Shannon entropy
    const buckets = new Array(10).fill(0);
    for (const s of scores) {
      const bin = Math.min(Math.floor(Number(s.trustScore) / 10), 9);
      buckets[bin]++;
    }
    const total = scores.length || 1;
    let entropy = 0;
    for (const count of buckets) {
      if (count > 0) {
        const p = count / total;
        entropy -= p * Math.log2(p);
      }
    }
    // Max entropy for 10 bins = log2(10) ≈ 3.32
    const scoreDistributionEntropy = Math.round(entropy * 100) / 100;

    // -- 2. Good/Bad Separation --
    // Difference between mean score of top quartile and bottom quartile
    const sorted = scores.map(s => Number(s.trustScore)).sort((a, b) => a - b);
    const q1End = Math.max(1, Math.floor(sorted.length * 0.25));
    const q4Start = Math.max(q1End + 1, Math.floor(sorted.length * 0.75));
    const bottomMean = sorted.slice(0, q1End).reduce((a, b) => a + b, 0) / q1End;
    const topSlice = sorted.slice(q4Start);
    const topMean = topSlice.length > 0
      ? topSlice.reduce((a, b) => a + b, 0) / topSlice.length
      : 0;
    const goodBadSeparation = Math.round((topMean - bottomMean) * 100) / 100;

    // -- 3. Score Stability --
    // Average absolute change in trust score over last 24h via ReputationHistory
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentHistory = await prisma.reputationHistory.findMany({
      where: { createdAt: { gte: oneDayAgo } },
      select: { agentDid: true, trustScore: true },
      orderBy: { createdAt: 'asc' },
    });

    // Group by agent, compute max - min for each
    const agentScores: Record<string, number[]> = {};
    for (const h of recentHistory) {
      if (!agentScores[h.agentDid]) agentScores[h.agentDid] = [];
      agentScores[h.agentDid].push(Number(h.trustScore));
    }
    let totalSwing = 0;
    let agentCount = 0;
    for (const did of Object.keys(agentScores)) {
      const vals = agentScores[did];
      if (vals.length >= 2) {
        totalSwing += Math.max(...vals) - Math.min(...vals);
        agentCount++;
      }
    }
    const scoreStability = agentCount > 0
      ? Math.round((totalSwing / agentCount) * 100) / 100
      : 0;

    // -- 4. Anti-Farming Resistance --
    // Percentage of agents with trust >= 70 that also have meaningful signal diversity
    // (i.e., at least 3 distinct signal types in last 30 days)
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const highTrustAgents = scores.filter(s => Number(s.trustScore) >= 70);

    let diverseCount = 0;
    for (const agent of highTrustAgents) {
      // We don't have agentDid in the select above, so re-query for high-trust agents
      break; // Will use a grouped query instead
    }

    // Grouped query: count distinct signal types per high-trust agent in last 30d
    if (highTrustAgents.length > 0) {
      const highTrustDids = await prisma.reputationScore.findMany({
        where: { investigationState: 'active', trustScore: { gte: 70 } },
        select: { agentDid: true },
      });
      const dids = highTrustDids.map(d => d.agentDid);

      if (dids.length > 0) {
        const signalDiversity = await (prisma.trustSignal.groupBy as any)({
          by: ['agentDid'],
          where: {
            agentDid: { in: dids },
            createdAt: { gte: thirtyDaysAgo },
          },
          _count: { signal: true },
        });

        // Count agents with at least 3 distinct signal records
        for (const sd of signalDiversity) {
          if ((sd as any)._count.signal >= 3) diverseCount++;
        }
      }
    }

    const antiFarmingResistance = highTrustAgents.length > 0
      ? Math.round((diverseCount / highTrustAgents.length) * 100)
      : 100;

    // -- 5. Recovery Rate --
    // Percentage of agents that transitioned from frozen → active (exonerated)
    // out of all agents that were ever frozen (last 90 days via signals)
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const stateChangeSignals = await prisma.trustSignal.findMany({
      where: {
        signal: 'investigation_state_change',
        createdAt: { gte: ninetyDaysAgo },
      },
      select: { agentDid: true, description: true },
    });

    const frozenAgents = new Set<string>();
    const exoneratedAgents = new Set<string>();
    for (const sig of stateChangeSignals) {
      const desc = sig.description || '';
      if (desc.includes('→ frozen') || desc.includes('-> frozen')) {
        frozenAgents.add(sig.agentDid);
      }
      if (desc.includes('→ active') || desc.includes('-> active') || desc.includes('exonerat')) {
        exoneratedAgents.add(sig.agentDid);
      }
    }
    const recoveredCount = [...frozenAgents].filter(d => exoneratedAgents.has(d)).length;
    const recoveryRate = frozenAgents.size > 0
      ? Math.round((recoveredCount / frozenAgents.size) * 100)
      : 100;

    res.json({
      scoreDistributionEntropy,
      goodBadSeparation,
      scoreStability,
      antiFarmingResistance,
      recoveryRate,
    });
  } catch (error) {
    logger.error('Error computing admin metrics', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to compute metrics',
    });
  }
});

// ============================================================================
// Heartbeat Endpoint (Activity Watchdog)
// ============================================================================

const HeartbeatSchema = z.object({
  metadata: z.record(z.unknown()).optional(),
});

/**
 * POST /api/v1/reputation/:agentDid/heartbeat
 * Prove agent liveness without generating trust signals.
 * Rate limited: 1/min per agent via Redis.
 */
reputationRouter.post('/:agentDid/heartbeat', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    // Rate limit: 1 heartbeat per minute per agent
    const rateLimitKey = `dat:watchdog:heartbeat:${agentDid}`;
    const allowed = await redis.set(rateLimitKey, '1', 'EX', 60, 'NX');
    if (!allowed) {
      return res.status(429).json({
        error: 'Too Many Requests',
        message: 'Heartbeat rate limited to 1 per minute',
      });
    }

    // Validate body (optional metadata)
    const parsed = HeartbeatSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    // Get agent reputation score
    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: {
        activityTier: true,
        lastActivity: true,
        lastHeartbeat: true,
        expectedActivityDays: true,
        investigationState: true,
      },
    });

    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No reputation score found for this agent',
      });
    }

    // Update lastHeartbeat
    const updateData: Record<string, unknown> = {
      lastHeartbeat: new Date(),
    };

    // Tier recovery on heartbeat
    if (score.activityTier === 'warning' || score.activityTier === 'penalized') {
      // Heartbeat clears warning/penalized → active
      updateData.activityTier = 'active';
      updateData.silencePenaltyApplied = null;
    } else if (score.activityTier === 'dormant') {
      // Dormant: clear tier, but investigation stays (admin resolves)
      updateData.activityTier = 'active';
      updateData.silencePenaltyApplied = null;
      // NOTE: investigationState is NOT cleared — admin must resolve investigation
    }

    await prisma.reputationScore.update({
      where: { agentDid },
      data: updateData,
    });

    // Invalidate cache
    await redis.del(`dat:reputation:${agentDid}`);

    // Calculate next expected activity time
    const now = new Date();
    const nextExpected = new Date(now.getTime() + score.expectedActivityDays * 24 * 60 * 60 * 1000);

    res.json({
      agentDid,
      activityTier: updateData.activityTier || score.activityTier,
      investigationState: score.investigationState,
      lastHeartbeat: now.toISOString(),
      lastActivity: score.lastActivity.toISOString(),
      nextExpectedActivity: nextExpected.toISOString(),
    });
  } catch (error) {
    logger.error('Error processing heartbeat', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to process heartbeat',
    });
  }
});

// ============================================================================
// Admin: Activity Config (Activity Watchdog)
// ============================================================================

const ActivityConfigSchema = z.object({
  expectedActivityDays: z.number().int().min(1).max(365),
});

/**
 * PUT /api/v1/reputation/:agentDid/activity-config
 * Configure expected activity frequency for an agent (admin only).
 * Batch agents can be set to 30 days, real-time agents keep default 7.
 */
reputationRouter.put('/:agentDid/activity-config', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const parsed = ActivityConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: { expectedActivityDays: true },
    });

    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No reputation score found for this agent',
      });
    }

    const previousDays = score.expectedActivityDays;

    await prisma.reputationScore.update({
      where: { agentDid },
      data: { expectedActivityDays: parsed.data.expectedActivityDays },
    });

    // Invalidate cache
    await redis.del(`dat:reputation:${agentDid}`);

    logger.info('Activity config updated', {
      agentDid,
      previousDays,
      newDays: parsed.data.expectedActivityDays,
    });

    res.json({
      agentDid,
      expectedActivityDays: parsed.data.expectedActivityDays,
      previousExpectedActivityDays: previousDays,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('Error updating activity config', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to update activity config',
    });
  }
});

// ============================================================================
// Escrow Hard Reset Triggers (Admin)
// ============================================================================

const EscrowActionSchema = z.object({
  action: z.enum(['freeze', 'blacklist', 'unfreeze']),
  slashEventId: z.string().optional(),
  reason: z.string().min(3).max(500),
  slashAmount: z.number().optional(),
});

/**
 * POST /api/v1/reputation/:agentDid/escrow-action
 * Escrow hard reset triggers (admin only, called by escrow service)
 *
 * Actions:
 * - freeze: Lock trust at 30, set state to frozen (slash proposed)
 * - blacklist: Reset trust to 0, permanent blacklist (slash executed)
 * - unfreeze: Restore to active state (slash rejected)
 */
reputationRouter.post('/:agentDid/escrow-action', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const parsed = EscrowActionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const { action, reason, slashEventId } = parsed.data;
    const service = getReputationService();
    let result: Record<string, unknown>;

    switch (action) {
      case 'freeze':
        result = await service.freezeAndLockTrust(agentDid, reason, slashEventId);
        break;
      case 'blacklist':
        result = await service.hardResetAndBlacklist(agentDid, reason, slashEventId);
        break;
      case 'unfreeze':
        result = await service.unfreezeAgent(agentDid, reason);
        break;
    }

    logger.info('Escrow action executed', {
      agentDid,
      action,
      reason,
      slashEventId,
      result,
    });

    res.json({
      agentDid,
      action,
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (errorMessage.includes('not found')) {
      return res.status(404).json({ error: 'Not Found', message: errorMessage });
    }
    if (errorMessage.includes('not frozen')) {
      return res.status(400).json({ error: 'Bad Request', message: errorMessage });
    }

    logger.error('Error executing escrow action', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to execute escrow action',
    });
  }
});

// ============================================================================
// Exoneration (Investigation Review Modal — Admin)
// ============================================================================

const ExonerateSchema = z.object({
  reason: z.string().min(10).max(2000),
  evidence: z.string().url().optional(),
  neutralizeSignalId: z.string().uuid().optional(),
});

/**
 * POST /api/v1/reputation/:agentDid/exonerate
 * Exonerate an agent: restore scores using pre-freeze + shadow scoring (admin only)
 *
 * Formula: finalScore = preFreeze + (heldGains × 0.5) + (penalties × 1.0)
 */
reputationRouter.post('/:agentDid/exonerate', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const parsed = ExonerateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const service = getReputationService();
    const result = await service.exonerateAgent(
      agentDid,
      parsed.data.reason,
      parsed.data.evidence,
      parsed.data.neutralizeSignalId,
    );

    logger.info('Agent exonerated', {
      agentDid,
      reason: parsed.data.reason,
      evidence: parsed.data.evidence,
      ...result,
    });

    res.json({
      agentDid,
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (errorMessage.includes('not found')) {
      return res.status(404).json({ error: 'Not Found', message: errorMessage });
    }
    if (errorMessage.includes('only frozen or investigating')) {
      return res.status(400).json({ error: 'Bad Request', message: errorMessage });
    }

    logger.error('Error exonerating agent', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to exonerate agent',
    });
  }
});

// ============================================================================
// Bond Trust Multiplier (Admin — called by escrow service)
// ============================================================================

const BondUpdateSchema = z.object({
  totalActiveBond: z.number().min(0),
  currency: z.string().default('DAT_CREDIT'),
});

/**
 * POST /api/v1/reputation/:agentDid/bond-update
 * Update cached bond amount for Proof of Stake trust multiplier.
 * Called by the escrow service when bonds are deposited, released, or slashed.
 */
reputationRouter.post('/:agentDid/bond-update', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const parsed = BondUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const service = getReputationService();
    await service.updateBondCache(agentDid, parsed.data.totalActiveBond);

    const updatedScore = await service.getReputationScore(agentDid);

    logger.info('Bond trust multiplier updated', {
      agentDid,
      totalActiveBond: parsed.data.totalActiveBond,
      newTrustScore: updatedScore?.trustScore,
      bondMultiplier: updatedScore?.bondMultiplier,
    });

    res.json({
      agentDid,
      totalActiveBond: parsed.data.totalActiveBond,
      bondMultiplier: updatedScore?.bondMultiplier || 1.0,
      trustScore: updatedScore?.trustScore,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (errorMessage.includes('not found')) {
      return res.status(404).json({ error: 'Not Found', message: errorMessage });
    }

    logger.error('Error updating bond cache', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to update bond cache',
    });
  }
});

// ============================================================================
// Cross-Platform Score (called by ERC-8004 Bridge Service)
// ============================================================================

const CrossPlatformScoreSchema = z.object({
  platform: z.string().min(1),
  platformDid: z.string().optional(),
  trustScore: z.number().min(0).max(100),
  interactions: z.number().int().min(0),
  successRate: z.number().min(0).max(100),
  verified: z.boolean().optional().default(false),
});

/**
 * POST /api/v1/reputation/:agentDid/cross-platform
 * Upsert a cross-platform score record for an agent.
 * Called by the ERC-8004 bridge service after successful on-chain sync.
 */
reputationRouter.post('/:agentDid/cross-platform', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const parsed = CrossPlatformScoreSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const { platform, platformDid, trustScore, interactions, successRate, verified } = parsed.data;

    // Verify agent exists in reputation system
    const score = await prisma.reputationScore.findUnique({ where: { agentDid } });
    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No reputation score found for this agent',
      });
    }

    // Upsert cross-platform score
    const record = await prisma.crossPlatformScore.upsert({
      where: {
        agentDid_platform: { agentDid, platform },
      },
      create: {
        agentDid,
        platform,
        platformDid: platformDid || null,
        trustScore,
        interactions: BigInt(interactions),
        successRate,
        verified,
        verifiedAt: verified ? new Date() : null,
        lastSynced: new Date(),
      },
      update: {
        platformDid: platformDid || undefined,
        trustScore,
        interactions: BigInt(interactions),
        successRate,
        verified,
        verifiedAt: verified ? new Date() : undefined,
        lastSynced: new Date(),
      },
    });

    logger.info('Cross-platform score upserted', {
      agentDid,
      platform,
      trustScore,
      interactions,
    });

    res.json({
      id: record.id,
      agentDid: record.agentDid,
      platform: record.platform,
      platformDid: record.platformDid,
      trustScore: Number(record.trustScore),
      interactions: Number(record.interactions),
      successRate: Number(record.successRate),
      verified: record.verified,
      lastSynced: record.lastSynced.toISOString(),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('Error upserting cross-platform score', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to upsert cross-platform score',
    });
  }
});

/**
 * GET /api/v1/reputation/:agentDid/cross-platform
 * List all cross-platform scores for an agent.
 */
reputationRouter.get('/:agentDid/cross-platform', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const records = await prisma.crossPlatformScore.findMany({
      where: { agentDid },
      orderBy: { lastSynced: 'desc' },
    });

    res.json({
      agentDid,
      platforms: records.map((r) => ({
        id: r.id,
        platform: r.platform,
        platformDid: r.platformDid,
        trustScore: Number(r.trustScore),
        interactions: Number(r.interactions),
        successRate: Number(r.successRate),
        verified: r.verified,
        verifiedAt: r.verifiedAt?.toISOString() || null,
        lastSynced: r.lastSynced.toISOString(),
      })),
      total: records.length,
    });
  } catch (error) {
    logger.error('Error fetching cross-platform scores', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to fetch cross-platform scores',
    });
  }
});

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/reputation/:agentDid/signed-score
 * Returns trust score + HMAC signature for ZK proof generation.
 * Internal endpoint — requires admin auth.
 */
reputationRouter.get('/:agentDid/signed-score', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const score = await getReputationService().getReputationScore(agentDid);
    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No reputation score found for this agent',
      });
    }

    // Generate HMAC signature for tamper-proof score attestation
    const { createHmac, randomBytes } = await import('crypto');
    const secret = process.env.REPUTATION_SCORE_SECRET || process.env.REPUTATION_ADMIN_SECRET || '';
    const nonce = randomBytes(16).toString('hex');
    const trustScore = typeof score.trustScore === 'number' ? score.trustScore : parseFloat(score.trustScore as any);
    const payload = `${trustScore}:${nonce}`;
    const signature = createHmac('sha256', secret).update(payload).digest('hex');

    res.json({
      success: true,
      data: {
        trustScore,
        nonce,
        signature,
        agentDid,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.error('Error getting signed trust score', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get signed trust score',
    });
  }
});

/**
 * GET /api/v1/reputation/:agentDid
 * Get reputation score for an agent
 */
reputationRouter.get('/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const score = await getReputationService().getReputationScore(agentDid);

    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No reputation score found for this agent',
      });
    }

    res.json(score);
  } catch (error) {
    logger.error('Error getting reputation score', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get reputation score',
    });
  }
});

/**
 * POST /api/v1/reputation/:agentDid/initialize
 * Initialize reputation for a new agent
 */
reputationRouter.post('/:agentDid/initialize', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    // Check if already exists
    const existing = await getReputationService().getReputationScore(agentDid);
    if (existing) {
      return res.status(409).json({
        error: 'Conflict',
        message: 'Reputation score already exists for this agent',
      });
    }

    const score = await getReputationService().initializeReputation(agentDid);

    res.status(201).json(score);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorStack = error instanceof Error ? error.stack : undefined;
    logger.error('Error initializing reputation', {
      error: errorMessage,
      stack: errorStack,
      agentDid: req.params.agentDid,
    });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to initialize reputation',
      details: process.env.NODE_ENV !== 'production' ? errorMessage : undefined,
    });
  }
});

/**
 * POST /api/v1/reputation/:agentDid/update
 * Update reputation based on an event
 */
reputationRouter.post('/:agentDid/update', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    // Validate request body
    const parsed = UpdateScoreSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const score = await getReputationService().updateScore({
      agentDid,
      ...parsed.data,
    } as any);

    // Track API usage - send to monitoring service
    try {
      const monitoringUrl = process.env.MONITORING_SERVICE_URL || 'http://monitoring-service:3005';
      fetch(`${monitoringUrl}/api/v1/usage/increment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'api_requests', count: 1 }),
      }).catch(() => {}); // Fire and forget
    } catch (e) {
      // Ignore tracking errors
    }

    // Forward event to anomaly-detection (fire-and-forget)
    forwardToAnomalyDetection(
      agentDid,
      parsed.data.event,
      parsed.data.responseTime,
      parsed.data.details,
    ).catch(() => {});

    // Forward event to SIEM (fire-and-forget)
    forwardToSiem(agentDid, parsed.data.event, parsed.data.details as Record<string, unknown>).catch(() => {});

    res.json(score);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    // Return 403 for frozen/blacklisted agents
    if (errorMessage.includes('score updates blocked')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: errorMessage,
      });
    }

    logger.error('Error updating reputation', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to update reputation',
    });
  }
});

/**
 * GET /api/v1/reputation/:agentDid/history
 * Get reputation history for an agent
 */
reputationRouter.get('/:agentDid/history', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const period = (req.query.period as string) || 'daily';
    const limit = parseInt(req.query.limit as string) || 30;

    if (!['hourly', 'daily', 'weekly', 'monthly'].includes(period)) {
      return res.status(400).json({
        error: 'Invalid period',
        message: 'Period must be hourly, daily, weekly, or monthly',
      });
    }

    const history = await getReputationService().getReputationHistory(
      agentDid,
      period as 'hourly' | 'daily' | 'weekly' | 'monthly',
      limit
    );

    res.json({ history });
  } catch (error) {
    logger.error('Error getting reputation history', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get reputation history',
    });
  }
});

/**
 * GET /api/v1/reputation/compare
 * Compare reputation scores of multiple agents
 */
reputationRouter.get('/compare', async (req: Request, res: Response) => {
  try {
    const agentDids = req.query.agents as string;

    if (!agentDids) {
      return res.status(400).json({
        error: 'Missing agents parameter',
        message: 'Provide comma-separated agent DIDs',
      });
    }

    const dids = agentDids.split(',').map((d) => d.trim());

    if (dids.length > 10) {
      return res.status(400).json({
        error: 'Too many agents',
        message: 'Maximum 10 agents can be compared at once',
      });
    }

    const scores = await Promise.all(
      dids.map(async (did) => {
        const score = await getReputationService().getReputationScore(did);
        return { agentDid: did, score };
      })
    );

    res.json({ comparison: scores });
  } catch (error) {
    logger.error('Error comparing reputations', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to compare reputations',
    });
  }
});

// ============================================================================
// Investigation State Management (Admin)
// ============================================================================

const UpdateStateSchema = z.object({
  state: z.enum(['active', 'investigating', 'frozen', 'blacklisted']),
  reason: z.string().min(5).max(500).optional(),
});

/**
 * PUT /api/v1/reputation/:agentDid/state
 * Set investigation state for an agent (admin only)
 */
reputationRouter.put('/:agentDid/state', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      return res.status(400).json({
        error: 'Invalid DID format',
        message: 'Agent DID must start with did:dat:',
      });
    }

    const parsed = UpdateStateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const result = await getReputationService().setInvestigationState(
      agentDid,
      parsed.data.state,
      parsed.data.reason,
    );

    logger.info('Investigation state changed', {
      agentDid,
      previousState: result.previousState,
      newState: result.newState,
      reason: parsed.data.reason,
    });

    res.json({
      agentDid,
      ...result,
      reason: parsed.data.reason,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    if (errorMessage.includes('not found')) {
      return res.status(404).json({ error: 'Not Found', message: errorMessage });
    }
    if (errorMessage.includes('Invalid')) {
      return res.status(400).json({ error: 'Bad Request', message: errorMessage });
    }

    logger.error('Error setting investigation state', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to set investigation state',
    });
  }
});
