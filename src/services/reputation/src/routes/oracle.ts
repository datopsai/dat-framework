// ============================================================================
// DAT Reputation Service - Oracle Verification Routes
// Human-in-the-loop verification for top agents
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, redis, logger } from '../index.js';
import { requireAdmin } from '../middleware/admin.js';

export const oracleRouter = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const AssignVerificationSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  verifierDid: z.string().min(1),
  verifierName: z.string().optional(),
  verificationLevel: z.enum(['standard', 'enhanced']).default('standard'),
  expiresInDays: z.number().min(1).max(90).default(14),
});

const CompleteVerificationSchema = z.object({
  result: z.enum(['passed', 'failed']),
  findings: z.string().min(5).max(5000),
  evidence: z.string().max(2000).optional(),
  riskFlags: z.array(z.string()).optional(),
  triggerInvestigation: z.boolean().default(false),
});

// ============================================================================
// Routes (all admin-protected)
// ============================================================================

/**
 * GET /api/v1/oracle/stats
 * Verification statistics overview
 */
oracleRouter.get('/stats', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const [pending, inProgress, passed, failed, expired] = await Promise.all([
      prisma.oracleVerification.count({ where: { status: 'pending' } }),
      prisma.oracleVerification.count({ where: { status: 'in_progress' } }),
      prisma.oracleVerification.count({ where: { status: 'passed' } }),
      prisma.oracleVerification.count({ where: { status: 'failed' } }),
      prisma.oracleVerification.count({ where: { status: 'expired' } }),
    ]);

    // Count verified agents among top 100
    const top100 = await prisma.reputationScore.findMany({
      where: { investigationState: 'active' },
      orderBy: { trustScore: 'desc' },
      take: 100,
      select: { oracleVerificationStatus: true },
    });

    const verifiedCount = top100.filter(a => a.oracleVerificationStatus === 'verified').length;
    const coveragePercent = top100.length > 0
      ? Math.round((verifiedCount / top100.length) * 100)
      : 0;

    res.json({
      pending,
      inProgress,
      passed,
      failed,
      expired,
      total: pending + inProgress + passed + failed + expired,
      coverage: {
        verified: verifiedCount,
        top100Count: top100.length,
        percent: coveragePercent,
      },
    });
  } catch (error) {
    logger.error('Error getting oracle stats', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to get oracle stats' });
  }
});

/**
 * GET /api/v1/oracle/pending
 * Top 100 agents needing verification (not verified in 30 days)
 */
oracleRouter.get('/pending', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // Get top 100 active agents
    const topAgents = await prisma.reputationScore.findMany({
      where: { investigationState: 'active' },
      orderBy: { trustScore: 'desc' },
      take: 100,
      select: {
        agentDid: true,
        trustScore: true,
        oracleVerificationStatus: true,
        lastOracleVerifiedAt: true,
        totalInteractions: true,
      },
    });

    // Filter to those needing verification or with active (reviewable) verifications
    const needsVerification = topAgents
      .map((agent, index) => ({
        ...agent,
        trustScore: Number(agent.trustScore),
        totalInteractions: Number(agent.totalInteractions),
        rank: index + 1,
      }))
      .filter(agent =>
        // Already assigned — show with "Review" button in frontend
        agent.oracleVerificationStatus === 'pending' ||
        agent.oracleVerificationStatus === 'in_progress' ||
        // Needs new verification
        !agent.oracleVerificationStatus ||
        agent.oracleVerificationStatus === 'failed' ||
        !agent.lastOracleVerifiedAt ||
        agent.lastOracleVerifiedAt < thirtyDaysAgo
      );

    // Look up active verification IDs for agents with pending/in_progress status
    const agentsWithActiveStatus = needsVerification.filter(
      a => a.oracleVerificationStatus === 'pending' || a.oracleVerificationStatus === 'in_progress'
    );
    const activeVerifications = agentsWithActiveStatus.length > 0
      ? await prisma.oracleVerification.findMany({
          where: {
            agentDid: { in: agentsWithActiveStatus.map(a => a.agentDid) },
            status: { in: ['pending', 'in_progress'] },
          },
          select: { id: true, agentDid: true, status: true },
        })
      : [];
    const activeVerificationMap = new Map(
      activeVerifications.map(v => [v.agentDid, { id: v.id, status: v.status }])
    );

    // Attach activeVerificationId to agents that have one
    const agentsWithVerificationIds = needsVerification.map(agent => ({
      ...agent,
      activeVerificationId: activeVerificationMap.get(agent.agentDid)?.id || null,
      activeVerificationStatus: activeVerificationMap.get(agent.agentDid)?.status || null,
    }));

    // Get agents with oracle_verified badges expiring within 7 days
    const sevenDaysFromNow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const expiringSoonBadges = await prisma.badge.findMany({
      where: {
        badgeType: 'oracle_verified',
        expiresAt: { gt: new Date(), lt: sevenDaysFromNow },
      },
      select: { agentDid: true, expiresAt: true },
    });

    const expiringSoonDids = expiringSoonBadges.map(b => b.agentDid);
    const expiringSoonAgents = expiringSoonDids.length > 0
      ? await prisma.reputationScore.findMany({
          where: { agentDid: { in: expiringSoonDids } },
          select: {
            agentDid: true,
            trustScore: true,
            oracleVerificationStatus: true,
            lastOracleVerifiedAt: true,
          },
        })
      : [];

    const expiringBadgeMap = new Map(
      expiringSoonBadges.map(b => [b.agentDid, b.expiresAt])
    );
    const expiringSoon = expiringSoonAgents.map(agent => ({
      agentDid: agent.agentDid,
      trustScore: Number(agent.trustScore),
      oracleVerificationStatus: agent.oracleVerificationStatus,
      lastOracleVerifiedAt: agent.lastOracleVerifiedAt,
      badgeExpiresAt: expiringBadgeMap.get(agent.agentDid),
      daysUntilExpiry: Math.ceil(
        ((expiringBadgeMap.get(agent.agentDid)?.getTime() || 0) - Date.now()) / (24 * 60 * 60 * 1000)
      ),
    }));

    res.json({
      agents: agentsWithVerificationIds,
      total: agentsWithVerificationIds.length,
      top100Total: topAgents.length,
      expiringSoon,
    });
  } catch (error) {
    logger.error('Error getting pending verifications', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to get pending verifications' });
  }
});

