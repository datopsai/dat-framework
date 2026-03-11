// ============================================================================
// WebSocket Streaming — Bidirectional real-time task updates
// Upgrade from SSE: clients can subscribe, cancel, approve/reject via WS
// Falls back to SSE on older clients (no WS changes required for SSE)
// ============================================================================

import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'http';
import type { IncomingMessage } from 'http';
import { createHash } from 'crypto';
import { redis, createSubscriber } from '../lib/redis';
import { logger } from '../index';
import type { Orchestrator } from '../services/orchestrator';

const SESSION_KEY_PREFIX = 'session:';
const WS_PATH = '/api/v1/agent/ws';
const HEARTBEAT_INTERVAL_MS = 30000;
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Auth Context
// ============================================================================

interface WsAuth {
  userId: string;
  role: string;
  isAdmin: boolean;
  organizationDid?: string;
  approvalRoles: string[];
}

/**
 * Authenticate the WebSocket upgrade request by reading the session cookie.
 * Mirrors requireAuthWithUser() from middleware/auth.ts.
 */
async function authenticateUpgrade(request: IncomingMessage): Promise<WsAuth | null> {
  // Method 1: X-Admin-Secret header
  if (ADMIN_SECRET) {
    const provided = request.headers['x-admin-secret'] as string;
    if (provided && provided === ADMIN_SECRET) {
      return { userId: '__admin__', role: 'admin', isAdmin: true, approvalRoles: [] };
    }
  }

  // Method 2: Cookie-based session
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return null;

  const match = cookieHeader.split(';').find(c => c.trim().startsWith('dat_api_key='));
  if (!match) return null;

  const apiKey = decodeURIComponent(match.split('=')[1].trim());
  if (!apiKey || !apiKey.startsWith('dat_')) return null;

  try {
    const keyHash = createHash('sha256').update(apiKey).digest('hex');
    const raw = await redis.get(`${SESSION_KEY_PREFIX}${keyHash}`);
    if (!raw) return null;

    const session = JSON.parse(raw);
    if (session.expiresAt && new Date(session.expiresAt) > new Date()) {
      return {
        userId: session.userId,
        role: session.role,
        isAdmin: session.role === 'admin',
        organizationDid: session.organizationDid,
        approvalRoles: session.approvalRoles || [],
      };
    }
  } catch (err: any) {
    logger.warn('WebSocket auth error', { error: err.message });
  }

  return null;
}

// ============================================================================
// Client Message Types
// ============================================================================

interface WsSubscribe { type: 'subscribe'; taskId: string }
interface WsUnsubscribe { type: 'unsubscribe'; taskId: string }
interface WsCancel { type: 'cancel'; taskId: string }
interface WsApprove { type: 'approve'; taskId: string; approvalId: string; comment?: string }
interface WsReject { type: 'reject'; taskId: string; approvalId: string; comment?: string }
interface WsPing { type: 'ping' }

type WsClientMessage = WsSubscribe | WsUnsubscribe | WsCancel | WsApprove | WsReject | WsPing;

// ============================================================================
// Setup WebSocket Server
// ============================================================================

let orchestratorRef: Orchestrator | null = null;

export function setWsOrchestrator(orch: Orchestrator): void {
  orchestratorRef = orch;
}

export function setupWebSocket(server: Server): void {
  const wss = new WebSocketServer({ noServer: true });

  // Handle HTTP upgrade requests for WebSocket
  server.on('upgrade', async (request: IncomingMessage, socket, head) => {
    const url = new URL(request.url || '', `http://${request.headers.host}`);
    if (!url.pathname.startsWith(WS_PATH)) {
      socket.destroy();
      return;
    }

    // Authenticate the upgrade request
    const auth = await authenticateUpgrade(request);
    if (!auth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, auth);
    });
  });

  // Handle new WebSocket connections
  wss.on('connection', (ws: WebSocket, _request: IncomingMessage, auth: WsAuth) => {
    // Per-connection state: taskId → Redis subscriber
    const subscriptions = new Map<string, any>();
    let heartbeatInterval: ReturnType<typeof setInterval>;

    logger.info('WebSocket connected', { userId: auth.userId, role: auth.role });

    // Server heartbeat every 30s
    heartbeatInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        sendJson(ws, { type: 'heartbeat', timestamp: Date.now() });
      }
    }, HEARTBEAT_INTERVAL_MS);

    // Handle incoming client messages
    ws.on('message', async (raw: Buffer) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        sendJson(ws, { type: 'error', message: 'Invalid JSON' });
        return;
      }

      switch (msg.type) {
        case 'subscribe':
          await handleSubscribe(ws, auth, msg.taskId, subscriptions);
          break;

        case 'unsubscribe':
          await handleUnsubscribe(msg.taskId, subscriptions);
          sendJson(ws, { type: 'unsubscribed', taskId: msg.taskId });
          break;

        case 'cancel':
          await handleCancel(ws, auth, msg.taskId);
          break;

        case 'approve':
          await handleApprovalResponse(ws, auth, msg.taskId, msg.approvalId, 'approved', msg.comment);
          break;

        case 'reject':
          await handleApprovalResponse(ws, auth, msg.taskId, msg.approvalId, 'rejected', msg.comment);
          break;

        case 'ping':
          sendJson(ws, { type: 'pong', timestamp: Date.now() });
          break;

        default:
          sendJson(ws, { type: 'error', message: `Unknown message type: ${(msg as any).type}` });
      }
    });

    // Cleanup on close
    ws.on('close', () => {
      logger.info('WebSocket disconnected', { userId: auth.userId });
      clearInterval(heartbeatInterval);
      for (const [taskId, sub] of subscriptions) {
        try { sub.unsubscribe(`dat:agent:stream:${taskId}`); } catch { /* ignore */ }
        try { sub.disconnect(); } catch { /* ignore */ }
      }
      subscriptions.clear();
    });

    ws.on('error', (err: Error) => {
      logger.warn('WebSocket error', { userId: auth.userId, error: err.message });
    });
  });

  logger.info('WebSocket server initialized', { path: WS_PATH });
}

