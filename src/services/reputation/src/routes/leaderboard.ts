// ============================================================================
// DAT Reputation Service - Leaderboard Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { prisma, redis, logger } from '../index.js';
import { ReputationService } from '../services/reputationService.js';

export const leaderboardRouter = Router();

// Lazy initialization to ensure redis is connected
let _reputationService: ReputationService | null = null;
function getReputationService(): ReputationService {
  if (!_reputationService) {
    _reputationService = new ReputationService(prisma, redis);
  }
  return _reputationService;
}

// Cache settings
const LEADERBOARD_CACHE_KEY = 'dat:leaderboard:';
const LEADERBOARD_CACHE_TTL = 300; // 5 minutes

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/leaderboard
 * Get the global reputation leaderboard
 */
leaderboardRouter.get('/', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
    const offset = parseInt(req.query.offset as string) || 0;
    const minInteractions = parseInt(req.query.minInteractions as string) || 10;
    // Optional: filter by a set of agent DIDs (e.g. org-scoped view)
    // Usage: ?agentDids=did:dat:testnet:agent_abc,did:dat:testnet:agent_xyz
    const agentDidsParam = req.query.agentDids as string | undefined;
    const agentDids = agentDidsParam
      ? agentDidsParam.split(',').map(d => d.trim()).filter(Boolean)
      : undefined;

    // Recency filter: exclude agents inactive longer than maxInactiveDays (default 90)
    const maxInactiveDays = parseInt(req.query.maxInactiveDays as string) || 90;

    // Check cache (include agentDids hash and maxInactiveDays in cache key)
    const filterSuffix = agentDids ? `:filtered:${agentDids.length}` : '';
    const cacheKey = `${LEADERBOARD_CACHE_KEY}global:${limit}:${offset}:${minInteractions}:${maxInactiveDays}${filterSuffix}`;
    const cached = await redis.get(cacheKey);

    if (cached) {
      return res.json(JSON.parse(cached));
    }

    // Build where clause — optionally filter by agent DID list
    const recencyCutoff = new Date(Date.now() - maxInactiveDays * 24 * 60 * 60 * 1000);
    const whereClause: Record<string, any> = {
      totalInteractions: { gte: minInteractions },
      investigationState: 'active',
      lastActivity: { gte: recencyCutoff },
    };
    if (agentDids && agentDids.length > 0) {
      whereClause.agentDid = { in: agentDids };
    }

    // Get leaderboard (with optional agent filter)
    const scores = await prisma.reputationScore.findMany({
      where: whereClause,
      orderBy: { trustScore: 'desc' },
      take: limit,
      skip: offset,
      select: {
        agentDid: true,
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        reportingFidelityScore: true,
        totalInteractions: true,
      },
    });

    const leaderboard = scores.map((score, index) => ({
      rank: offset + index + 1,
      agentDid: score.agentDid,
      trustScore: Number(score.trustScore),
      reliabilityScore: Number(score.reliabilityScore),
      performanceScore: Number(score.performanceScore),
      complianceScore: Number(score.complianceScore),
      securityScore: Number(score.securityScore),
      reportingFidelityScore: Number(score.reportingFidelityScore),
      totalInteractions: Number(score.totalInteractions),
    }));

    // Get total count for pagination
    const total = await prisma.reputationScore.count({
      where: whereClause,
    });

    const result = {
      leaderboard,
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + leaderboard.length < total,
      },
    };

    // Cache result
    await redis.setex(cacheKey, LEADERBOARD_CACHE_TTL, JSON.stringify(result));

    res.json(result);
  } catch (error) {
    logger.error('Error getting leaderboard', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get leaderboard',
    });
  }
});

/**
 * GET /api/v1/leaderboard/stats
 * Get leaderboard statistics
 */
leaderboardRouter.get('/stats', async (req: Request, res: Response) => {
  try {
    const maxInactiveDays = parseInt(req.query.maxInactiveDays as string) || 90;
    const recencyCutoff = new Date(Date.now() - maxInactiveDays * 24 * 60 * 60 * 1000);

    const totalAgents = await prisma.reputationScore.count({
      where: { investigationState: 'active', lastActivity: { gte: recencyCutoff } },
    });
    const qualifiedAgents = await prisma.reputationScore.count({
      where: { totalInteractions: { gte: 10 }, investigationState: 'active', lastActivity: { gte: recencyCutoff } },
    });

    const aggregates = await prisma.reputationScore.aggregate({
      where: { totalInteractions: { gte: 10 }, investigationState: 'active', lastActivity: { gte: recencyCutoff } },
      _avg: {
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        reportingFidelityScore: true,
      },
      _max: {
        trustScore: true,
      },
      _min: {
        trustScore: true,
      },
    });

    res.json({
      totalAgents,
      qualifiedAgents,
      averages: {
        trustScore: aggregates._avg.trustScore
          ? Math.round(Number(aggregates._avg.trustScore) * 100) / 100
          : 0,
        reliabilityScore: aggregates._avg.reliabilityScore
          ? Math.round(Number(aggregates._avg.reliabilityScore) * 100) / 100
          : 0,
        performanceScore: aggregates._avg.performanceScore
          ? Math.round(Number(aggregates._avg.performanceScore) * 100) / 100
          : 0,
        complianceScore: aggregates._avg.complianceScore
          ? Math.round(Number(aggregates._avg.complianceScore) * 100) / 100
          : 0,
        securityScore: aggregates._avg.securityScore
          ? Math.round(Number(aggregates._avg.securityScore) * 100) / 100
          : 0,
        reportingFidelityScore: aggregates._avg.reportingFidelityScore
          ? Math.round(Number(aggregates._avg.reportingFidelityScore) * 100) / 100
          : 0,
      },
      range: {
        highest: aggregates._max.trustScore
          ? Number(aggregates._max.trustScore)
          : 0,
        lowest: aggregates._min.trustScore
          ? Number(aggregates._min.trustScore)
          : 0,
      },
    });
  } catch (error) {
    logger.error('Error getting leaderboard stats', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get leaderboard stats',
    });
  }
});

