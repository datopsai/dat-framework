import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { RoundService } from '../services/roundService.js';
import { ConsensusService } from '../services/consensusService.js';

const router = Router();

// Validation schemas
const createRoundSchema = z.object({
  agentDid: z.string().min(1),
  requestedLevel: z.enum(['basic', 'standard', 'enhanced', 'maximum']),
  requesterDid: z.string().min(1),
  attestations: z.record(z.unknown()).optional(),
  threshold: z.number().min(0).max(1).optional(),
  minVerifiers: z.number().int().min(1).max(20).optional(),
  maxVerifiers: z.number().int().min(1).max(50).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const voteSchema = z.object({
  verifierDid: z.string().min(1),
  decision: z.enum(['approve', 'reject', 'abstain']),
  reasoning: z.string().optional(),
  evidence: z.record(z.unknown()).optional(),
  signature: z.string().min(1),
});

const listRoundsSchema = z.object({
  agentDid: z.string().optional(),
  status: z.enum(['submitted', 'assigned', 'voting', 'tallying', 'approved', 'rejected', 'expired']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function createRoundRoutes(
  roundService: RoundService,
  consensusService: ConsensusService
): Router {
  // POST /api/v1/rounds/create
  router.post('/create', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = createRoundSchema.parse(req.body);
      const round = await roundService.createRound(body as Required<Pick<typeof body, 'agentDid' | 'requestedLevel' | 'requesterDid'>> & typeof body);

      // Auto-assign verifiers after creation
      let assignedRound;
      try {
        assignedRound = await roundService.assignVerifiers(round.id);
      } catch (assignErr) {
        // If assignment fails, return the round in submitted status
        assignedRound = null;
      }

      const responseRound = assignedRound || round;

      res.status(201).json({
        success: true,
        data: {
          id: responseRound.id,
          agentDid: responseRound.agentDid,
          requestedLevel: responseRound.requestedLevel,
          requesterDid: responseRound.requesterDid,
          threshold: Number(responseRound.threshold),
          minVerifiers: responseRound.minVerifiers,
          maxVerifiers: responseRound.maxVerifiers,
          status: responseRound.status,
          assignedAt: responseRound.assignedAt,
          votingStartedAt: responseRound.votingStartedAt,
          votingDeadline: responseRound.votingDeadline,
          createdAt: responseRound.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/rounds/:roundId
  router.get('/:roundId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const round = await roundService.getRound(req.params.roundId);

      res.json({
        success: true,
        data: {
          id: round.id,
          agentDid: round.agentDid,
          requestedLevel: round.requestedLevel,
          requesterDid: round.requesterDid,
          threshold: Number(round.threshold),
          minVerifiers: round.minVerifiers,
          maxVerifiers: round.maxVerifiers,
          status: round.status,
          assignedAt: round.assignedAt,
          votingStartedAt: round.votingStartedAt,
          votingDeadline: round.votingDeadline,
          completedAt: round.completedAt,
          approvalWeight: Number(round.approvalWeight),
          rejectionWeight: Number(round.rejectionWeight),
          totalWeight: Number(round.totalWeight),
          finalDecision: round.finalDecision,
          attestations: round.attestations,
          metadata: round.metadata,
          assignments: round.assignments.map((a) => ({
            id: a.id,
            verifierDid: a.verifierDid,
            status: a.status,
            assignedAt: a.assignedAt,
            acknowledgedAt: a.acknowledgedAt,
          })),
          votes: round.votes.map((v) => ({
            id: v.id,
            verifierDid: v.verifierDid,
            decision: v.decision,
            weight: Number(v.weight),
            reasoning: v.reasoning,
            evidence: v.evidence,
            alignedWithConsensus: v.alignedWithConsensus,
            slashed: v.slashed,
            createdAt: v.createdAt,
          })),
          createdAt: round.createdAt,
          updatedAt: round.updatedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/rounds
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = listRoundsSchema.parse(req.query);
      const { rounds, total } = await roundService.listRounds(query);

      res.json({
        success: true,
        data: {
          rounds: rounds.map((r) => ({
            id: r.id,
            agentDid: r.agentDid,
            requestedLevel: r.requestedLevel,
            requesterDid: r.requesterDid,
            status: r.status,
            threshold: Number(r.threshold),
            finalDecision: r.finalDecision,
            approvalWeight: Number(r.approvalWeight),
            rejectionWeight: Number(r.rejectionWeight),
            totalWeight: Number(r.totalWeight),
            votingDeadline: r.votingDeadline,
            completedAt: r.completedAt,
            assignmentCount: r.assignments.length,
            voteCount: r.votes.length,
            votes: r.votes.map((v) => ({
              verifierDid: v.verifierDid,
              decision: v.decision,
              reasoning: v.reasoning,
              evidence: v.evidence,
              createdAt: v.createdAt,
            })),
            createdAt: r.createdAt,
          })),
          pagination: {
            total,
            limit: query.limit,
            offset: query.offset,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/rounds/:roundId/vote
  router.post('/:roundId/vote', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = voteSchema.parse(req.body);
      const voteInput = { roundId: req.params.roundId, ...body } as Required<Pick<typeof body, 'verifierDid' | 'decision' | 'signature'>> & typeof body & { roundId: string };
      const vote = await consensusService.castVote(voteInput);

      res.status(201).json({
        success: true,
        data: {
          id: vote.id,
          roundId: vote.roundId,
          verifierDid: vote.verifierDid,
          decision: vote.decision,
          weight: Number(vote.weight),
          createdAt: vote.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/rounds/:roundId/result
  router.get('/:roundId/result', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const round = await roundService.getRound(req.params.roundId);

      res.json({
        success: true,
        data: {
          roundId: round.id,
          agentDid: round.agentDid,
          requestedLevel: round.requestedLevel,
          status: round.status,
          finalDecision: round.finalDecision,
          approvalWeight: Number(round.approvalWeight),
          rejectionWeight: Number(round.rejectionWeight),
          totalWeight: Number(round.totalWeight),
          threshold: Number(round.threshold),
          approvalRatio: Number(round.totalWeight) > 0
            ? Number(round.approvalWeight) / Number(round.totalWeight)
            : 0,
          completedAt: round.completedAt,
          voteCount: round.votes.length,
          votes: round.votes.map((v) => ({
            verifierDid: v.verifierDid,
            decision: v.decision,
            weight: Number(v.weight),
            alignedWithConsensus: v.alignedWithConsensus,
            slashed: v.slashed,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/v1/rounds/:roundId/resolve — Admin force-resolve (when no verifiers available)
  router.put('/:roundId/resolve', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const resolveSchema = z.object({
        decision: z.enum(['approved', 'rejected']),
        resolvedBy: z.string().min(1).default('admin'),
        reason: z.string().optional(),
      });
      const body = resolveSchema.parse(req.body);
      const roundId = req.params.roundId;

      // Fetch the round
      const round = await roundService.getRound(roundId);

      // Validate round is not already completed
      const completedStatuses = ['approved', 'rejected', 'expired', 'timed_out'];
      if (completedStatuses.includes(round.status)) {
        res.status(400).json({
          success: false,
          error: { message: `Round already completed with status: ${round.status}` },
        });
        return;
      }

      // Update round to resolved state
      const updatedRound = await roundService.forceResolve(roundId, body.decision, body.resolvedBy, body.reason);

      res.json({
        success: true,
        data: {
          id: updatedRound.id,
          agentDid: updatedRound.agentDid,
          status: updatedRound.status,
          finalDecision: updatedRound.finalDecision,
          completedAt: updatedRound.completedAt,
          resolvedBy: body.resolvedBy,
          createdAt: updatedRound.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/rounds/:roundId/tally
  router.post('/:roundId/tally', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const round = await consensusService.tallyVotes(req.params.roundId);

      res.json({
        success: true,
        data: {
          roundId: round.id,
          status: round.status,
          finalDecision: round.finalDecision,
          approvalWeight: Number(round.approvalWeight),
          rejectionWeight: Number(round.rejectionWeight),
          totalWeight: Number(round.totalWeight),
          threshold: Number(round.threshold),
          completedAt: round.completedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default router;
