// ============================================================================
// Consensus Service - Vote casting, tallying, and slashing logic
// ============================================================================

import { prisma, Prisma } from '../lib/prisma.js';
import type { PrismaClient } from '../lib/prisma.js';
import { DATError, DVNErrorCodes } from '@dat/types';
import { verifySignature } from '@dat/crypto';
import axios from 'axios';
import { logger } from '../index.js';
import { verificationVotesTotal } from '../middleware/metrics.js';

const ESCROW_SERVICE_URL = process.env.ESCROW_SERVICE_URL || 'http://localhost:3013';
const IDENTITY_SERVICE_URL = process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001';

// Dissensus threshold: if a verifier has > this ratio of dissensus votes, propose slash
const DISSENSUS_SLASH_THRESHOLD = parseFloat(process.env.DISSENSUS_SLASH_THRESHOLD || '0.3');
const DISSENSUS_MIN_VOTES = parseInt(process.env.DISSENSUS_MIN_VOTES || '5', 10);

// Round stale timeouts: how long rounds can sit in non-terminal states before auto-timeout
// submitted = waiting for verifier assignment (no verifiers available)
// assigned  = verifiers assigned but haven't started voting yet
const ROUND_SUBMISSION_TIMEOUT_HOURS = parseInt(process.env.ROUND_SUBMISSION_TIMEOUT_HOURS || '1', 10);
const ROUND_ASSIGNMENT_TIMEOUT_HOURS = parseInt(process.env.ROUND_ASSIGNMENT_TIMEOUT_HOURS || '2', 10);

