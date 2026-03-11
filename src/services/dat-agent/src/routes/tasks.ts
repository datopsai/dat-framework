// ============================================================================
// Task Routes — Task CRUD endpoints + approval response
// Mounted at /api/v1/agent/tasks
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { TaskManager } from '../services/taskManager';
import { Orchestrator } from '../services/orchestrator';
import { createSubscriber, redis } from '../lib/redis';
import { requireAuthWithUser } from '../middleware/auth';
import { prisma, Prisma } from '../lib/prisma';
import * as approvalPolicyService from '../services/approvalPolicyService';
import { generateApprovalProof, resolveZkApprovalPolicy } from '../services/zkApprovalService';

const router = Router();

// Validation schemas
const createTaskSchema = z.object({
  goal: z.string().min(1).max(10000)
    .refine(val => !/(\\x[0-9a-f]{2}){20,}/i.test(val), { message: 'Goal contains suspicious hex-encoded content' })
    .refine(val => !/(\\u[0-9a-f]{4}){10,}/i.test(val), { message: 'Goal contains suspicious unicode-escaped content' }),
  createdBy: z.string().optional(), // Ignored — auto-set from session
  metadata: z.record(z.unknown()).optional(),
});

const listTasksSchema = z.object({
  status: z.string().optional(),
  createdBy: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const approvalResponseSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  comment: z.string().max(1000).optional(),
});

// Lazy reference to orchestrator (set during route mounting)
let orchestrator: Orchestrator | null = null;

export function setOrchestrator(orch: Orchestrator): void {
  orchestrator = orch;
}

/**
 * POST / — Create a new task (authenticated users, createdBy auto-set from session)
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Viewers cannot create tasks — require member or admin role
    if (auth.role === 'viewer') {
      res.status(403).json({ success: false, error: 'Members and admins can create tasks. Viewers have read-only access.' });
      return;
    }

    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { goal, metadata } = parsed.data;

    if (!orchestrator) {
      res.status(503).json({ success: false, error: 'Orchestrator not ready' });
      return;
    }

    const taskManager = orchestrator.getTaskManager();
    const { trustScore } = await orchestrator.getTrustGate().getCurrentSandboxLevel();

    // Include org context in metadata for BYOK LLM resolution
    const taskMetadata = {
      ...(metadata || {}),
      organizationDid: auth.organizationDid || (metadata as any)?.organizationDid,
    };

    // Admin-secret callers (service-to-service, e.g. Telegram gateway) can override createdBy
    const createdBy = auth.isAdmin && parsed.data.createdBy ? parsed.data.createdBy : auth.userId;
    const task = await taskManager.createTask(goal, createdBy, trustScore, taskMetadata);

    res.status(201).json({
      success: true,
      data: {
        id: task.id,
        status: task.status,
        sandboxLevel: task.sandboxLevel,
        maxIterations: task.maxIterations,
        trustScoreAtStart: task.trustScoreAtStart,
        createdAt: task.createdAt,
      },
    });
  } catch (error: any) {
    logger.error('Create task error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to create task' });
  }
});

/**
 * GET / — List tasks (scoped to current user; admins see all)
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const parsed = listTasksSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid query parameters',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    if (!orchestrator) {
      res.status(503).json({ success: false, error: 'Orchestrator not ready' });
      return;
    }

    const taskManager = orchestrator.getTaskManager();

    // Non-admin users can only see their own tasks
    const filter = { ...parsed.data };
    if (!auth.isAdmin) {
      filter.createdBy = auth.userId;
    }

    const tasks = await taskManager.listTasks(filter);

    res.json({
      success: true,
      data: tasks.map(t => ({
        id: t.id,
        goal: t.goal.slice(0, 200),
        status: t.status,
        sandboxLevel: t.sandboxLevel,
        trustScoreAtStart: t.trustScoreAtStart,
        maxIterations: t.maxIterations,
        currentIteration: t.currentIteration,
        stepCount: t.steps.length,
        result: t.result?.slice(0, 500),
        error: t.error?.slice(0, 500),
        createdBy: t.createdBy,
        createdAt: t.createdAt,
        completedAt: t.completedAt,
      })),
      total: tasks.length,
    });
  } catch (error: any) {
    logger.error('List tasks error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to list tasks' });
  }
});

/**
 * GET /:taskId/stream — SSE stream for real-time task updates (with ownership check)
 */