/**
 * POST /api/v1/oracle/assign
 * Assign an agent for oracle verification
 */
oracleRouter.post('/assign', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const parsed = AssignVerificationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const { agentDid, verifierDid, verifierName, verificationLevel, expiresInDays } = parsed.data;

    // Check agent exists
    const agent = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: { trustScore: true, investigationState: true },
    });

    if (!agent) {
      return res.status(404).json({ error: 'Not Found', message: 'Agent not found' });
    }

    // Check for existing active verification
    const existing = await prisma.oracleVerification.findFirst({
      where: {
        agentDid,
        status: { in: ['pending', 'in_progress'] },
      },
    });

    if (existing) {
      return res.status(409).json({
        error: 'Conflict',
        message: 'Agent already has an active verification',
        existingVerificationId: existing.id,
        existingStatus: existing.status,
      });
    }

    // Get agent's rank
    const higherRanked = await prisma.reputationScore.count({
      where: {
        trustScore: { gt: agent.trustScore },
        investigationState: 'active',
      },
    });
    const rank = higherRanked + 1;

    // Create verification record
    const verification = await prisma.oracleVerification.create({
      data: {
        agentDid,
        verifierDid,
        verifierName,
        status: 'pending',
        verificationLevel,
        trustScoreAtVerification: agent.trustScore,
        rankAtVerification: rank,
        expiresAt: new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000),
      },
    });

    // Update agent's oracle status
    await prisma.reputationScore.update({
      where: { agentDid },
      data: { oracleVerificationStatus: 'pending' },
    });

    // Invalidate cache
    await redis.del(`dat:reputation:${agentDid}`);

    logger.info('Oracle verification assigned', {
      verificationId: verification.id,
      agentDid,
      verifierDid,
      rank,
    });

    res.status(201).json({
      verification: {
        ...verification,
        trustScoreAtVerification: Number(verification.trustScoreAtVerification),
      },
    });
  } catch (error) {
    logger.error('Error assigning oracle verification', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to assign verification' });
  }
});

/**
 * PUT /api/v1/oracle/:verificationId/start
 * Mark a verification as in progress
 */
oracleRouter.put('/:verificationId/start', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { verificationId } = req.params;

    const verification = await prisma.oracleVerification.findUnique({
      where: { id: verificationId },
    });

    if (!verification) {
      return res.status(404).json({ error: 'Not Found', message: 'Verification not found' });
    }

    if (verification.status !== 'pending') {
      return res.status(400).json({
        error: 'Bad Request',
        message: `Cannot start verification in ${verification.status} state`,
      });
    }

    // Check if expired
    if (new Date() > verification.expiresAt) {
      await prisma.oracleVerification.update({
        where: { id: verificationId },
        data: { status: 'expired' },
      });
      return res.status(400).json({
        error: 'Expired',
        message: 'Verification has expired',
      });
    }

    const updated = await prisma.oracleVerification.update({
      where: { id: verificationId },
      data: { status: 'in_progress', startedAt: new Date() },
    });

    // Sync ReputationScore oracle status
    await prisma.reputationScore.update({
      where: { agentDid: verification.agentDid },
      data: { oracleVerificationStatus: 'in_progress' },
    });

    // Invalidate cache
    await redis.del(`dat:reputation:${verification.agentDid}`);

    res.json({
      verification: {
        ...updated,
        trustScoreAtVerification: Number(updated.trustScoreAtVerification),
      },
    });
  } catch (error) {
    logger.error('Error starting oracle verification', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to start verification' });
  }
});

