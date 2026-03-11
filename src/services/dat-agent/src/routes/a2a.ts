// ============================================================================
// A2A Receiver Routes — Accept delegated tasks, poll status, agent card
// Mounted at /api/v1/agent/a2a
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { DelegationService } from '../services/delegationService';
import { NegotiationService } from '../services/negotiationService';
import { DATFrameworkAgent } from '../services/datAgentIdentity';
import { didResolver } from '../services/didResolver';
import { ToolRegistry } from '../services/toolRegistry';
import {
  MAX_DELEGATION_DEPTH,
  MIN_DELEGATEE_TRUST,
  getSandboxLevel,
} from '../types';

const router = Router();

let delegationService: DelegationService;
let toolRegistry: ToolRegistry;
let negotiationService: NegotiationService;

export function setA2ADeps(ds: DelegationService, tr: ToolRegistry, ns?: NegotiationService): void {
  delegationService = ds;
  toolRegistry = tr;
  if (ns) negotiationService = ns;
}

// ============================================================================
// GET /card — Agent Card (public)
// Returns this agent's capabilities and delegation acceptance info
// ============================================================================

router.get('/card', async (_req: Request, res: Response, _next: NextFunction) => {
  try {
    const agent = DATFrameworkAgent.getInstance();
    const trustScore = await agent.getCachedTrustScore();
    const sandboxLevel = getSandboxLevel(trustScore);

    // Build capabilities list from tool registry
    const servers = toolRegistry.getServerNames();
    const capabilities = servers.flatMap(s =>
      toolRegistry.getServerTools(s).map(t => `${s}/${t.name}`)
    );

    res.json({
      success: true,
      data: {
        did: agent.getDID(),
        name: agent.getAgentName(),
        description: agent.getAgentDescription(),
        version: '1.0.0',
        capabilities,
        trustScore,
        sandboxLevel,
        acceptsDelegation: trustScore >= MIN_DELEGATEE_TRUST,
        maxDelegationDepth: MAX_DELEGATION_DEPTH,
        protocols: ['a2a', 'mcp'],
        endpoints: {
          tasks: '/api/v1/agent/a2a/tasks/receive',
          status: '/api/v1/agent/a2a/tasks/:taskId/status',
          card: '/api/v1/agent/a2a/card',
        },
      },
    });
  } catch (error: any) {
    logger.error('Agent card error', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to generate agent card' });
  }
});

// ============================================================================
// POST /tasks/receive — Accept incoming delegated task
// Called by delegating agent (same-service or external via gateway)
// ============================================================================

router.post('/tasks/receive', async (req: Request, res: Response, _next: NextFunction) => {
  try {
    const delegatorDid = req.headers['x-dat-agent-did'] as string || req.body.delegatorDid;
    const {
      goal,
      effectiveTrust,
      delegationDepth,
      taskChainId,
      parentTaskId,
      createdBy,
    } = req.body;

    // Validate required fields
    if (!goal || effectiveTrust === undefined || !delegatorDid) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Missing required fields: goal, effectiveTrust, delegatorDid',
        },
      });
      return;
    }

    // Verify delegator's Ed25519 signature if provided (backward-compatible)
    const signature = req.headers['x-dat-signature'] as string;
    const timestamp = req.headers['x-dat-timestamp'] as string;
    const nonce = req.headers['x-dat-nonce'] as string;

    if (signature && timestamp && nonce) {
      const isValid = await didResolver.verifyRequestSignature(
        delegatorDid,
        req.body,
        signature,
        parseInt(timestamp, 10),
        nonce,
      );

      if (!isValid) {
        logger.warn('A2A delegation rejected: invalid delegator signature', { delegatorDid });
        res.status(401).json({
          success: false,
          error: {
            code: 'INVALID_SIGNATURE',
            message: 'Delegator signature verification failed',
          },
        });
        return;
      }

      logger.info('A2A delegation signature verified', { delegatorDid });
    } else {
      // No signature provided — check if this is a fleet-internal request
      // Fleet-internal agents (same Docker network, same org) are allowed without signature
      // for backward compatibility. External agents MUST provide Ed25519 signatures.
      const isFleetInternal = req.headers['x-dat-fleet-internal'] === 'true';
      if (!isFleetInternal) {
        logger.warn('A2A delegation rejected: Ed25519 signature required for external delegation', { delegatorDid });
        res.status(401).json({
          success: false,
          error: {
            code: 'SIGNATURE_REQUIRED',
            message: 'Ed25519 signature required for external delegation',
          },
        });
        return;
      }
    }

    // Validate delegation depth
    if (delegationDepth && delegationDepth > MAX_DELEGATION_DEPTH) {
      res.status(400).json({
        success: false,
        error: {
          code: 'DEPTH_EXCEEDED',
          message: `Delegation depth ${delegationDepth} exceeds maximum ${MAX_DELEGATION_DEPTH}`,
        },
      });
      return;
    }

    // Validate own trust
    const agent = DATFrameworkAgent.getInstance();
    const ownTrust = await agent.getCachedTrustScore();
    if (ownTrust < MIN_DELEGATEE_TRUST) {
      res.status(403).json({
        success: false,
        error: {
          code: 'INSUFFICIENT_TRUST',
          message: `Agent trust (${ownTrust}) below minimum for delegation (${MIN_DELEGATEE_TRUST})`,
        },
      });
      return;
    }

    // Accept the delegation
    const result = await delegationService.acceptDelegation(
      delegatorDid,
      goal,
      Number(effectiveTrust),
      Number(delegationDepth) || 1,
      taskChainId || '',
      parentTaskId || '',
      createdBy || 'delegation',
    );

    logger.info('Delegation received and accepted', {
      taskId: result.taskId,
      fromDid: delegatorDid,
      effectiveTrust,
      depth: delegationDepth,
    });

    res.json({
      success: true,
      data: {
        taskId: result.taskId,
        status: 'accepted',
        acceptedAt: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    logger.error('Accept delegation error', { error: error.message });
    res.status(500).json({
      success: false,
      error: {
        code: 'DELEGATION_FAILED',
        message: error.message || 'Failed to accept delegation',
      },
    });
  }
});