router.get('/:taskId/stream', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!orchestrator) {
      res.status(503).json({ success: false, error: 'Orchestrator not ready' });
      return;
    }

    const taskId = req.params.taskId;
    const taskManager = orchestrator.getTaskManager();

    // Verify task exists
    const task = await taskManager.getTask(taskId);
    if (!task) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    // Ownership check: non-admin users can only stream their own tasks
    if (!auth.isAdmin && task.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // nginx directive
    res.flushHeaders();

    // Send current task state as initial event (catch-up for late joiners)
    const initialData = {
      type: 'init',
      taskId: task.id,
      status: task.status,
      goal: task.goal,
      sandboxLevel: task.sandboxLevel,
      trustScoreAtStart: task.trustScoreAtStart,
      maxIterations: task.maxIterations,
      currentIteration: task.currentIteration,
      steps: task.steps.map(s => ({
        iteration: s.iteration,
        thought: s.thought,
        action: s.action ? {
          tool: `${s.action.serverName}/${s.action.toolName}`,
          arguments: s.action.arguments,
          riskLevel: s.action.riskLevel,
          requiresApproval: s.action.requiresApproval,
        } : undefined,
        observation: s.observation,
        isComplete: s.isComplete,
        answer: s.answer,
        authorization: s.authorizationResult ? {
          allowed: s.authorizationResult.allowed,
          reason: s.authorizationResult.reason,
        } : undefined,
        trustSignal: s.trustSignalReported,
        durationMs: s.durationMs,
      })),
      result: task.result,
      error: task.error,
      timestamp: new Date().toISOString(),
    };
    res.write(`data: ${JSON.stringify(initialData)}\n\n`);

    // If task is already terminal, close the stream
    if (['completed', 'failed', 'cancelled'].includes(task.status)) {
      res.write(`data: ${JSON.stringify({ type: 'complete', taskId, status: task.status, result: task.result, error: task.error, timestamp: new Date().toISOString() })}\n\n`);
      res.end();
      return;
    }

    // Create a dedicated subscriber for this SSE connection
    const subscriber = createSubscriber();
    const channel = `dat:agent:stream:${taskId}`;
    let streamClosed = false;

    const cleanupStream = () => {
      if (streamClosed) return;
      streamClosed = true;
      clearInterval(heartbeat);
      try { subscriber.unsubscribe(channel); } catch { /* ignore */ }
      try { subscriber.disconnect(); } catch { /* ignore */ }
      try { res.end(); } catch { /* ignore */ }
    };

    // Handle subscriber connection errors gracefully
    subscriber.on('error', (err: Error) => {
      logger.warn(`SSE subscriber error for task ${taskId}`, { error: err.message });
      // Don't close stream — ioredis will reconnect automatically
    });

    subscriber.subscribe(channel, (err: Error | null) => {
      if (err) {
        logger.error(`SSE subscribe error for task ${taskId}`, { error: err.message });
        cleanupStream();
        return;
      }
    });

    subscriber.on('message', (ch: string, message: string) => {
      if (ch !== channel || streamClosed) return;
      try {
        res.write(`data: ${message}\n\n`);
      } catch {
        cleanupStream();
        return;
      }

      // Close stream on terminal events
      try {
        const event = JSON.parse(message);
        if (event.type === 'complete' || (event.type === 'status' && ['completed', 'failed', 'cancelled'].includes(event.status))) {
          setTimeout(() => cleanupStream(), 100);
        }
      } catch (e) {
        // ignore parse errors
      }
    });

    // Heartbeat to keep connection alive (every 30s)
    const heartbeat = setInterval(() => {
      if (streamClosed) { clearInterval(heartbeat); return; }
      try { res.write(`:heartbeat\n\n`); } catch { cleanupStream(); }
    }, 30000);

    // Client disconnect cleanup
    req.on('close', () => cleanupStream());

  } catch (error: any) {
    logger.error('SSE stream error', { error: error.message });
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: 'Failed to create stream' });
    } else {
      res.end();
    }
  }
});

/**
 * GET /approvals — List approval requests across all tasks
 * Admin sees all; non-admin sees only approvals for their own tasks.
 * Query params: status (pending|approved|rejected|all), limit, offset
 */