export class ConsensusService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Cast a vote on a verification round
   */
  async castVote(params: {
    roundId: string;
    verifierDid: string;
    decision: string;
    reasoning?: string;
    evidence?: Record<string, unknown>;
    signature: string;
  }) {
    // Get the round
    const round = await this.prisma.verificationRound.findUnique({
      where: { id: params.roundId },
      include: { assignments: true },
    });

    if (!round) {
      throw new DATError(
        DVNErrorCodes.VERIFICATION_ROUND_NOT_FOUND,
        `Verification round not found: ${params.roundId}`,
        404
      );
    }

    // Validate round is in voting status
    if (round.status !== 'voting') {
      throw new DATError(
        DVNErrorCodes.ROUND_NOT_IN_VOTING,
        `Round ${params.roundId} is not in voting status: ${round.status}`,
        400
      );
    }

    // Check voting deadline
    if (round.votingDeadline && new Date() > round.votingDeadline) {
      throw new DATError(
        DVNErrorCodes.VOTING_DEADLINE_PASSED,
        `Voting deadline has passed for round ${params.roundId}`,
        400
      );
    }

    // Validate verifier is assigned to this round
    const assignment = round.assignments.find(
      (a) => a.verifierDid === params.verifierDid
    );
    if (!assignment) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_ACTIVE,
        `Verifier ${params.verifierDid} is not assigned to round ${params.roundId}`,
        403
      );
    }

    // Check for duplicate vote
    const existingVote = await this.prisma.verificationVote.findUnique({
      where: {
        roundId_verifierDid: {
          roundId: params.roundId,
          verifierDid: params.verifierDid,
        },
      },
    });

    if (existingVote) {
      throw new DATError(
        DVNErrorCodes.VOTE_ALREADY_CAST,
        `Verifier ${params.verifierDid} has already voted on round ${params.roundId}`,
        409
      );
    }

    // Validate vote signature using @dat/crypto
    const verifier = await this.prisma.verifier.findUnique({
      where: { did: params.verifierDid },
    });

    if (!verifier) {
      throw new DATError(
        DVNErrorCodes.VERIFIER_NOT_FOUND,
        `Verifier not found: ${params.verifierDid}`,
        404
      );
    }

    try {
      const signedMessage = {
        payload: Buffer.from(
          JSON.stringify({
            roundId: params.roundId,
            verifierDid: params.verifierDid,
            decision: params.decision,
          })
        ).toString('base64'),
        signature: params.signature,
        signerDid: params.verifierDid,
        timestamp: Date.now(),
        nonce: '',
      };

      const isValid = await verifySignature(signedMessage, verifier.publicKey);
      if (!isValid) {
        throw new DATError(
          DVNErrorCodes.INVALID_VOTE_SIGNATURE,
          `Invalid vote signature for verifier ${params.verifierDid}`,
          400
        );
      }
    } catch (err) {
      if (err instanceof DATError && process.env.NODE_ENV === 'production') throw err;
      logger.warn(`Signature verification failed for ${params.verifierDid}, proceeding with vote in dev mode`, {
        error: err instanceof Error ? err.message : err,
      });
      // In development, allow votes without strict signature validation
    }

    // Create the vote
    const vote = await this.prisma.verificationVote.create({
      data: {
        roundId: params.roundId,
        verifierDid: params.verifierDid,
        decision: params.decision,
        weight: verifier.weight,
        reasoning: params.reasoning,
        evidence: (params.evidence || Prisma.JsonNull) as Prisma.InputJsonValue,
        signature: params.signature,
      },
    });

    // Update assignment status to accepted
    await this.prisma.roundAssignment.update({
      where: {
        roundId_verifierDid: {
          roundId: params.roundId,
          verifierDid: params.verifierDid,
        },
      },
      data: {
        status: 'accepted',
        acknowledgedAt: new Date(),
      },
    });

    verificationVotesTotal.inc({ decision: params.decision });

    logger.info(`Vote cast: ${params.verifierDid} -> ${params.decision} on round ${params.roundId}`, {
      roundId: params.roundId,
      verifierDid: params.verifierDid,
      decision: params.decision,
      weight: Number(verifier.weight),
    });

    return vote;
  }

  /**
   * Tally votes for a verification round and determine consensus
   */
  async tallyVotes(roundId: string) {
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

    if (round.status !== 'voting' && round.status !== 'assigned') {
      throw new DATError(
        DVNErrorCodes.ROUND_NOT_TALLYABLE,
        `Round ${roundId} cannot be tallied in status: ${round.status}`,
        400
      );
    }

    // Update status to tallying
    await this.prisma.verificationRound.update({
      where: { id: roundId },
      data: { status: 'tallying' },
    });

    // Calculate weighted consensus
    let approvalWeight = 0;
    let rejectionWeight = 0;
    let totalWeight = 0;

    for (const vote of round.votes) {
      if (vote.decision === 'abstain') continue;
      const w = Number(vote.weight);
      totalWeight += w;
      if (vote.decision === 'approve') {
        approvalWeight += w;
      } else {
        rejectionWeight += w;
      }
    }

    const threshold = Number(round.threshold);
    const approvalRatio = totalWeight > 0 ? approvalWeight / totalWeight : 0;
    const passed = approvalRatio >= threshold;
    const finalDecision = passed ? 'approved' : 'rejected';

    // Update round with tally results
    const updatedRound = await this.prisma.verificationRound.update({
      where: { id: roundId },
      data: {
        status: finalDecision,
        approvalWeight: new Prisma.Decimal(parseFloat(approvalWeight.toFixed(4))),
        rejectionWeight: new Prisma.Decimal(parseFloat(rejectionWeight.toFixed(4))),
        totalWeight: new Prisma.Decimal(parseFloat(totalWeight.toFixed(4))),
        finalDecision,
        completedAt: new Date(),
      },
    });

    // Mark votes as aligned or dissensus and update verifier stats
    for (const vote of round.votes) {
      if (vote.decision === 'abstain') continue;

      const aligned =
        (finalDecision === 'approved' && vote.decision === 'approve') ||
        (finalDecision === 'rejected' && vote.decision === 'reject');

      await this.prisma.verificationVote.update({
        where: { id: vote.id },
        data: { alignedWithConsensus: aligned },
      });

      // Update verifier stats
      await this.prisma.verifier.update({
        where: { did: vote.verifierDid },
        data: {
          totalVotes: { increment: 1 },
          ...(aligned
            ? { consensusVotes: { increment: 1 } }
            : { dissensusVotes: { increment: 1 } }),
        },
      });

      // Check for persistent dissenters and propose slash (fire-and-forget)
      if (!aligned) {
        this.checkAndProposeSlash(vote.verifierDid).catch((err) => {
          logger.error(`Failed to check slash for ${vote.verifierDid}`, { error: err });
        });
      }
    }

    // Notify Identity service of the verification result (fire-and-forget)
    this.notifyIdentityService(round.agentDid, finalDecision, roundId).catch((err) => {
      logger.error(`Failed to notify Identity service for round ${roundId}`, { error: err });
    });

    logger.info(`Round tallied: ${roundId} -> ${finalDecision}`, {
      roundId,
      finalDecision,
      approvalWeight,
      rejectionWeight,
      totalWeight,
      threshold,
      approvalRatio,
      voteCount: round.votes.length,
    });

    return updatedRound;
  }

  /**
   * Check for rounds past their voting deadline and auto-tally
   */
  async checkDeadlines() {
    const expiredRounds = await this.prisma.verificationRound.findMany({
      where: {
        status: 'voting',
        votingDeadline: {
          lt: new Date(),
        },
      },
    });

    let tallied = 0;
    for (const round of expiredRounds) {
      try {
        await this.tallyVotes(round.id);
        tallied++;
      } catch (err) {
        logger.error(`Failed to auto-tally expired round ${round.id}`, { error: err });
      }
    }

    return tallied;
  }

  /**
   * Timeout stale rounds stuck in non-terminal states.
   *
   * - 'submitted' rounds with no verifiers assigned after ROUND_SUBMISSION_TIMEOUT_HOURS → timed_out
   * - 'assigned' rounds where voting hasn't progressed after ROUND_ASSIGNMENT_TIMEOUT_HOURS → timed_out
   *
   * This complements checkDeadlines() which handles 'voting' rounds past votingDeadline.
   * Together they ensure no round stays in a non-terminal state indefinitely.
   */
  async timeoutStaleRounds(): Promise<{ timedOut: number; details: Array<{ roundId: string; previousStatus: string }> }> {
    const now = new Date();
    const details: Array<{ roundId: string; previousStatus: string }> = [];

    // 1. Timeout 'submitted' rounds older than submission timeout
    const submissionCutoff = new Date(now.getTime() - ROUND_SUBMISSION_TIMEOUT_HOURS * 60 * 60 * 1000);
    const staleSubmitted = await this.prisma.verificationRound.findMany({
      where: {
        status: 'submitted',
        createdAt: { lt: submissionCutoff },
      },
    });

    for (const round of staleSubmitted) {
      try {
        await this.prisma.verificationRound.update({
          where: { id: round.id },
          data: {
            status: 'timed_out',
            finalDecision: 'timed_out',
            completedAt: now,
            metadata: {
              ...(typeof round.metadata === 'object' && round.metadata !== null ? round.metadata : {}),
              timeoutReason: 'No verifiers assigned within timeout period',
              timeoutType: 'submission_stale',
              timeoutHours: ROUND_SUBMISSION_TIMEOUT_HOURS,
              previousStatus: 'submitted',
              timedOutAt: now.toISOString(),
              timedOutBy: 'backend_timeout_worker',
            },
          },
        });

        details.push({ roundId: round.id, previousStatus: 'submitted' });

        logger.info(`Timed out stale submitted round: ${round.id}`, {
          roundId: round.id,
          agentDid: round.agentDid,
          createdAt: round.createdAt.toISOString(),
          ageHours: ((now.getTime() - round.createdAt.getTime()) / (60 * 60 * 1000)).toFixed(1),
        });
      } catch (err) {
        logger.error(`Failed to timeout stale submitted round ${round.id}`, { error: err });
      }
    }

    // 2. Timeout 'assigned' rounds older than assignment timeout
    const assignmentCutoff = new Date(now.getTime() - ROUND_ASSIGNMENT_TIMEOUT_HOURS * 60 * 60 * 1000);
    const staleAssigned = await this.prisma.verificationRound.findMany({
      where: {
        status: 'assigned',
        assignedAt: { lt: assignmentCutoff },
      },
    });

    for (const round of staleAssigned) {
      try {
        // Mark any pending assignments as timed_out
        await this.prisma.roundAssignment.updateMany({
          where: {
            roundId: round.id,
            status: 'assigned', // only assignments still waiting
          },
          data: {
            status: 'timed_out',
          },
        });

        await this.prisma.verificationRound.update({
          where: { id: round.id },
          data: {
            status: 'timed_out',
            finalDecision: 'timed_out',
            completedAt: now,
            metadata: {
              ...(typeof round.metadata === 'object' && round.metadata !== null ? round.metadata : {}),
              timeoutReason: 'Assigned verifiers did not begin voting within timeout period',
              timeoutType: 'assignment_stale',
              timeoutHours: ROUND_ASSIGNMENT_TIMEOUT_HOURS,
              previousStatus: 'assigned',
              timedOutAt: now.toISOString(),
              timedOutBy: 'backend_timeout_worker',
            },
          },
        });

        details.push({ roundId: round.id, previousStatus: 'assigned' });

        logger.info(`Timed out stale assigned round: ${round.id}`, {
          roundId: round.id,
          agentDid: round.agentDid,
          assignedAt: round.assignedAt?.toISOString(),
          ageHours: round.assignedAt
            ? ((now.getTime() - round.assignedAt.getTime()) / (60 * 60 * 1000)).toFixed(1)
            : 'unknown',
        });
      } catch (err) {
        logger.error(`Failed to timeout stale assigned round ${round.id}`, { error: err });
      }
    }

    return { timedOut: details.length, details };
  }

  /**
   * Check if a verifier is a persistent dissenter and propose slash via Escrow service
   */
  private async checkAndProposeSlash(verifierDid: string) {
    const verifier = await this.prisma.verifier.findUnique({
      where: { did: verifierDid },
    });

    if (!verifier || !verifier.bondId) return;
    if (verifier.totalVotes < DISSENSUS_MIN_VOTES) return;

    const dissensusRatio =
      verifier.totalVotes > 0
        ? verifier.dissensusVotes / verifier.totalVotes
        : 0;

    if (dissensusRatio <= DISSENSUS_SLASH_THRESHOLD) return;

    // Propose slash via Escrow service (fire-and-forget)
    try {
      await axios.post(`${ESCROW_SERVICE_URL}/api/v1/slashing/propose`, {
        bondId: verifier.bondId,
        agentDid: verifierDid,
        proposerDid: 'did:dat:mainnet:verifier_dvn_system',
        proposalReason: `Persistent dissensus: ${verifier.dissensusVotes}/${verifier.totalVotes} votes (${(dissensusRatio * 100).toFixed(1)}%) against consensus`,
        evidenceHash: `dissensus_${verifierDid}_${Date.now()}`,
        slashPercentage: 5,
      });

      // Increment slash count
      await this.prisma.verifier.update({
        where: { did: verifierDid },
        data: { slashCount: { increment: 1 } },
      });

      logger.warn(`Slash proposed for persistent dissenter: ${verifierDid}`, {
        verifierDid,
        dissensusRatio,
        totalVotes: verifier.totalVotes,
        dissensusVotes: verifier.dissensusVotes,
      });
    } catch (err) {
      logger.error(`Failed to propose slash for ${verifierDid}`, { error: err });
    }
  }

  /**
   * Notify the Identity service of a verification result
   */
  private async notifyIdentityService(
    agentDid: string,
    decision: string,
    roundId: string
  ) {
    try {
      await axios.post(`${IDENTITY_SERVICE_URL}/api/v1/agents/${agentDid}/verification-result`, {
        roundId,
        decision,
        timestamp: new Date().toISOString(),
      });

      logger.info(`Identity service notified of verification result`, {
        agentDid,
        decision,
        roundId,
      });
    } catch (err) {
      logger.error(`Failed to notify Identity service`, {
        agentDid,
        decision,
        roundId,
        error: err,
      });
    }
  }
}
