// ============================================================================
// Round Service - Verification round lifecycle management
// ============================================================================

import { prisma, Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { DATError, DVNErrorCodes } from '@dat/types';
import { logger } from '../index.js';
import { verificationRoundsTotal } from '../middleware/metrics.js';

// Default voting deadline: 24 hours from assignment
const DEFAULT_VOTING_DEADLINE_HOURS = parseInt(process.env.VOTING_DEADLINE_HOURS || '24', 10);

export class RoundService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Create a new verification round
   */
  async createRound(params: {
    agentDid: string;
    requestedLevel: string;
    requesterDid: string;
    attestations?: Record<string, unknown>;
    threshold?: number;
    minVerifiers?: number;
    maxVerifiers?: number;
    metadata?: Record<string, unknown>;
  }) {
    const round = await this.prisma.verificationRound.create({
      data: {
        agentDid: params.agentDid,
        requestedLevel: params.requestedLevel,
        requesterDid: params.requesterDid,
        threshold: new Prisma.Decimal(params.threshold || 0.67),
        minVerifiers: params.minVerifiers || 3,
        maxVerifiers: params.maxVerifiers || 7,
        status: 'submitted',
        attestations: (params.attestations || Prisma.JsonNull) as Prisma.InputJsonValue,
        metadata: (params.metadata || Prisma.JsonNull) as Prisma.InputJsonValue,
      },
    });

    verificationRoundsTotal.inc({
      requested_level: params.requestedLevel,
      status: 'submitted',
    });

    logger.info(`Verification round created: ${round.id}`, {
      roundId: round.id,
      agentDid: params.agentDid,
      requestedLevel: params.requestedLevel,
      requesterDid: params.requesterDid,
    });

    return round;
  }

  /**
   * Assign verifiers to a round using weighted random selection
   */
  async assignVerifiers(roundId: string) {
    const round = await this.prisma.verificationRound.findUnique({
      where: { id: roundId },
      include: { assignments: true },
    });

    if (!round) {
      throw new DATError(
        DVNErrorCodes.VERIFICATION_ROUND_NOT_FOUND,
        `Verification round not found: ${roundId}`,
        404
      );
    }

    if (round.status !== 'submitted') {
      throw new DATError(
        DVNErrorCodes.ROUND_ALREADY_ASSIGNED,
        `Round ${roundId} is already in status: ${round.status}`,
        400
      );
    }

    // Get active verifiers not already assigned
    const alreadyAssignedDids = round.assignments.map((a) => a.verifierDid);
    const activeVerifiers = await this.prisma.verifier.findMany({
      where: {
        status: 'active',
        did: { notIn: alreadyAssignedDids },
      },
      orderBy: { weight: 'desc' },
    });

    if (activeVerifiers.length < round.minVerifiers) {
      throw new DATError(
        DVNErrorCodes.INSUFFICIENT_VERIFIERS,
        `Not enough active verifiers: found ${activeVerifiers.length}, need ${round.minVerifiers}`,
        400,
        { available: activeVerifiers.length, required: round.minVerifiers }
      );
    }

    // Weighted random selection
    const selected = this.weightedRandomSelect(
      activeVerifiers,
      Math.min(round.maxVerifiers, activeVerifiers.length)
    );

    const votingDeadline = new Date();
    votingDeadline.setHours(votingDeadline.getHours() + DEFAULT_VOTING_DEADLINE_HOURS);

    // Create assignments and update round in a transaction
    await this.prisma.$transaction(async (tx) => {
      // Create assignments
      for (const verifier of selected) {
        await tx.roundAssignment.create({
          data: {
            roundId,
            verifierDid: verifier.did,
            status: 'assigned',
          },
        });
      }

      // Update round status
      await tx.verificationRound.update({
        where: { id: roundId },
        data: {
          status: 'assigned',
          assignedAt: new Date(),
          votingStartedAt: new Date(),
          votingDeadline,
        },
      });
    });

    // Transition to voting status
    await this.prisma.verificationRound.update({
      where: { id: roundId },
      data: {
        status: 'voting',
      },
    });

    logger.info(`Verifiers assigned to round ${roundId}`, {
      roundId,
      assignedCount: selected.length,
      verifierDids: selected.map((v) => v.did),
      votingDeadline: votingDeadline.toISOString(),
    });

    return this.prisma.verificationRound.findUnique({
      where: { id: roundId },
      include: {
        assignments: true,
        votes: true,
      },
    });
  }

  /**
   * Get a round by ID with votes and assignments
   */
  async getRound(roundId: string) {
    const round = await this.prisma.verificationRound.findUnique({
      where: { id: roundId },
      include: {
        votes: true,
        assignments: true,
      },
    });

    if (!round) {
      throw new DATError(
        DVNErrorCodes.VERIFICATION_ROUND_NOT_FOUND,
        `Verification round not found: ${roundId}`,
        404
      );
    }

    return round;
  }

  /**
   * List rounds with optional filters
   */
  async listRounds(params: {
    agentDid?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.VerificationRoundWhereInput = {};
    if (params.agentDid) where.agentDid = params.agentDid;
    if (params.status) where.status = params.status;

    const [rounds, total] = await Promise.all([
      this.prisma.verificationRound.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
        include: {
          assignments: true,
          votes: true,
        },
      }),
      this.prisma.verificationRound.count({ where }),
    ]);

    return { rounds, total };
  }

  /**
   * Weighted random selection of verifiers
   */
  private weightedRandomSelect(
    verifiers: Array<{ did: string; weight: Prisma.Decimal; [key: string]: any }>,
    count: number
  ): typeof verifiers {
    const selected: typeof verifiers = [];
    const remaining = [...verifiers];

    for (let i = 0; i < count && remaining.length > 0; i++) {
      const totalWeight = remaining.reduce(
        (sum, v) => sum + Number(v.weight),
        0
      );

      let random = Math.random() * totalWeight;
      let selectedIndex = 0;

      for (let j = 0; j < remaining.length; j++) {
        random -= Number(remaining[j].weight);
        if (random <= 0) {
          selectedIndex = j;
          break;
        }
      }

      selected.push(remaining[selectedIndex]);
      remaining.splice(selectedIndex, 1);
    }

    return selected;
  }

  /**
   * Assign the oracle verifier to a round (bypasses minVerifiers check).
   * Sets a short 5-minute voting deadline since oracle votes immediately.
   */
  async assignOracleToRound(roundId: string, oracleDid: string) {
    const round = await this.prisma.verificationRound.findUnique({
      where: { id: roundId },
      include: { assignments: true },
    });

    if (!round) {
      throw new DATError(
        DVNErrorCodes.VERIFICATION_ROUND_NOT_FOUND,
        `Verification round not found: ${roundId}`,
        404
      );
    }

    if (round.status !== 'submitted') {
      throw new DATError(
        DVNErrorCodes.ROUND_ALREADY_ASSIGNED,
        `Round ${roundId} is already in status: ${round.status}`,
        400
      );
    }

    const votingDeadline = new Date();
    votingDeadline.setMinutes(votingDeadline.getMinutes() + 5);

    await this.prisma.$transaction(async (tx) => {
      await tx.roundAssignment.create({
        data: {
          roundId,
          verifierDid: oracleDid,
          status: 'assigned',
        },
      });

      await tx.verificationRound.update({
        where: { id: roundId },
        data: {
          status: 'assigned',
          assignedAt: new Date(),
          votingStartedAt: new Date(),
          votingDeadline,
        },
      });
    });

    // Transition to voting
    await this.prisma.verificationRound.update({
      where: { id: roundId },
      data: { status: 'voting' },
    });

    logger.info(`Oracle assigned to round ${roundId}`, {
      roundId,
      oracleDid,
      votingDeadline: votingDeadline.toISOString(),
    });

    return this.prisma.verificationRound.findUnique({
      where: { id: roundId },
      include: { assignments: true, votes: true },
    });
  }

  /**
   * Force-resolve a round (admin override when no verifiers available)
   */
  async forceResolve(roundId: string, decision: string, resolvedBy: string, reason?: string) {
    const round = await this.prisma.verificationRound.update({
      where: { id: roundId },
      data: {
        status: decision,
        finalDecision: decision,
        completedAt: new Date(),
        metadata: {
          forceResolved: true,
          resolvedBy,
          reason: reason || 'Admin force-resolved (no verifiers available)',
          resolvedAt: new Date().toISOString(),
        },
      },
    });

    return round;
  }
}