router.get('/approvals', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const status = String(req.query.status || 'pending');
    const limit = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10) || 50, 1), 100);
    const offset = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);

    // Build where clause
    const where: any = {};
    if (status !== 'all') {
      where.status = status;
    }
    // Non-admin: only see approvals for their own tasks
    if (!auth.isAdmin) {
      where.task = { createdBy: auth.userId };
    }

    const [approvals, total, pendingCount] = await Promise.all([
      prisma.taskApproval.findMany({
        where,
        include: {
          task: {
            select: {
              id: true,
              goal: true,
              status: true,
              createdBy: true,
              createdAt: true,
            },
          },
          votes: {
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.taskApproval.count({ where }),
      prisma.taskApproval.count({
        where: {
          status: 'pending',
          ...(auth.isAdmin ? {} : { task: { createdBy: auth.userId } }),
        },
      }),
    ]);

    // Count approved/rejected in last 24h for stat cards + avg response time
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const userFilter = auth.isAdmin ? {} : { task: { createdBy: auth.userId } };
    const [approvedToday, rejectedToday] = await Promise.all([
      prisma.taskApproval.count({
        where: { status: 'approved', respondedAt: { gte: oneDayAgo }, ...userFilter },
      }),
      prisma.taskApproval.count({
        where: { status: 'rejected', respondedAt: { gte: oneDayAgo }, ...userFilter },
      }),
    ]);

    // Compute average response time for resolved approvals in last 24h
    let avgResponseTimeMs: number | null = null;
    try {
      const avgResult: any[] = await prisma.$queryRawUnsafe(
        `SELECT AVG(EXTRACT(EPOCH FROM ("responded_at" - "created_at")) * 1000) as avg_ms
         FROM task_approvals
         WHERE status IN ('approved', 'rejected')
           AND responded_at >= $1`,
        oneDayAgo
      );
      if (avgResult && avgResult[0] && avgResult[0].avg_ms != null) {
        avgResponseTimeMs = Math.round(Number(avgResult[0].avg_ms));
      }
    } catch (avgErr: any) {
      logger.warn('Failed to compute avg response time', { error: avgErr.message });
    }

    res.json({
      success: true,
      data: {
        approvals,
        total,
        pendingCount,
        approvedToday,
        rejectedToday,
        avgResponseTimeMs,
      },
    });
  } catch (error: any) {
    logger.error('List approvals error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to list approvals' });
  }
});

/**
 * POST /:taskId/approvals/:approvalId/respond — Vote on an approval request (multi-sig)
 * Each user gets one vote per approval. Resolution: any rejection → rejected, approvalCount >= required → approved.
 */