// ============================================================================
// GET /tasks/:taskId/status — Poll delegated task status
// Called by delegating agent to check progress
// ============================================================================

router.get('/tasks/:taskId/status', async (req: Request, res: Response, _next: NextFunction) => {
  try {
    const { taskId } = req.params;

    // Read from database
    const task = await prisma.agentTask.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        status: true,
        result: true,
        error: true,
        currentIteration: true,
        maxIterations: true,
        sandboxLevel: true,
        trustScoreAtStart: true,
        delegationDepth: true,
        createdAt: true,
        updatedAt: true,
        completedAt: true,
      },
    });

    if (!task) {
      res.status(404).json({
        success: false,
        error: { code: 'TASK_NOT_FOUND', message: 'Delegated task not found' },
      });
      return;
    }

    res.json({
      success: true,
      data: {
        taskId: task.id,
        status: task.status,
        result: task.result,
        error: task.error,
        stepsUsed: task.currentIteration,
        maxIterations: task.maxIterations,
        sandboxLevel: task.sandboxLevel,
        effectiveTrust: Number(task.trustScoreAtStart),
        delegationDepth: task.delegationDepth,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        completedAt: task.completedAt,
      },
    });
  } catch (error: any) {
    logger.error('Task status poll error', { error: error.message });
    res.status(500).json({
      success: false,
      error: { code: 'STATUS_FAILED', message: 'Failed to fetch task status' },
    });
  }
});

// ============================================================================
// GET /delegations/:taskChainId — Get delegation chain
// Returns all delegation records in a chain
// ============================================================================