/**
 * PUT /api/v1/oracle/:verificationId/complete
 * Complete a verification with pass/fail result
 */
oracleRouter.put('/:verificationId/complete', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { verificationId } = req.params;

    const parsed = CompleteVerificationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const { result, findings, evidence, riskFlags, triggerInvestigation } = parsed.data;

    const verification = await prisma.oracleVerification.findUnique({
      where: { id: verificationId },
    });

    if (!verification) {
      return res.status(404).json({ error: 'Not Found', message: 'Verification not found' });
    }

    if (verification.status !== 'in_progress' && verification.status !== 'pending') {
      return res.status(400).json({
        error: 'Bad Request',
        message: `Cannot complete verification in ${verification.status} state`,
      });
    }

    // Update verification record
    const updated = await prisma.oracleVerification.update({
      where: { id: verificationId },
      data: {
        status: result,
        findings,
        evidence,
        riskFlags: riskFlags || [],
        completedAt: new Date(),
      },
    });

    // Update agent's oracle status
    const agentUpdate: Record<string, unknown> = {
      oracleVerificationStatus: result === 'passed' ? 'verified' : 'failed',
    };
    if (result === 'passed') {
      agentUpdate.lastOracleVerifiedAt = new Date();
    }

    await prisma.reputationScore.update({
      where: { agentDid: verification.agentDid },
      data: agentUpdate,
    });

    // Award Oracle Verified badge if passed
    if (result === 'passed') {
      // Check if an active (non-expired) badge already exists
      const existingBadge = await prisma.badge.findFirst({
        where: {
          agentDid: verification.agentDid,
          badgeType: 'oracle_verified',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });

      if (!existingBadge) {
        await prisma.badge.create({
          data: {
            agentDid: verification.agentDid,
            badgeType: 'oracle_verified',
            name: 'Oracle Verified',
            description: 'Independently verified by human oracle auditor',
            tier: 'platinum',
            criteria: {
              verificationId: verification.id,
              verifierDid: verification.verifierDid,
              completedAt: new Date().toISOString(),
            },
            // Expires after 90 days — requires re-verification
            expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          },
        });
      }
    }

    // Optionally trigger investigation on failure
    if (result === 'failed' && triggerInvestigation) {
      await prisma.reputationScore.update({
        where: { agentDid: verification.agentDid },
        data: { investigationState: 'investigating' },
      });

      logger.warn('Oracle verification failed — investigation triggered', {
        agentDid: verification.agentDid,
        verificationId,
      });
    }

    // Invalidate cache
    await redis.del(`dat:reputation:${verification.agentDid}`);

    logger.info('Oracle verification completed', {
      verificationId,
      agentDid: verification.agentDid,
      result,
    });

    res.json({
      verification: {
        ...updated,
        trustScoreAtVerification: Number(updated.trustScoreAtVerification),
      },
      badgeAwarded: result === 'passed',
      investigationTriggered: result === 'failed' && triggerInvestigation,
    });
  } catch (error) {
    logger.error('Error completing oracle verification', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to complete verification' });
  }
});

/**
 * GET /api/v1/oracle/:agentDid/consensus
 * Consensus view: summary of all verifications for an agent
 */
oracleRouter.get('/:agentDid/consensus', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    const verifications = await prisma.oracleVerification.findMany({
      where: { agentDid },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        verifierDid: true,
        verifierName: true,
        status: true,
        verificationLevel: true,
        findings: true,
        completedAt: true,
        createdAt: true,
      },
    });

    const passed = verifications.filter(v => v.status === 'passed').length;
    const failed = verifications.filter(v => v.status === 'failed').length;
    const pending = verifications.filter(v => v.status === 'pending' || v.status === 'in_progress').length;
    const expired = verifications.filter(v => v.status === 'expired').length;
    const total = verifications.length;

    const uniqueVerifiers = new Set(
      verifications
        .filter(v => v.status === 'passed' || v.status === 'failed')
        .map(v => v.verifierDid)
    );

    // Simple majority-based verdict
    const verdict = total === 0 ? 'none'
      : passed > failed ? 'verified'
      : failed > passed ? 'failed'
      : 'disputed';

    res.json({
      agentDid,
      consensus: {
        passed,
        failed,
        pending,
        expired,
        total,
        uniqueVerifiers: uniqueVerifiers.size,
        verdict,
      },
      verifications,
    });
  } catch (error) {
    logger.error('Error getting oracle consensus', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to get consensus' });
  }
});

/**
 * GET /api/v1/oracle/:agentDid/history
 * Verification history for an agent
 */
oracleRouter.get('/:agentDid/history', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { agentDid } = req.params;

    const verifications = await prisma.oracleVerification.findMany({
      where: { agentDid },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({
      agentDid,
      verifications: verifications.map(v => ({
        ...v,
        trustScoreAtVerification: Number(v.trustScoreAtVerification),
      })),
      total: verifications.length,
    });
  } catch (error) {
    logger.error('Error getting oracle history', { error });
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to get verification history' });
  }
});