// ============================================================================
// Message Handlers
// ============================================================================

/**
 * Subscribe to a task's Redis Pub/Sub channel and forward events over WebSocket.
 */
async function handleSubscribe(
  ws: WebSocket,
  auth: WsAuth,
  taskId: string,
  subscriptions: Map<string, any>,
): Promise<void> {
  if (!orchestratorRef) {
    sendJson(ws, { type: 'error', message: 'Orchestrator not ready' });
    return;
  }

  // Already subscribed?
  if (subscriptions.has(taskId)) {
    sendJson(ws, { type: 'error', message: `Already subscribed to task ${taskId}` });
    return;
  }

  const taskManager = orchestratorRef.getTaskManager();
  const task = await taskManager.getTask(taskId);
  if (!task) {
    sendJson(ws, { type: 'error', message: 'Task not found', taskId });
    return;
  }

  // Ownership check: non-admin users can only subscribe to their own tasks
  if (!auth.isAdmin && task.createdBy !== auth.userId) {
    sendJson(ws, { type: 'error', message: 'Task not found', taskId });
    return;
  }

  // Send current task state as init event (catch-up for late joiners)
  sendJson(ws, {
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
  });

  // If task is already terminal, send complete event and don't subscribe
  if (['completed', 'failed', 'cancelled'].includes(task.status)) {
    sendJson(ws, {
      type: 'complete',
      taskId,
      status: task.status,
      result: task.result,
      error: task.error,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // Create dedicated Redis subscriber for this task
  const subscriber = createSubscriber();
  const channel = `dat:agent:stream:${taskId}`;

  subscriber.subscribe(channel, (err: Error | null) => {
    if (err) {
      logger.error(`WS subscribe error for task ${taskId}`, { error: err.message });
      sendJson(ws, { type: 'error', message: 'Failed to subscribe to task stream' });
      return;
    }
  });

  subscriber.on('message', (ch: string, message: string) => {
    if (ch !== channel || ws.readyState !== WebSocket.OPEN) return;
    try {
      // Forward the event as-is (same format as SSE)
      ws.send(message);

      // Auto-unsubscribe on terminal events
      const event = JSON.parse(message);
      if (event.type === 'complete' || (event.type === 'status' && ['completed', 'failed', 'cancelled'].includes(event.status))) {
        setTimeout(() => {
          try { subscriber.unsubscribe(channel); } catch { /* ignore */ }
          try { subscriber.disconnect(); } catch { /* ignore */ }
          subscriptions.delete(taskId);
        }, 100);
      }
    } catch { /* ignore */ }
  });

  subscriber.on('error', (err: Error) => {
    logger.warn(`WS task subscriber error for ${taskId}`, { error: err.message });
  });

  subscriptions.set(taskId, subscriber);
  sendJson(ws, { type: 'subscribed', taskId });
}

/**
 * Unsubscribe from a task's Redis Pub/Sub channel.
 */
async function handleUnsubscribe(
  taskId: string,
  subscriptions: Map<string, any>,
): Promise<void> {
  const sub = subscriptions.get(taskId);
  if (sub) {
    try { sub.unsubscribe(`dat:agent:stream:${taskId}`); } catch { /* ignore */ }
    try { sub.disconnect(); } catch { /* ignore */ }
    subscriptions.delete(taskId);
  }
}

/**
 * Cancel a task via WebSocket (mirrors PUT /:taskId/cancel logic).
 */
async function handleCancel(
  ws: WebSocket,
  auth: WsAuth,
  taskId: string,
): Promise<void> {
  if (!orchestratorRef) {
    sendJson(ws, { type: 'error', message: 'Orchestrator not ready' });
    return;
  }

  // Viewers cannot cancel
  if (auth.role === 'viewer') {
    sendJson(ws, { type: 'error', message: 'Viewers cannot cancel tasks' });
    return;
  }

  const taskManager = orchestratorRef.getTaskManager();
  const task = await taskManager.getTask(taskId);
  if (!task) {
    sendJson(ws, { type: 'error', message: 'Task not found', taskId });
    return;
  }

  // Ownership check
  if (!auth.isAdmin && task.createdBy !== auth.userId) {
    sendJson(ws, { type: 'error', message: 'Task not found', taskId });
    return;
  }

  if (!['pending', 'running', 'waiting_approval'].includes(task.status)) {
    sendJson(ws, { type: 'error', message: `Cannot cancel task in ${task.status} status`, taskId });
    return;
  }

  await taskManager.updateTaskStatus(taskId, 'cancelled');
  sendJson(ws, { type: 'cancelled', taskId });
}

/**
 * Approve or reject an HITL action via WebSocket.
 * Mirrors POST /:taskId/approvals/:approvalId/respond logic.
 */
async function handleApprovalResponse(
  ws: WebSocket,
  auth: WsAuth,
  taskId: string,
  approvalId: string,
  decision: 'approved' | 'rejected',
  comment?: string,
): Promise<void> {
  if (!orchestratorRef) {
    sendJson(ws, { type: 'error', message: 'Orchestrator not ready' });
    return;
  }

  const taskManager = orchestratorRef.getTaskManager();
  const task = await taskManager.getTask(taskId);
  if (!task) {
    sendJson(ws, { type: 'error', message: 'Task not found', taskId });
    return;
  }

  // Ownership check
  if (!auth.isAdmin && task.createdBy !== auth.userId) {
    sendJson(ws, { type: 'error', message: 'Task not found', taskId });
    return;
  }

  // Import prisma lazily to avoid circular deps
  const { prisma } = await import('../lib/prisma');

  const approval = await prisma.taskApproval.findUnique({ where: { id: approvalId } });
  if (!approval || approval.taskId !== taskId) {
    sendJson(ws, { type: 'error', message: 'Approval not found', taskId, approvalId });
    return;
  }

  if (approval.status !== 'pending') {
    sendJson(ws, { type: 'error', message: `Approval already ${approval.status}`, taskId, approvalId });
    return;
  }

  // Role validation for required roles
  const approvalRequiredRoles = (approval.requiredRoles as string[]) || [];
  let voterRole: string | null = null;

  if (approvalRequiredRoles.length > 0) {
    const voterApprovalRoles: string[] = auth.approvalRoles || [];

    if (auth.userId === '__admin__') {
      const existingVotes = await prisma.approvalVote.findMany({
        where: { approvalId, decision: 'approved' },
        select: { voterRole: true },
      });
      const filledRoles = new Set(existingVotes.map((v: any) => v.voterRole).filter(Boolean));
      voterRole = approvalRequiredRoles.find(r => !filledRoles.has(r)) || null;
    } else {
      voterRole = voterApprovalRoles.find(r => approvalRequiredRoles.includes(r)) || null;
      if (!voterRole) {
        sendJson(ws, {
          type: 'error',
          message: `Requires role: ${approvalRequiredRoles.join(', ')}`,
          taskId,
          approvalId,
        });
        return;
      }
    }
  }

  // Create vote
  try {
    await prisma.approvalVote.create({
      data: {
        approvalId,
        userId: auth.userId,
        decision,
        comment: comment || undefined,
        source: 'websocket',
        voterRole,
      },
    });
  } catch (err: any) {
    if (err.code === 'P2002') {
      sendJson(ws, { type: 'error', message: 'Already voted', taskId, approvalId });
      return;
    }
    throw err;
  }

  // Increment counter
  const counterField = decision === 'approved' ? 'approvalCount' : 'rejectionCount';
  const updated = await prisma.taskApproval.update({
    where: { id: approvalId },
    data: { [counterField]: { increment: 1 } },
  });

  // Check resolution
  let resolved = false;
  let finalStatus: 'approved' | 'rejected' | 'pending' = 'pending';

  if (updated.rejectionCount >= 1) {
    resolved = true;
    finalStatus = 'rejected';
  } else if (auth.userId === '__admin__' && decision === 'approved') {
    resolved = true;
    finalStatus = 'approved';
  } else if (updated.approvalCount >= updated.requiredApprovals) {
    const { checkRoleResolution } = await import('../services/approvalPolicyService');
    const allVotes = await prisma.approvalVote.findMany({
      where: { approvalId },
      select: { decision: true, voterRole: true },
    });
    if (checkRoleResolution(approvalRequiredRoles, allVotes)) {
      resolved = true;
      finalStatus = 'approved';
    }
  }

  if (resolved) {
    await prisma.taskApproval.update({
      where: { id: approvalId },
      data: { status: finalStatus, respondedAt: new Date(), respondedBy: auth.userId },
    });
  }

  // Publish to Redis for orchestrator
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
  } catch { /* non-critical */ }

  // Publish SSE event for other listeners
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
      decision,
      timestamp: new Date().toISOString(),
    }));
  } catch { /* non-critical */ }

  sendJson(ws, {
    type: 'approval_response',
    taskId,
    approvalId,
    decision,
    resolved,
    status: resolved ? finalStatus : 'pending',
    approvalCount: updated.approvalCount,
    requiredApprovals: updated.requiredApprovals,
  });
}

// ============================================================================
// Utility
// ============================================================================

function sendJson(ws: WebSocket, data: any): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}