router.get('/delegations/:taskChainId', async (req: Request, res: Response, _next: NextFunction) => {
  try {
    const { taskChainId } = req.params;

    const chain = await delegationService.getDelegationChain(taskChainId);

    res.json({
      success: true,
      data: {
        taskChainId,
        delegations: chain.map(d => ({
          id: d.id,
          parentTaskId: d.parentTaskId,
          childTaskId: d.childTaskId,
          delegatorDid: d.delegatorDid,
          delegateeDid: d.delegateeDid,
          goal: d.goal,
          delegatorTrust: Number(d.delegatorTrust),
          delegateeTrust: d.delegateeTrust ? Number(d.delegateeTrust) : null,
          effectiveTrust: d.effectiveTrust ? Number(d.effectiveTrust) : null,
          status: d.status,
          delegationDepth: d.delegationDepth,
          createdAt: d.createdAt,
          completedAt: d.completedAt,
        })),
      },
    });
  } catch (error: any) {
    logger.error('Delegation chain error', { error: error.message });
    res.status(500).json({
      success: false,
      error: { code: 'CHAIN_FAILED', message: 'Failed to fetch delegation chain' },
    });
  }
});

// ============================================================================
// POST /negotiate — Receive negotiation request from external agent (Phase 3B)
// ============================================================================

router.post('/negotiate', async (req: Request, res: Response, _next: NextFunction) => {
  try {
    if (!negotiationService) {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Negotiation service not initialized' },
      });
      return;
    }

    const initiatorDid = req.headers['x-dat-agent-did'] as string || req.body.initiatorDid;
    const { serviceType, request: serviceRequest, initiatorTrust } = req.body;

    if (!initiatorDid || !serviceType || !serviceRequest) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Missing required fields: initiatorDid, serviceType, request',
        },
      });
      return;
    }

    // Verify signature if provided (backward-compatible)
    const signature = req.headers['x-dat-signature'] as string;
    const timestamp = req.headers['x-dat-timestamp'] as string;
    const nonce = req.headers['x-dat-nonce'] as string;

    if (signature && timestamp && nonce) {
      const isValid = await didResolver.verifyRequestSignature(
        initiatorDid,
        req.body,
        signature,
        parseInt(timestamp, 10),
        nonce,
      );

      if (!isValid) {
        logger.warn('A2A negotiation rejected: invalid signature', { initiatorDid });
        res.status(401).json({
          success: false,
          error: { code: 'INVALID_SIGNATURE', message: 'Signature verification failed' },
        });
        return;
      }
    }

    const session = await negotiationService.handleIncomingNegotiation({
      initiatorDid,
      serviceType,
      request: serviceRequest,
      initiatorTrust: Number(initiatorTrust) || 50,
    });

    logger.info('A2A negotiation received', {
      negotiationId: session.id,
      initiatorDid,
      serviceType,
    });

    res.json({
      success: true,
      data: {
        negotiationId: session.id,
        status: session.status,
        offer: session.currentOffer,
        expiresAt: session.expiresAt,
      },
    });
  } catch (error: any) {
    logger.error('A2A negotiation error', { error: error.message });
    res.status(500).json({
      success: false,
      error: { code: 'NEGOTIATION_FAILED', message: error.message || 'Negotiation failed' },
    });
  }
});

// ============================================================================
// GET /negotiate/:negotiationId — Poll negotiation status (Phase 3B)
// ============================================================================

router.get('/negotiate/:negotiationId', async (req: Request, res: Response, _next: NextFunction) => {
  try {
    if (!negotiationService) {
      res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Negotiation service not initialized' },
      });
      return;
    }

    const { negotiationId } = req.params;

    const session = await negotiationService.checkNegotiation(negotiationId);

    if (!session) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Negotiation session not found' },
      });
      return;
    }

    res.json({
      success: true,
      data: session,
    });
  } catch (error: any) {
    logger.error('A2A negotiation status error', { error: error.message });
    res.status(500).json({
      success: false,
      error: { code: 'STATUS_FAILED', message: 'Failed to fetch negotiation status' },
    });
  }
});

export { router as a2aRoutes };
