// ============================================================================
// DAT Reputation Service - Badges Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, logger } from '../index.js';
import { requireAdmin } from '../middleware/admin.js';

export const badgesRouter = Router();

// ============================================================================
// Badge Definitions
// ============================================================================

const BADGE_DEFINITIONS = {
  verified_agent: {
    name: 'Verified Agent',
    description: 'Agent has completed identity verification',
    tier: 'bronze',
    criteria: { verificationStatus: 'verified' },
  },
  enhanced_verified: {
    name: 'Enhanced Verified',
    description: 'Agent has completed enhanced verification',
    tier: 'silver',
    criteria: { verificationLevel: 'enhanced' },
  },
  maximum_verified: {
    name: 'Maximum Security',
    description: 'Agent has completed maximum security verification',
    tier: 'gold',
    criteria: { verificationLevel: 'maximum' },
  },
  trusted_performer: {
    name: 'Trusted Performer',
    description: 'Maintained 99%+ success rate over 1000+ interactions',
    tier: 'silver',
    criteria: { minSuccessRate: 99, minInteractions: 1000 },
  },
  high_volume: {
    name: 'High Volume Agent',
    description: 'Completed over 10,000 successful interactions',
    tier: 'bronze',
    criteria: { minInteractions: 10000 },
  },
  lightning_fast: {
    name: 'Lightning Fast',
    description: 'Average response time under 100ms',
    tier: 'silver',
    criteria: { maxAvgResponseTime: 100 },
  },
  perfect_compliance: {
    name: 'Perfect Compliance',
    description: 'Zero violations or blocked actions',
    tier: 'gold',
    criteria: { maxViolations: 0, maxBlocked: 0 },
  },
  top_100: {
    name: 'Top 100',
    description: 'Ranked in the top 100 agents by trust score',
    tier: 'platinum',
    criteria: { maxRank: 100 },
  },
  oracle_verified: {
    name: 'Oracle Verified',
    description: 'Independently verified by human oracle auditor',
    tier: 'platinum',
    criteria: { oracleVerification: 'passed' },
  },
};

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/badges/:agentDid
 * Get badges for an agent
 */
badgesRouter.get('/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    const badges = await prisma.badge.findMany({
      where: { agentDid },
      orderBy: { earnedAt: 'desc' },
    });

    res.json({ badges });
  } catch (error) {
    logger.error('Error getting badges', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get badges',
    });
  }
});

/**
 * POST /api/v1/badges/:agentDid/award
 * Award a badge to an agent (system use)
 */
badgesRouter.post('/:agentDid/award', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const { badgeType, tier, expiresAt } = req.body;

    // Block badge awards for frozen/blacklisted agents
    const agentScore = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: { investigationState: true },
    });
    if (agentScore?.investigationState === 'frozen' || agentScore?.investigationState === 'blacklisted') {
      return res.status(403).json({
        error: 'Forbidden',
        message: `Cannot award badges to ${agentScore.investigationState} agents`,
      });
    }

    if (!badgeType || !BADGE_DEFINITIONS[badgeType as keyof typeof BADGE_DEFINITIONS]) {
      return res.status(400).json({
        error: 'Invalid badge type',
        message: 'Unknown badge type',
        validTypes: Object.keys(BADGE_DEFINITIONS),
      });
    }

    const definition = BADGE_DEFINITIONS[badgeType as keyof typeof BADGE_DEFINITIONS];

    // Check if badge already exists
    const existing = await prisma.badge.findFirst({
      where: {
        agentDid,
        badgeType,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });

    if (existing) {
      return res.status(409).json({
        error: 'Badge already exists',
        message: 'Agent already has this badge',
        badge: existing,
      });
    }

    const badge = await prisma.badge.create({
      data: {
        agentDid,
        badgeType,
        name: definition.name,
        description: definition.description,
        tier: tier || definition.tier,
        criteria: definition.criteria,
        expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      },
    });

    res.status(201).json({ badge });
  } catch (error) {
    logger.error('Error awarding badge', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to award badge',
    });
  }
});

/**
 * DELETE /api/v1/badges/:badgeId
 * Revoke a badge
 */
badgesRouter.delete('/:badgeId', async (req: Request, res: Response) => {
  try {
    const { badgeId } = req.params;

    if (!(await requireAdmin(req, res))) return;

    const badge = await prisma.badge.findUnique({
      where: { id: badgeId },
    });

    if (!badge) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Badge not found',
      });
    }

    await prisma.badge.delete({
      where: { id: badgeId },
    });

    res.json({
      success: true,
      message: 'Badge revoked',
    });
  } catch (error) {
    logger.error('Error revoking badge', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to revoke badge',
    });
  }
});

/**
 * GET /api/v1/badges/available
 * Get all available badge definitions
 */
badgesRouter.get('/meta/available', async (req: Request, res: Response) => {
  res.json({
    badges: Object.entries(BADGE_DEFINITIONS).map(([type, def]) => ({
      type,
      ...def,
    })),
  });
});

/**
 * POST /api/v1/badges/:agentDid/check
 * Check which badges an agent is eligible for
 */
badgesRouter.post('/:agentDid/check', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    // Get agent's reputation score
    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
    });

    if (!score) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Agent reputation not found',
      });
    }

    // Get existing badges
    const existingBadges = await prisma.badge.findMany({
      where: {
        agentDid,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });

    const existingTypes = new Set(existingBadges.map((b) => b.badgeType));

    // Check eligibility for each badge
    const eligible: string[] = [];
    const successRate =
      Number(score.totalInteractions) > 0
        ? (Number(score.successfulActions) / Number(score.totalInteractions)) * 100
        : 0;

    for (const [type, def] of Object.entries(BADGE_DEFINITIONS)) {
      if (existingTypes.has(type)) continue;

      const criteria = def.criteria as Record<string, number | string>;
      let isEligible = true;

      if (criteria.minSuccessRate && successRate < Number(criteria.minSuccessRate)) {
        isEligible = false;
      }
      if (criteria.minInteractions && Number(score.totalInteractions) < Number(criteria.minInteractions)) {
        isEligible = false;
      }
      if (criteria.maxAvgResponseTime && score.avgResponseTime && Number(score.avgResponseTime) > Number(criteria.maxAvgResponseTime)) {
        isEligible = false;
      }
      if (criteria.maxViolations !== undefined && score.violations > Number(criteria.maxViolations)) {
        isEligible = false;
      }
      if (criteria.maxBlocked !== undefined && Number(score.blockedActions) > Number(criteria.maxBlocked)) {
        isEligible = false;
      }

      if (isEligible) {
        eligible.push(type);
      }
    }

    res.json({
      agentDid,
      eligibleBadges: eligible,
      currentBadges: existingBadges.map((b) => b.badgeType),
    });
  } catch (error) {
    logger.error('Error checking badge eligibility', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to check badge eligibility',
    });
  }
});