/**
 * GET /api/v1/leaderboard/rising
 * Get agents with the most improved scores
 */
leaderboardRouter.get('/rising', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
    const period = req.query.period as string || 'daily';

    if (!['hourly', 'daily', 'weekly'].includes(period)) {
      return res.status(400).json({
        error: 'Invalid Period',
        message: 'Period must be hourly, daily, or weekly',
      });
    }

    // Get history records from the past period
    const periodStart = new Date();
    switch (period) {
      case 'hourly':
        periodStart.setHours(periodStart.getHours() - 1);
        break;
      case 'daily':
        periodStart.setDate(periodStart.getDate() - 1);
        break;
      case 'weekly':
        periodStart.setDate(periodStart.getDate() - 7);
        break;
    }

    // Get current scores and historical scores (exclude non-active and penalized/dormant agents)
    const currentScores = await prisma.reputationScore.findMany({
      where: {
        totalInteractions: { gte: 10 },
        investigationState: 'active',
        activityTier: { notIn: ['penalized', 'dormant'] },
      },
      select: {
        agentDid: true,
        trustScore: true,
      },
    });

    const historicalScores = await prisma.reputationHistory.findMany({
      where: {
        periodStart: { gte: periodStart },
      },
      select: {
        agentDid: true,
        trustScore: true,
      },
    });

    // Calculate improvements
    const historicalMap = new Map<string, number>();
    for (const h of historicalScores) {
      const existing = historicalMap.get(h.agentDid);
      if (!existing || Number(h.trustScore) < existing) {
        historicalMap.set(h.agentDid, Number(h.trustScore));
      }
    }

    const improvements = currentScores
      .map((current) => {
        const historical = historicalMap.get(current.agentDid);
        const improvement = historical
          ? Number(current.trustScore) - historical
          : 0;
        return {
          agentDid: current.agentDid,
          currentScore: Number(current.trustScore),
          previousScore: historical || Number(current.trustScore),
          improvement,
        };
      })
      .filter((i) => i.improvement > 0)
      .sort((a, b) => b.improvement - a.improvement)
      .slice(0, limit);

    res.json({
      period,
      rising: improvements,
    });
  } catch (error) {
    logger.error('Error getting rising agents', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get rising agents',
    });
  }
});

/**
 * GET /api/v1/leaderboard/rank/:agentDid
 * Get an agent's rank in the leaderboard
 */
leaderboardRouter.get('/rank/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    // Get the agent's score
    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
    });

    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Agent reputation not found',
      });
    }

    // Count agents with higher trust score (only active agents)
    const higherRanked = await prisma.reputationScore.count({
      where: {
        trustScore: { gt: score.trustScore },
        totalInteractions: { gte: 10 },
        investigationState: 'active',
      },
    });

    const rank = higherRanked + 1;

    // Get total qualified agents (only active)
    const totalAgents = await prisma.reputationScore.count({
      where: {
        totalInteractions: { gte: 10 },
        investigationState: 'active',
      },
    });

    // Calculate percentile (rank 1 of 100 = 100th percentile, rank 100 of 100 = 1st percentile)
    const percentile = totalAgents > 0
      ? ((totalAgents - rank + 1) / totalAgents) * 100
      : 0;

    res.json({
      agentDid,
      rank,
      totalAgents,
      percentile: Math.round(percentile * 100) / 100,
      trustScore: Number(score.trustScore),
    });
  } catch (error) {
    logger.error('Error getting agent rank', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get agent rank',
    });
  }
});

/**
 * GET /api/v1/leaderboard/category/:category
 * Get leaderboard by category (reliability, performance, compliance, security, reportingFidelity)
 */
leaderboardRouter.get('/category/:category', async (req: Request, res: Response) => {
  try {
    const { category } = req.params;
    const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
    const offset = parseInt(req.query.offset as string) || 0;

    const validCategories = ['reliability', 'performance', 'compliance', 'security', 'reportingFidelity'];
    if (!validCategories.includes(category)) {
      return res.status(400).json({
        error: 'Invalid Category',
        message: `Category must be one of: ${validCategories.join(', ')}`,
      });
    }

    const maxInactiveDays = parseInt(req.query.maxInactiveDays as string) || 90;
    const recencyCutoff = new Date(Date.now() - maxInactiveDays * 24 * 60 * 60 * 1000);
    const scoreField = `${category}Score` as const;

    const scores = await prisma.reputationScore.findMany({
      where: {
        totalInteractions: { gte: 10 },
        investigationState: 'active',
        lastActivity: { gte: recencyCutoff },
      },
      orderBy: { [scoreField]: 'desc' },
      take: limit,
      skip: offset,
      select: {
        agentDid: true,
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        reportingFidelityScore: true,
        totalInteractions: true,
      },
    });

    const leaderboard = scores.map((score, index) => ({
      rank: offset + index + 1,
      agentDid: score.agentDid,
      categoryScore: Number(score[scoreField]),
      trustScore: Number(score.trustScore),
      totalInteractions: Number(score.totalInteractions),
    }));

    res.json({
      category,
      leaderboard,
    });
  } catch (error) {
    logger.error('Error getting category leaderboard', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get category leaderboard',
    });
  }
});

// Note: /stats and /rising routes are declared above /category/:category
// to prevent the parameterized route from capturing them
