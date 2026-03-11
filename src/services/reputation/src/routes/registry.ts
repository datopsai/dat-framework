// ============================================================================
// DAT Trust Registry — Public Agent Registry API
// "CoinMarketCap for Agentic Reliability"
// ============================================================================

import { Router, Request, Response } from 'express';
import { prisma, redis, logger } from '../index.js';

export const registryRouter = Router();

const REGISTRY_CACHE_TTL = 120; // 2 minutes

// ============================================================================
// GET /api/v1/registry
// Platform overview — stats + featured agents
// ============================================================================
registryRouter.get('/', async (req: Request, res: Response) => {
  try {
    const cacheKey = 'dat:registry:overview';
    const cached = await redis.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const recencyCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const where = {
      totalInteractions: { gte: 5 },
      investigationState: 'active',
      lastActivity: { gte: recencyCutoff },
    };

    const [totalAgents, aggregates, topAgents] = await Promise.all([
      prisma.reputationScore.count({ where }),
      prisma.reputationScore.aggregate({
        where,
        _avg: { trustScore: true },
        _max: { trustScore: true },
      }),
      prisma.reputationScore.findMany({
        where,
        orderBy: { trustScore: 'desc' },
        take: 5,
        select: {
          agentDid: true,
          trustScore: true,
          reliabilityScore: true,
          performanceScore: true,
          complianceScore: true,
          securityScore: true,
          reportingFidelityScore: true,
          totalInteractions: true,
          activityTier: true,
          firstSeen: true,
          lastActivity: true,
        },
      }),
    ]);

    // Get badges for top agents
    const topDids = topAgents.map(a => a.agentDid);
    const badges = topDids.length > 0 ? await prisma.badge.findMany({
      where: {
        agentDid: { in: topDids },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { agentDid: true, name: true, tier: true, badgeType: true },
    }) : [];

    const badgeMap = new Map<string, Array<{ name: string; tier: string; badgeType: string }>>();
    for (const b of badges) {
      if (!badgeMap.has(b.agentDid)) badgeMap.set(b.agentDid, []);
      badgeMap.get(b.agentDid)!.push({ name: b.name, tier: b.tier, badgeType: b.badgeType });
    }

    const featured = topAgents.map((a, i) => ({
      rank: i + 1,
      agentDid: a.agentDid,
      trustScore: Number(a.trustScore),
      pillars: {
        reliability: Number(a.reliabilityScore),
        performance: Number(a.performanceScore),
        compliance: Number(a.complianceScore),
        security: Number(a.securityScore),
        reportingFidelity: Number(a.reportingFidelityScore),
      },
      totalInteractions: Number(a.totalInteractions),
      activityTier: a.activityTier,
      firstSeen: a.firstSeen.toISOString(),
      lastActivity: a.lastActivity.toISOString(),
      badges: badgeMap.get(a.agentDid) || [],
    }));

    const result = {
      platform: {
        totalAgents,
        avgTrustScore: aggregates._avg.trustScore
          ? Math.round(Number(aggregates._avg.trustScore) * 100) / 100 : 0,
        highestTrust: aggregates._max.trustScore
          ? Number(aggregates._max.trustScore) : 0,
      },
      featured,
    };

    await redis.setex(cacheKey, REGISTRY_CACHE_TTL, JSON.stringify(result));
    res.json(result);
  } catch (error) {
    logger.error('Registry overview error', { error });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/registry/agents
// Paginated ranked agent list
// ============================================================================
registryRouter.get('/agents', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);
    const offset = parseInt(req.query.offset as string) || 0;
    const sort = (req.query.sort as string) || 'trustScore';
    const category = req.query.category as string;

    // Validate sort field
    const validSorts: Record<string, string> = {
      trustScore: 'trustScore',
      reliability: 'reliabilityScore',
      performance: 'performanceScore',
      compliance: 'complianceScore',
      security: 'securityScore',
      reportingFidelity: 'reportingFidelityScore',
      interactions: 'totalInteractions',
      newest: 'firstSeen',
    };
    const sortField = validSorts[sort] || 'trustScore';
    const sortDir = sort === 'newest' ? 'desc' : 'desc';

    const cacheKey = `dat:registry:agents:${sortField}:${limit}:${offset}`;
    const cached = await redis.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const recencyCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const where: Record<string, any> = {
      totalInteractions: { gte: 5 },
      investigationState: 'active',
      lastActivity: { gte: recencyCutoff },
    };

    const [scores, total] = await Promise.all([
      prisma.reputationScore.findMany({
        where,
        orderBy: { [sortField]: sortDir },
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
          activityTier: true,
          firstSeen: true,
          lastActivity: true,
        },
      }),
      prisma.reputationScore.count({ where }),
    ]);

    // Get badges for all agents in this page
    const dids = scores.map(s => s.agentDid);
    const badges = dids.length > 0 ? await prisma.badge.findMany({
      where: {
        agentDid: { in: dids },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { agentDid: true, name: true, tier: true, badgeType: true },
    }) : [];

    const badgeMap = new Map<string, Array<{ name: string; tier: string; badgeType: string }>>();
    for (const b of badges) {
      if (!badgeMap.has(b.agentDid)) badgeMap.set(b.agentDid, []);
      badgeMap.get(b.agentDid)!.push({ name: b.name, tier: b.tier, badgeType: b.badgeType });
    }

    const agents = scores.map((s, i) => ({
      rank: offset + i + 1,
      agentDid: s.agentDid,
      trustScore: Number(s.trustScore),
      pillars: {
        reliability: Number(s.reliabilityScore),
        performance: Number(s.performanceScore),
        compliance: Number(s.complianceScore),
        security: Number(s.securityScore),
        reportingFidelity: Number(s.reportingFidelityScore),
      },
      totalInteractions: Number(s.totalInteractions),
      activityTier: s.activityTier,
      firstSeen: s.firstSeen.toISOString(),
      lastActivity: s.lastActivity.toISOString(),
      badges: badgeMap.get(s.agentDid) || [],
    }));

    const result = {
      agents,
      pagination: { total, limit, offset, hasMore: offset + agents.length < total },
    };

    await redis.setex(cacheKey, REGISTRY_CACHE_TTL, JSON.stringify(result));
    res.json(result);
  } catch (error) {
    logger.error('Registry agents error', { error });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/registry/agents/:agentDid
// Single agent detail view
// ============================================================================
registryRouter.get('/agents/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    const cacheKey = `dat:registry:agent:${agentDid}`;
    const cached = await redis.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: {
        agentDid: true,
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        reportingFidelityScore: true,
        totalInteractions: true,
        successfulActions: true,
        failedActions: true,
        blockedActions: true,
        activityTier: true,
        investigationState: true,
        firstSeen: true,
        lastActivity: true,
        avgResponseTime: true,
        uptime: true,
      },
    });

    if (!score) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    // Get rank
    const higherRanked = await prisma.reputationScore.count({
      where: {
        trustScore: { gt: score.trustScore },
        totalInteractions: { gte: 5 },
        investigationState: 'active',
      },
    });

    // Get badges
    const badges = await prisma.badge.findMany({
      where: {
        agentDid,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { name: true, tier: true, badgeType: true, earnedAt: true },
      orderBy: { earnedAt: 'desc' },
    });

    // Get recent history (last 7 days of daily snapshots)
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const history = await prisma.reputationHistory.findMany({
      where: {
        agentDid,
        period: 'daily',
        periodStart: { gte: weekAgo },
      },
      select: {
        trustScore: true,
        periodStart: true,
      },
      orderBy: { periodStart: 'asc' },
    });

    const totalActive = await prisma.reputationScore.count({
      where: { totalInteractions: { gte: 5 }, investigationState: 'active' },
    });

    const result = {
      agentDid: score.agentDid,
      rank: higherRanked + 1,
      totalAgents: totalActive,
      percentile: totalActive > 0
        ? Math.round(((totalActive - higherRanked) / totalActive) * 10000) / 100
        : 0,
      trustScore: Number(score.trustScore),
      pillars: {
        reliability: Number(score.reliabilityScore),
        performance: Number(score.performanceScore),
        compliance: Number(score.complianceScore),
        security: Number(score.securityScore),
        reportingFidelity: Number(score.reportingFidelityScore),
      },
      stats: {
        totalInteractions: Number(score.totalInteractions),
        successfulActions: Number(score.successfulActions),
        failedActions: Number(score.failedActions),
        blockedActions: Number(score.blockedActions),
        avgResponseTime: score.avgResponseTime ? Number(score.avgResponseTime) : null,
        uptime: score.uptime ? Number(score.uptime) : null,
      },
      activityTier: score.activityTier,
      investigationState: score.investigationState,
      firstSeen: score.firstSeen.toISOString(),
      lastActivity: score.lastActivity.toISOString(),
      daysOnPlatform: Math.floor((Date.now() - score.firstSeen.getTime()) / (24 * 60 * 60 * 1000)),
      badges: badges.map(b => ({
        name: b.name,
        tier: b.tier,
        badgeType: b.badgeType,
        earnedAt: b.earnedAt.toISOString(),
      })),
      history: history.map(h => ({
        date: h.periodStart.toISOString(),
        trustScore: Number(h.trustScore),
      })),
      badgeUrl: `https://www.datops.ai/api/v1/badge/${encodeURIComponent(agentDid)}.svg`,
    };

    await redis.setex(cacheKey, 60, JSON.stringify(result)); // 1-min cache for detail
    res.json(result);
  } catch (error) {
    logger.error('Registry agent detail error', { error });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/registry/rising
// Most improved agents this week
// ============================================================================
registryRouter.get('/rising', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);

    const cacheKey = `dat:registry:rising:${limit}`;
    const cached = await redis.get(cacheKey);
    if (cached) return res.json(JSON.parse(cached));

    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const currentScores = await prisma.reputationScore.findMany({
      where: {
        totalInteractions: { gte: 5 },
        investigationState: 'active',
        activityTier: { notIn: ['penalized', 'dormant'] },
      },
      select: { agentDid: true, trustScore: true },
    });

    const historicalScores = await prisma.reputationHistory.findMany({
      where: { periodStart: { gte: weekAgo } },
      select: { agentDid: true, trustScore: true },
    });

    const historicalMap = new Map<string, number>();
    for (const h of historicalScores) {
      const existing = historicalMap.get(h.agentDid);
      if (!existing || Number(h.trustScore) < existing) {
        historicalMap.set(h.agentDid, Number(h.trustScore));
      }
    }

    const rising = currentScores
      .map(c => ({
        agentDid: c.agentDid,
        currentScore: Number(c.trustScore),
        previousScore: historicalMap.get(c.agentDid) || Number(c.trustScore),
        improvement: historicalMap.has(c.agentDid)
          ? Number(c.trustScore) - historicalMap.get(c.agentDid)!
          : 0,
      }))
      .filter(r => r.improvement > 0)
      .sort((a, b) => b.improvement - a.improvement)
      .slice(0, limit);

    const result = { rising };
    await redis.setex(cacheKey, REGISTRY_CACHE_TTL, JSON.stringify(result));
    res.json(result);
  } catch (error) {
    logger.error('Registry rising error', { error });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});
