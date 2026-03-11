// ============================================================================
// DAT Reputation Service - Public Trust API Routes (TaaS)
// External-facing trust score queries, authenticated via X-TaaS-API-Key.
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, redis, logger } from '../index.js';
import { ReputationService } from '../services/reputationService.js';
import { taasAuthenticate } from '../middleware/taasAuth.js';

export const publicTrustRouter = Router();

// Apply TaaS auth to all routes in this router
publicTrustRouter.use(taasAuthenticate);

// CORS headers for TaaS API — allow any origin since access is gated by API key
// Note: service-level CORS middleware already applies origin restrictions;
// these headers are additive for TaaS-specific headers only
publicTrustRouter.use((req, res, next) => {
  res.header('Access-Control-Allow-Headers', 'Content-Type, X-TaaS-API-Key');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  next();
});

// Lazy initialization
let _reputationService: ReputationService | null = null;
function getReputationService(): ReputationService {
  if (!_reputationService) {
    _reputationService = new ReputationService(prisma, redis);
  }
  return _reputationService;
}

// ============================================================================
// GET /api/v1/public/trust/:agentDid
// Get trust score for a single agent
// ============================================================================

publicTrustRouter.get('/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Agent DID must start with did:dat:',
      });
      return;
    }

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
        investigationState: true,
        totalInteractions: true,
        firstSeen: true,
        updatedAt: true,
      },
    });

    if (!score) {
      res.status(404).json({
        error: 'Not Found',
        message: `No trust score found for ${agentDid}`,
      });
      return;
    }

    res.json({
      agentDid: score.agentDid,
      trustScore: Number(score.trustScore),
      pillars: {
        reliability: Number(score.reliabilityScore),
        performance: Number(score.performanceScore),
        compliance: Number(score.complianceScore),
        security: Number(score.securityScore),
        reportingFidelity: Number(score.reportingFidelityScore),
      },
      investigationState: score.investigationState,
      totalInteractions: Number(score.totalInteractions),
      firstSeen: score.firstSeen.toISOString(),
      updatedAt: score.updatedAt.toISOString(),
    });
  } catch (error) {
    logger.error('TaaS get trust score failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/public/trust/:agentDid/pillars
// Get detailed pillar breakdown with metadata
// ============================================================================

publicTrustRouter.get('/:agentDid/pillars', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      res.status(400).json({ error: 'Bad Request', message: 'Agent DID must start with did:dat:' });
      return;
    }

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
        activityTier: true,
        investigationState: true,
        totalInteractions: true,
        successfulActions: true,
        failedActions: true,
        blockedActions: true,
        avgResponseTime: true,
        p95ResponseTime: true,
        uptime: true,
        fraudIncidents: true,
        violations: true,
        warnings: true,
        firstSeen: true,
        updatedAt: true,
      },
    });

    if (!score) {
      res.status(404).json({ error: 'Not Found', message: `No trust score found for ${agentDid}` });
      return;
    }

    const total = Number(score.totalInteractions);
    const successful = Number(score.successfulActions);
    const successRate = total > 0 ? ((successful / total) * 100) : 0;

    res.json({
      agentDid: score.agentDid,
      trustScore: Number(score.trustScore),
      pillars: {
        reliability: {
          score: Number(score.reliabilityScore),
          weight: 0.25,
          metrics: {
            successRate: Math.round(successRate * 100) / 100,
            totalInteractions: total,
            failedActions: Number(score.failedActions),
          },
        },
        performance: {
          score: Number(score.performanceScore),
          weight: 0.20,
          metrics: {
            avgResponseTimeMs: score.avgResponseTime,
            p95ResponseTimeMs: score.p95ResponseTime,
            uptimePercentage: score.uptime ? Number(score.uptime) : null,
          },
        },
        compliance: {
          score: Number(score.complianceScore),
          weight: 0.20,
          metrics: {
            violations: score.violations,
            warnings: score.warnings,
            blockedActions: Number(score.blockedActions),
          },
        },
        security: {
          score: Number(score.securityScore),
          weight: 0.15,
          metrics: {
            fraudIncidents: score.fraudIncidents,
          },
        },
        reportingFidelity: {
          score: Number(score.reportingFidelityScore),
          weight: 0.20,
          metrics: {
            activityTier: score.activityTier ?? 'unknown',
          },
        },
      },
      formula: '(R×0.25) + (P×0.20) + (C×0.20) + (S×0.15) + (RF×0.20)',
      investigationState: score.investigationState,
      firstSeen: score.firstSeen.toISOString(),
      updatedAt: score.updatedAt.toISOString(),
    });
  } catch (error) {
    logger.error('TaaS get pillars failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// POST /api/v1/public/trust/batch
// Bulk lookup trust scores (up to 100 DIDs per request)
// ============================================================================

const BatchSchema = z.object({
  agentDids: z.array(z.string().startsWith('did:dat:')).min(1).max(100),
});

publicTrustRouter.post('/batch', async (req: Request, res: Response) => {
  try {
    const parsed = BatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Invalid request body',
        issues: (parsed as any).error?.issues,
      });
      return;
    }

    const { agentDids } = parsed.data;

    const scores = await prisma.reputationScore.findMany({
      where: { agentDid: { in: agentDids } },
      select: {
        agentDid: true,
        trustScore: true,
        reliabilityScore: true,
        performanceScore: true,
        complianceScore: true,
        securityScore: true,
        reportingFidelityScore: true,
        investigationState: true,
        totalInteractions: true,
        firstSeen: true,
        updatedAt: true,
      },
    });

    const scoreMap = new Map(scores.map(s => [s.agentDid, s]));

    const results = agentDids.map(did => {
      const score = scoreMap.get(did);
      if (!score) {
        return { agentDid: did, found: false };
      }
      return {
        agentDid: score.agentDid,
        found: true,
        trustScore: Number(score.trustScore),
        pillars: {
          reliability: Number(score.reliabilityScore),
          performance: Number(score.performanceScore),
          compliance: Number(score.complianceScore),
          security: Number(score.securityScore),
          reportingFidelity: Number(score.reportingFidelityScore),
        },
        investigationState: score.investigationState,
        totalInteractions: Number(score.totalInteractions),
        firstSeen: score.firstSeen.toISOString(),
        updatedAt: score.updatedAt.toISOString(),
      };
    });

    res.json({
      requested: agentDids.length,
      found: results.filter(r => r.found).length,
      results,
    });
  } catch (error) {
    logger.error('TaaS batch lookup failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/public/trust/:agentDid/badges
// Get active badges for an agent
// ============================================================================

publicTrustRouter.get('/:agentDid/badges', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    if (!agentDid.startsWith('did:dat:')) {
      res.status(400).json({ error: 'Bad Request', message: 'Agent DID must start with did:dat:' });
      return;
    }

    const badges = await prisma.badge.findMany({
      where: {
        agentDid,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } },
        ],
      },
      select: {
        badgeType: true,
        name: true,
        description: true,
        tier: true,
        earnedAt: true,
        expiresAt: true,
      },
      orderBy: { earnedAt: 'desc' },
    });

    res.json({
      agentDid,
      badgeCount: badges.length,
      badges: badges.map(b => ({
        type: b.badgeType,
        name: b.name,
        description: b.description,
        tier: b.tier,
        earnedAt: b.earnedAt.toISOString(),
        expiresAt: b.expiresAt ? b.expiresAt.toISOString() : null,
      })),
    });
  } catch (error) {
    logger.error('TaaS get badges failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/public/trust/:agentDid/verify
// Quick trust verification — is the agent above a given threshold?
// ============================================================================

publicTrustRouter.get('/:agentDid/verify', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const threshold = parseFloat(req.query.threshold as string) || 50;

    if (!agentDid.startsWith('did:dat:')) {
      res.status(400).json({ error: 'Bad Request', message: 'Agent DID must start with did:dat:' });
      return;
    }

    if (threshold < 0 || threshold > 100) {
      res.status(400).json({ error: 'Bad Request', message: 'Threshold must be between 0 and 100' });
      return;
    }

    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: {
        trustScore: true,
        investigationState: true,
      },
    });

    if (!score) {
      res.json({
        agentDid,
        exists: false,
        trusted: false,
        trustScore: null,
        threshold,
        reason: 'Agent not found in trust system',
      });
      return;
    }

    const trustScore = Number(score.trustScore);
    const isTrusted = trustScore >= threshold
      && score.investigationState !== 'frozen'
      && score.investigationState !== 'blacklisted';

    let reason = '';
    if (!isTrusted) {
      if (score.investigationState === 'blacklisted') {
        reason = 'Agent is permanently blacklisted';
      } else if (score.investigationState === 'frozen') {
        reason = 'Agent is currently under investigation (frozen)';
      } else {
        reason = `Trust score ${trustScore} is below threshold ${threshold}`;
      }
    }

    res.json({
      agentDid,
      exists: true,
      trusted: isTrusted,
      trustScore,
      threshold,
      investigationState: score.investigationState,
      reason: reason || undefined,
    });
  } catch (error) {
    logger.error('TaaS verify failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});
