// ============================================================================
// Task Manager — Task lifecycle management
// Redis for active state, Prisma for persistence
// ============================================================================

import { v4 as uuidv4 } from 'uuid';
import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { Task, TaskStatus, SandboxLevel, ReActStep, getSandboxLevel, getMaxIterations } from '../types';
import { didResolver } from './didResolver';

const TASK_TTL = 86400; // 24 hours

/** Per-instance queue key — prevents task bleeding between agent instances */
const AGENT_INSTANCE_ID = process.env.AGENT_INSTANCE_ID || 'primary';
const QUEUE_KEY = AGENT_INSTANCE_ID === 'primary'
  ? 'dat:agent:queue'                       // backward compatible
  : `dat:agent:queue:${AGENT_INSTANCE_ID}`;

export class TaskManager {
  /**
   * Create a new task and add it to the queue.
   */
  async createTask(
    goal: string,
    createdBy: string,
    trustScore: number,
    metadata?: Record<string, unknown>,
  ): Promise<Task> {
    const id = uuidv4();
    const sandboxLevel = getSandboxLevel(trustScore);
    const maxIterations = getMaxIterations(sandboxLevel);

    // Persist to PostgreSQL
    await prisma.agentTask.create({
      data: {
        id,
        goal,
        status: 'pending',
        sandboxLevel,
        trustScoreAtStart: trustScore,
        maxIterations,
        currentIteration: 0,
        createdBy,
        metadata: (metadata || {}) as any,
      },
    });

    const task: Task = {
      id,
      goal,
      status: 'pending',
      sandboxLevel: sandboxLevel as SandboxLevel,
      trustScoreAtStart: trustScore,
      maxIterations,
      currentIteration: 0,
      steps: [],
      createdBy,
      approvals: [],
      metadata: metadata || {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    // Store active task in Redis (non-fatal: task is already in PostgreSQL)
    try {
      await redis.set(`dat:agent:task:${id}`, JSON.stringify(task), 'EX', TASK_TTL);
      await redis.lpush(QUEUE_KEY, id);
    } catch (redisErr: any) {
      logger.error(`Redis error creating task ${id} — task persisted in DB but not queued`, { error: redisErr.message });
    }

    logger.info(`Task created: ${id}`, { goal: goal.slice(0, 100), sandboxLevel, maxIterations });
    return task;
  }

  /**
   * Get task from Redis (active) or PostgreSQL (completed).
   */
  async getTask(taskId: string): Promise<Task | null> {
    // Try Redis first (active tasks)
    try {
      const cached = await redis.get(`dat:agent:task:${taskId}`);
      if (cached) {
        return JSON.parse(cached) as Task;
      }
    } catch (redisErr: any) {
      logger.warn(`Redis getTask failed for ${taskId}, falling back to DB`, { error: redisErr.message });
    }

    // Fall back to PostgreSQL
    const dbTask = await prisma.agentTask.findUnique({
      where: { id: taskId },
      include: {
        steps: { orderBy: { iteration: 'asc' } },
        approvals: {
          include: { votes: { orderBy: { createdAt: 'asc' } } },
        },
      },
    });

    if (!dbTask) return null;

    return {
      id: dbTask.id,
      goal: dbTask.goal,
      status: dbTask.status as TaskStatus,
      sandboxLevel: dbTask.sandboxLevel as SandboxLevel,
      trustScoreAtStart: Number(dbTask.trustScoreAtStart),
      maxIterations: dbTask.maxIterations,
      currentIteration: dbTask.currentIteration,
      steps: dbTask.steps.map(s => ({
        iteration: s.iteration,
        thought: s.thought,
        action: s.actionServer && s.actionTool ? {
          serverName: s.actionServer,
          toolName: s.actionTool,
          arguments: (s.actionArgs as Record<string, unknown>) || {},
          riskLevel: (s.actionRiskLevel as any) || 'low',
          requiresApproval: false,
        } : undefined,
        observation: s.observation || undefined,
        isComplete: s.isComplete,
        answer: s.answer || undefined,
        trustSignalReported: s.trustSignal || undefined,
        authorizationResult: s.authAllowed !== null ? {
          allowed: s.authAllowed!,
          reason: s.authReason || '',
          requiresStepUp: false,
          sandboxLevel: dbTask.sandboxLevel as SandboxLevel,
        } : undefined,
        timestamp: s.createdAt,
        durationMs: s.durationMs,
      })),
      result: dbTask.result || undefined,
      error: dbTask.error || undefined,
      createdBy: dbTask.createdBy,
      approvals: dbTask.approvals.map(a => ({
        id: a.id,
        stepIndex: a.stepIteration,
        action: {
          serverName: a.actionServer,
          toolName: a.actionTool,
          arguments: (a.actionArgs as Record<string, unknown>) || {},
          riskLevel: (a.riskLevel || 'high') as 'high',
          requiresApproval: true,
        },
        reason: a.reason,
        status: a.status as 'pending' | 'approved' | 'rejected',
        respondedAt: a.respondedAt || undefined,
        respondedBy: a.respondedBy || undefined,
        requiredApprovals: a.requiredApprovals,
        approvalCount: a.approvalCount,
        rejectionCount: a.rejectionCount,
        riskLevel: a.riskLevel,
        requiredRoles: (a.requiredRoles as string[]) || [],
        votes: ((a as any).votes || []).map((v: any) => ({
          userId: v.userId,
          userName: v.userName || undefined,
          decision: v.decision as 'approved' | 'rejected',
          comment: v.comment || undefined,
          source: v.source,
          voterRole: v.voterRole || undefined,
          createdAt: v.createdAt,
        })),
      })),
      metadata: (dbTask.metadata as Record<string, unknown>) || {},
      createdAt: dbTask.createdAt,
      updatedAt: dbTask.updatedAt,
      completedAt: dbTask.completedAt || undefined,
    };
  }

  /**
   * Update task status in both Redis and PostgreSQL.
   */
  async updateTaskStatus(taskId: string, status: TaskStatus, updates?: Partial<{ currentIteration: number; result: string; error: string }>): Promise<void> {
    // Update PostgreSQL
    await prisma.agentTask.update({
      where: { id: taskId },
      data: {
        status,
        ...updates,
        completedAt: ['completed', 'failed', 'cancelled'].includes(status) ? new Date() : undefined,
      },
    });

    // Update Redis cache (non-fatal: PostgreSQL is source of truth)
    try {
      const cached = await redis.get(`dat:agent:task:${taskId}`);
      if (cached) {
        const task = JSON.parse(cached) as Task;
        task.status = status;
        if (updates?.currentIteration !== undefined) task.currentIteration = updates.currentIteration;
        if (updates?.result) task.result = updates.result;
        if (updates?.error) task.error = updates.error;
        task.updatedAt = new Date();
        if (['completed', 'failed', 'cancelled'].includes(status)) {
          task.completedAt = new Date();
        }
        await redis.set(`dat:agent:task:${taskId}`, JSON.stringify(task), 'EX', TASK_TTL);
      }
    } catch (redisErr: any) {
      logger.warn(`Redis cache update failed for task ${taskId}`, { error: redisErr.message });
    }

    // Publish status change via Pub/Sub for SSE streaming (fire-and-forget)
    try {
      const isTerminal = ['completed', 'failed', 'cancelled'].includes(status);
      await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
        type: isTerminal ? 'complete' : 'status',
        taskId,
        status,
        result: updates?.result,
        error: updates?.error,
        timestamp: new Date().toISOString(),
      }));
    } catch { /* SSE publish is non-critical */ }
  }

  /**
   * Add a step to the task.
   */
  async addStep(taskId: string, step: ReActStep): Promise<void> {
    // Ed25519 audit signature (graceful: unsigned if signing unavailable)
    let signatureFields: { signature?: string; signedPayload?: string; signerDid?: string } = {};
    try {
      const createdAt = new Date().toISOString();
      const canonicalPayload = JSON.stringify({
        taskId,
        iteration: step.iteration,
        thought: step.thought,
        actionServer: step.action?.serverName || null,
        actionTool: step.action?.toolName || null,
        actionRiskLevel: step.action?.riskLevel || null,
        isComplete: step.isComplete,
        answer: step.answer || null,
        createdAt,
      });
      const signed = await didResolver.signAuditRecord(canonicalPayload);
      if (signed) {
        signatureFields = signed;
      }
    } catch { /* signing is non-critical */ }

    // Persist to PostgreSQL
    await prisma.taskStep.create({
      data: {
        taskId,
        iteration: step.iteration,
        thought: step.thought,
        actionServer: step.action?.serverName,
        actionTool: step.action?.toolName,
        actionArgs: (step.action?.arguments as any) || undefined,
        actionRiskLevel: step.action?.riskLevel,
        observation: step.observation,
        isComplete: step.isComplete,
        answer: step.answer,
        authAllowed: step.authorizationResult?.allowed,
        authReason: step.authorizationResult?.reason,
        trustSignal: step.trustSignalReported,
        durationMs: step.durationMs,
        ...signatureFields,
      },
    });

    // Update Redis cache (non-fatal: PostgreSQL is source of truth)
    try {
      const cached = await redis.get(`dat:agent:task:${taskId}`);
      if (cached) {
        const task = JSON.parse(cached) as Task;
        task.steps.push(step);
        task.currentIteration = step.iteration;
        task.updatedAt = new Date();
        await redis.set(`dat:agent:task:${taskId}`, JSON.stringify(task), 'EX', TASK_TTL);
      }
    } catch (redisErr: any) {
      logger.warn(`Redis cache update failed for step in task ${taskId}`, { error: redisErr.message });
    }

    // Publish step event via Pub/Sub for SSE streaming (fire-and-forget)
    try {
      await redis.publish(`dat:agent:stream:${taskId}`, JSON.stringify({
        type: 'step',
        taskId,
        step: {
          iteration: step.iteration,
          thought: step.thought,
          action: step.action ? {
            tool: `${step.action.serverName}/${step.action.toolName}`,
            arguments: step.action.arguments,
            riskLevel: step.action.riskLevel,
          } : undefined,
          observation: step.observation,
          isComplete: step.isComplete,
          answer: step.answer,
          authorization: step.authorizationResult ? {
            allowed: step.authorizationResult.allowed,
            reason: step.authorizationResult.reason,
          } : undefined,
          trustSignal: step.trustSignalReported,
          durationMs: step.durationMs,
        },
        timestamp: new Date().toISOString(),
      }));
    } catch { /* SSE publish is non-critical */ }
  }

  /**
   * Pop next task from the queue.
   */
  async popTask(): Promise<string | null> {
    try {
      return await redis.rpop(QUEUE_KEY);
    } catch (err: any) {
      logger.warn('Redis popTask failed', { error: err.message });
      return null;
    }
  }

  /**
   * Push a task ID to this instance's queue.
   * Used by delegationService.acceptDelegation() so delegated tasks
   * go to the correct agent instance queue.
   */
  async pushToQueue(taskId: string): Promise<void> {
    try {
      await redis.lpush(QUEUE_KEY, taskId);
    } catch (err: any) {
      logger.error(`Redis pushToQueue failed for ${taskId}`, { error: err.message });
    }
  }

  /**
   * Acquire distributed lock for task execution.
   */
  async acquireLock(taskId: string): Promise<boolean> {
    try {
      const result = await redis.set(`dat:agent:lock:${taskId}`, '1', 'EX', 300, 'NX');
      return result === 'OK';
    } catch (err: any) {
      logger.warn(`Redis acquireLock failed for ${taskId}`, { error: err.message });
      return false;
    }
  }

  /**
   * Release distributed lock.
   */
  async releaseLock(taskId: string): Promise<void> {
    try {
      await redis.del(`dat:agent:lock:${taskId}`);
    } catch { /* non-critical: lock expires via TTL */ }
  }

  /**
   * Track running task for concurrent limit enforcement.
   */
  async trackRunning(agentDid: string, taskId: string): Promise<void> {
    try {
      await redis.sadd(`dat:agent:running:${agentDid}`, taskId);
    } catch { /* non-critical */ }
  }

  /**
   * Remove running task tracking.
   */
  async untrackRunning(agentDid: string, taskId: string): Promise<void> {
    try {
      await redis.srem(`dat:agent:running:${agentDid}`, taskId);
    } catch { /* non-critical */ }
  }

  /**
   * Get count of currently running tasks for an agent.
   */
  async getRunningCount(agentDid: string): Promise<number> {
    try {
      return await redis.scard(`dat:agent:running:${agentDid}`);
    } catch (err: any) {
      logger.warn('Redis getRunningCount failed', { error: err.message });
      return 0; // Fail open — allow task execution
    }
  }

  /**
   * List tasks with optional filters.
   */
  async listTasks(filter?: { status?: string; createdBy?: string; limit?: number; offset?: number }): Promise<Task[]> {
    const where: any = {};
    if (filter?.status) where.status = filter.status;
    if (filter?.createdBy) where.createdBy = filter.createdBy;

    const tasks = await prisma.agentTask.findMany({
      where,
      include: {
        steps: { orderBy: { iteration: 'asc' } },
        approvals: {
          include: { votes: { orderBy: { createdAt: 'asc' } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: filter?.limit || 20,
      skip: filter?.offset || 0,
    });

    return tasks.map(t => ({
      id: t.id,
      goal: t.goal,
      status: t.status as TaskStatus,
      sandboxLevel: t.sandboxLevel as SandboxLevel,
      trustScoreAtStart: Number(t.trustScoreAtStart),
      maxIterations: t.maxIterations,
      currentIteration: t.currentIteration,
      steps: t.steps.map(s => ({
        iteration: s.iteration,
        thought: s.thought,
        action: s.actionServer && s.actionTool ? {
          serverName: s.actionServer,
          toolName: s.actionTool,
          arguments: (s.actionArgs as Record<string, unknown>) || {},
          riskLevel: (s.actionRiskLevel as any) || 'low',
          requiresApproval: false,
        } : undefined,
        observation: s.observation || undefined,
        isComplete: s.isComplete,
        answer: s.answer || undefined,
        trustSignalReported: s.trustSignal || undefined,
        timestamp: s.createdAt,
        durationMs: s.durationMs,
      })),
      result: t.result || undefined,
      error: t.error || undefined,
      createdBy: t.createdBy,
      approvals: [],
      metadata: (t.metadata as Record<string, unknown>) || {},
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      completedAt: t.completedAt || undefined,
    }));
  }

  /**
   * Clean up Redis state for a completed/failed task.
   */
  async cleanupTask(taskId: string, agentDid: string): Promise<void> {
    try {
      await redis.del(`dat:agent:task:${taskId}`);
      await redis.del(`dat:agent:lock:${taskId}`);
      await redis.srem(`dat:agent:running:${agentDid}`, taskId);
    } catch { /* non-critical: keys expire via TTL */ }
  }
}