router.post('/:taskId/approvals/:approvalId/respond', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    const parsed = approvalResponseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request. Must include status: "approved" or "rejected"',
      });
      return;
    }

    if (!orchestrator) {
      res.status(503).json({ success: false, error: 'Orchestrator not ready' });
      return;
    }

    const { taskId, approvalId } = req.params;
    const taskManager = orchestrator.getTaskManager();

    // Verify task exists and user has access
    const task = await taskManager.getTask(taskId);
    if (!task) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    if (!auth.isAdmin && task.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    // Verify approval exists and is pending
    const approval = await prisma.taskApproval.findUnique({ where: { id: approvalId } });
    if (!approval || approval.taskId !== taskId) {
      res.status(404).json({ success: false, error: 'Approval not found' });
      return;
    }

    if (approval.status !== 'pending') {
      res.status(400).json({ success: false, error: `Approval already ${approval.status}` });
      return;
    }

    // Self-approve check: if policy disallows self-approval and voter is task creator
    const orgDid = (task.metadata as any)?.organizationDid;
    const policy = await approvalPolicyService.getPolicy(orgDid);
    if (!policy.allowSelfApprove && auth.userId === task.createdBy) {
      res.status(403).json({ success: false, error: 'Self-approval is disabled by your organization\'s policy' });
      return;
    }

    // Determine vote source (dashboard, telegram, slack)
    const source = (req.headers['x-vote-source'] as string) || 'dashboard';

    // Role-based vote validation
    const approvalRequiredRoles = (approval.requiredRoles as string[]) || [];
    let voterRole: string | null = null;

    if (approvalRequiredRoles.length > 0) {
      const voterApprovalRoles: string[] = auth.approvalRoles || [];

      if (auth.userId === '__admin__') {
        // Admin-secret callers (Telegram/Slack): fill any unfilled role slot
        const existingVotes = await prisma.approvalVote.findMany({
          where: { approvalId, decision: 'approved' },
          select: { voterRole: true },
        });
        const filledRoles = new Set(existingVotes.map(v => v.voterRole).filter(Boolean));
        voterRole = approvalRequiredRoles.find(r => !filledRoles.has(r)) || null;
      } else {
        // Match voter's approval roles against required roles
        voterRole = voterApprovalRoles.find(r => approvalRequiredRoles.includes(r)) || null;
        if (!voterRole) {
          res.status(403).json({
            success: false,
            error: `This approval requires one of these roles: ${approvalRequiredRoles.join(', ')}. You have: ${voterApprovalRoles.join(', ') || 'none'}`,
          });
          return;
        }
      }
    }

    // Create ApprovalVote — unique constraint prevents double voting
    try {
      await prisma.approvalVote.create({
        data: {
          approvalId,
          userId: auth.userId,
          userName: (auth as any).userName || undefined,
          decision: parsed.data.status,
          comment: parsed.data.comment || undefined,
          source,
          voterRole,
        },
      });
    } catch (err: any) {
      // P2002 = unique constraint violation → already voted
      if (err.code === 'P2002' || err?.code === 'P2002') {
        res.status(400).json({ success: false, error: 'You have already voted on this approval' });
        return;
      }
      throw err;
    }

    // Atomically increment the counter
    const counterField = parsed.data.status === 'approved' ? 'approvalCount' : 'rejectionCount';
    const updated = await prisma.taskApproval.update({
      where: { id: approvalId },
      data: { [counterField]: { increment: 1 } },
    });

    // Check resolution: rejection veto OR admin-secret override OR (threshold met AND roles filled)
    let resolved = false;
    let finalStatus: 'approved' | 'rejected' | 'pending' = 'pending';

    if (updated.rejectionCount >= 1) {
      // Veto semantics: any rejection immediately rejects
      resolved = true;
      finalStatus = 'rejected';
    } else if (auth.userId === '__admin__' && parsed.data.status === 'approved') {
      // Admin-secret callers (Telegram/Slack/Teams bots, CLI) are super-approvers:
      // single vote immediately resolves, bypassing count threshold and role requirements.
      // This is the correct behavior for service-to-service callers that have already
      // verified the human's intent (e.g., Telegram inline keyboard press).
      resolved = true;
      finalStatus = 'approved';
    } else if (updated.approvalCount >= updated.requiredApprovals) {
      // Count threshold met — also check role coverage
      const allVotes = await prisma.approvalVote.findMany({
        where: { approvalId },
        select: { decision: true, voterRole: true },
      });
      if (approvalPolicyService.checkRoleResolution(approvalRequiredRoles, allVotes)) {
        resolved = true;
        finalStatus = 'approved';
      }
      // else: count met but roles not all filled — stay pending
    }

    // If resolved, update TaskApproval status
    if (resolved) {
      await prisma.taskApproval.update({
        where: { id: approvalId },
        data: {
          status: finalStatus,
          respondedAt: new Date(),
          respondedBy: auth.userId,
        },
      });
    }

    // Fire-and-forget: generate ZK approval proof if org has ZK binding enabled
    if (resolved && orgDid) {
      resolveZkApprovalPolicy(orgDid).then(enabled => {
        if (enabled) {
          generateApprovalProof(taskId, approvalId, {
            actionServer: approval.actionServer || 'unknown',
            actionTool: approval.actionTool || 'unknown',
            riskLevel: approval.riskLevel || 'unknown',
            requiredApprovals: updated.requiredApprovals,
            approvalCount: updated.approvalCount,
            organizationDid: orgDid,
            voterRole: voterRole || 'member',
            decision: finalStatus as 'approved' | 'rejected',
            agentDid: (task.metadata as any)?.agentDid || 'unknown',
          }).catch(() => {});
        }
      }).catch(() => {});
    }

    // Publish to Redis Pub/Sub — orchestrator waitForApproval() listens
    try {
      await redis.publish(`dat:agent:approval:${approvalId}`, JSON.stringify({
        type: resolved ? 'resolved' : 'vote',
        status: resolved ? finalStatus : 'pending',
        approvalCount: updated.approvalCount,
        rejectionCount: updated.rejectionCount,
        requiredApprovals: updated.requiredApprovals,
        respondedBy: auth.userId,
        timestamp: new Date().toISOString(),
      }));
    } catch (err: any) {
      logger.warn('Failed to publish approval vote', { error: err.message });
    }

    // Forward approval event to SIEM (fire-and-forget)
    const orgWebhookUrl = process.env.ORG_WEBHOOK_URL;
    const siemAdminSecret = process.env.REPUTATION_ADMIN_SECRET;
    if (orgWebhookUrl && siemAdminSecret) {
      const siemOrgDid = auth.organizationDid || (task.metadata as any)?.organizationDid;
      fetch(`${orgWebhookUrl}/api/v1/siem/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': siemAdminSecret },
        body: JSON.stringify({
          orgDid: siemOrgDid,
          agentDid: (task as any).agentDid,
          eventCategory: 'approval',
          eventType: resolved ? finalStatus : 'vote',
          data: {
            taskId,
            approvalId,
            decision: parsed.data.status,
            resolved,
            approvalCount: updated.approvalCount,
            requiredApprovals: updated.requiredApprovals,
            respondedBy: auth.userId,
            tool: approval.actionTool,
          },
        }),
        signal: AbortSignal.timeout(2000),
      }).catch(() => {});
    }

    // Publish approval_vote or approval_resolved SSE event
    try {
      await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
        type: resolved ? 'approval_resolved' : 'approval_vote',
        taskId,
        approvalId,
        status: resolved ? finalStatus : 'pending',
        approvalCount: updated.approvalCount,
        rejectionCount: updated.rejectionCount,
        requiredApprovals: updated.requiredApprovals,
        respondedBy: auth.userId,
        decision: parsed.data.status,
        timestamp: new Date().toISOString(),
      }));
    } catch { /* non-critical */ }

    res.json({
      success: true,
      data: {
        approvalId,
        taskId,
        decision: parsed.data.status,
        resolved,
        status: resolved ? finalStatus : 'pending',
        approvalCount: updated.approvalCount,
        rejectionCount: updated.rejectionCount,
        requiredApprovals: updated.requiredApprovals,
      },
    });
  } catch (error: any) {
    logger.error('Approval vote error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to process approval vote' });
  }
});

/**
 * GET /:taskId — Get task with full step trace (with ownership check)
 */
router.get('/:taskId', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!orchestrator) {
      res.status(503).json({ success: false, error: 'Orchestrator not ready' });
      return;
    }

    const taskManager = orchestrator.getTaskManager();
    const task = await taskManager.getTask(req.params.taskId);

    if (!task) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    // Ownership check: non-admin users can only see their own tasks
    if (!auth.isAdmin && task.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    res.json({
      success: true,
      data: {
        id: task.id,
        goal: task.goal,
        status: task.status,
        sandboxLevel: task.sandboxLevel,
        trustScoreAtStart: task.trustScoreAtStart,
        maxIterations: task.maxIterations,
        currentIteration: task.currentIteration,
        steps: task.steps.map(s => ({
          iteration: s.iteration,
          thought: s.thought,
          action: s.action ? {
            tool: `${s.action.serverName}/${s.action.toolName}`,
            arguments: s.action.arguments,
            riskLevel: s.action.riskLevel,
            requiresApproval: s.action.requiresApproval,
          } : undefined,
          observation: s.observation,
          isComplete: s.isComplete,
          answer: s.answer,
          trustSignal: s.trustSignalReported,
          authorization: s.authorizationResult ? {
            allowed: s.authorizationResult.allowed,
            reason: s.authorizationResult.reason,
          } : undefined,
          durationMs: s.durationMs,
          timestamp: s.timestamp,
        })),
        result: task.result,
        error: task.error,
        createdBy: task.createdBy,
        metadata: task.metadata,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        completedAt: task.completedAt,
      },
    });
  } catch (error: any) {
    logger.error('Get task error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to get task' });
  }
});

/**
 * PUT /:taskId/cancel — Cancel a running or pending task (owner or admin)
 */
router.put('/:taskId/cancel', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    // Viewers cannot cancel tasks — require member or admin role
    if (auth.role === 'viewer') {
      res.status(403).json({ success: false, error: 'Members and admins can cancel tasks. Viewers have read-only access.' });
      return;
    }

    if (!orchestrator) {
      res.status(503).json({ success: false, error: 'Orchestrator not ready' });
      return;
    }

    const taskManager = orchestrator.getTaskManager();
    const task = await taskManager.getTask(req.params.taskId);

    if (!task) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    // Ownership check
    if (!auth.isAdmin && task.createdBy !== auth.userId) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }

    if (!['pending', 'running', 'waiting_approval'].includes(task.status)) {
      res.status(400).json({
        success: false,
        error: `Cannot cancel task in ${task.status} status`,
      });
      return;
    }

    await taskManager.updateTaskStatus(req.params.taskId, 'cancelled');

    res.json({
      success: true,
      data: { id: task.id, status: 'cancelled' },
    });
  } catch (error: any) {
    logger.error('Cancel task error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to cancel task' });
  }
});

export { router as taskRoutes };
