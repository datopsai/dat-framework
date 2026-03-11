// ============================================================================
// A2A Protocol Routes
// Agent-to-Agent Communication Gateway
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import { checkAuthorization } from '../middleware/identity';
import { logger } from '../index';

const router = Router();
// After identity decomposition, agents live in agent-registry (port 3015), not identity-service
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';
const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';

// ============================================================================
// A2A Message Sending
// ============================================================================

router.post('/v1/message', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { to, type, content, taskId } = req.body;
    const messageId = uuidv4();

    // Check authorization for messaging
    const authResult = await checkAuthorization(req, 'message', `a2a_message_${type}`);

    if (!authResult.allowed) {
      res.status(403).json({
        success: false,
        error: {
          code: 'AUTHORIZATION_DENIED',
          message: authResult.reason || 'Not authorized to send message',
        },
      });
      return;
    }

    // Resolve target agent
    let targetAgent: any;
    try {
      const targetResponse = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/${to}`);
      targetAgent = targetResponse.data.data;
    } catch (error) {
      res.status(404).json({
        success: false,
        error: {
          code: 'TARGET_NOT_FOUND',
          message: 'Target agent not found',
        },
      });
      return;
    }

    // Get target endpoint
    const targetEndpoint = targetAgent.agentCard?.endpoints?.primary;

    if (!targetEndpoint) {
      res.status(400).json({
        success: false,
        error: {
          code: 'NO_ENDPOINT',
          message: 'Target agent has no message endpoint',
        },
      });
      return;
    }

    // Build A2A message with DAT identity
    const a2aMessage = {
      messageId,
      from: req.datContext?.agentDid,
      to,
      type,
      content,
      taskId,
      timestamp: new Date().toISOString(),
      dat: {
        verified: true,
        fromHumanDid: req.datContext?.humanDid,
        bindingId: req.datContext?.bindingId,
        trustScore: req.datContext?.trustScore,
        verificationLevel: req.datContext?.verificationLevel,
      },
    };

    // Forward to target agent
    const response = await axios.post(`${targetEndpoint}/a2a/receive`, a2aMessage, {
      headers: {
        'Content-Type': 'application/json',
        'X-DAT-Agent-DID': req.datContext?.agentDid || '',
        'X-DAT-Message-ID': messageId,
      },
      timeout: 30000,
    });

    logger.info('A2A message sent', {
      messageId,
      from: req.datContext?.agentDid,
      to,
      type,
    });

    res.json({
      success: true,
      data: {
        messageId,
        status: 'delivered',
        response: response.data,
      },
    });
  } catch (error: any) {
    logger.error('A2A message error:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'MESSAGE_FAILED',
        message: error.message || 'Failed to send message',
      },
    });
  }
});

// ============================================================================
// A2A Task Initiation
// ============================================================================

router.post('/v1/tasks', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { targetAgent, task, context } = req.body;
    const taskId = uuidv4();

    // A2A task delegation relies on identity verification (already done by verifyIdentity middleware)
    // plus a minimum trust score check. OPA authorization service doesn't know about A2A actions.
    // NOTE: datContext.trustScore comes from agent-registry which is stale (set at registration).
    // Fetch live trust score from reputation service for the gate check.
    const MIN_A2A_TRUST = 30;
    let agentTrust = req.datContext?.trustScore ?? 0;
    if (req.datContext?.agentDid) {
      try {
        const repRes = await axios.get(
          `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(req.datContext.agentDid)}`,
          { timeout: 3000 },
        );
        const repData = repRes.data?.data || repRes.data;
        if (repData?.trustScore !== undefined) {
          agentTrust = parseFloat(repData.trustScore);
        }
      } catch { /* use datContext.trustScore as fallback */ }
    }
    if (!req.datContext?.agentDid || agentTrust < MIN_A2A_TRUST) {
      res.status(403).json({
        success: false,
        error: {
          code: 'INSUFFICIENT_TRUST',
          message: `Agent trust score (${agentTrust}) below minimum for A2A delegation (${MIN_A2A_TRUST})`,
        },
      });
      return;
    }

    // Get target agent info
    let target: any;
    try {
      const targetResponse = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/${targetAgent}`);
      target = targetResponse.data.data;
    } catch (error) {
      res.status(404).json({
        success: false,
        error: { code: 'TARGET_NOT_FOUND', message: 'Target agent not found' },
      });
      return;
    }

    // Build A2A task body — flatten for the receiving agent's /a2a/tasks/receive handler
    // The receiver reads { goal, effectiveTrust, delegationDepth, ... } at top level
    const a2aBody = {
      goal: task.goal,
      effectiveTrust: task.effectiveTrust || context?.effectiveTrust,
      delegationDepth: task.delegationDepth,
      taskChainId: task.taskChainId,
      parentTaskId: task.parentTaskId,
      delegatorDid: context?.delegatorDid || req.datContext?.agentDid,
      createdBy: req.datContext?.agentDid || 'delegation',
    };

    // Forward to target — agent's registered endpoint path includes /a2a/tasks/receive
    const targetEndpoint = target.agentCard?.endpoints?.primary;
    const response = await axios.post(`${targetEndpoint}/a2a/tasks/receive`, a2aBody, {
      headers: {
        'Content-Type': 'application/json',
        'X-DAT-Agent-DID': req.datContext?.agentDid || '',
      },
      timeout: 60000,
    });

    logger.info('A2A task initiated', {
      taskId,
      initiator: req.datContext?.agentDid,
      target: targetAgent,
    });

    // Return the ACTUAL child task ID from the target agent's response,
    // not the gateway-generated taskId. The delegating agent uses this ID
    // for status polling, so it MUST match the real task in the target agent's database.
    const childTaskId = response.data?.data?.taskId || taskId;

    res.json({
      success: true,
      data: {
        taskId: childTaskId,
        gatewayTaskId: taskId,
        status: 'initiated',
        response: response.data,
      },
    });
  } catch (error: any) {
    next(error);
  }
});

// ============================================================================
// A2A Task Status Polling Proxy
// Used by delegating agents to poll child task status on remote agents
// ============================================================================

router.get('/v1/tasks/:taskId/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { taskId } = req.params;
    const targetDid = req.query.targetDid as string;

    if (!targetDid) {
      res.status(400).json({
        success: false,
        error: { code: 'MISSING_TARGET', message: 'targetDid query parameter is required' },
      });
      return;
    }

    // Look up target agent to get its endpoint
    let target: any;
    try {
      const targetResponse = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/${targetDid}`);
      target = targetResponse.data.data;
    } catch (error) {
      res.status(404).json({
        success: false,
        error: { code: 'TARGET_NOT_FOUND', message: 'Target agent not found' },
      });
      return;
    }

    const targetEndpoint = target.agentCard?.endpoints?.primary;
    if (!targetEndpoint) {
      res.status(400).json({
        success: false,
        error: { code: 'NO_ENDPOINT', message: 'Target agent has no endpoint' },
      });
      return;
    }

    // Proxy the status poll to the target agent
    const response = await axios.get(`${targetEndpoint}/a2a/tasks/${taskId}/status`, {
      headers: {
        'X-DAT-Agent-DID': req.datContext?.agentDid || (req.headers['x-dat-agent-did'] as string) || '',
      },
      timeout: 10000,
    });

    res.json(response.data);
  } catch (error: any) {
    logger.error('A2A task status proxy error', { error: error.message, taskId: req.params.taskId });
    next(error);
  }
});

// ============================================================================
// A2A Agent Discovery
// ============================================================================

router.get('/v1/agents', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { capability, protocol } = req.query;

    // Query agents from agent-registry public discovery endpoint
    const response = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/discover`, {
      params: {
        limit: 100,
      },
    });

    // Filter by capability if specified
    let agents = response.data.data.agents;

    if (capability) {
      const cap = String(capability).toLowerCase();
      agents = agents.filter((agent: any) => {
        const caps = agent.agentCard?.capabilities;
        if (!caps) return false;
        // Check actions (e.g. "tool_call", "network_access")
        const matchAction = caps.actions?.some((a: any) =>
          a.name?.toLowerCase() === cap || a.name?.toLowerCase().includes(cap)
        );
        // Check dataAccess (e.g. "web", "email", "browser", "delegation")
        const matchData = caps.dataAccess?.some((d: string) =>
          d.toLowerCase() === cap || d.toLowerCase().includes(cap)
        );
        // Check protocols (e.g. "a2a/v1", "mcp/v1")
        const matchProtocol = caps.protocols?.some((p: string) =>
          p.toLowerCase().includes(cap)
        );
        return matchAction || matchData || matchProtocol;
      });
    }

    if (protocol) {
      agents = agents.filter((agent: any) =>
        agent.agentCard?.capabilities?.protocols?.includes(protocol)
      );
    }

    // Enrich with real trust scores from reputation service
    // agent-registry trustScore is stale (set at registration); reputation has live scores
    const enrichedAgents = await Promise.all(
      agents.map(async (agent: any) => {
        let trustScore = parseFloat(agent.trustScore) || 0;
        try {
          const repRes = await axios.get(
            `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agent.did)}`,
            { timeout: 3000 },
          );
          // Reputation endpoint returns { trustScore, ... } directly (no wrapper)
          const repData = repRes.data?.data || repRes.data;
          if (repData?.trustScore !== undefined) {
            trustScore = parseFloat(repData.trustScore);
          }
        } catch { /* use agent-registry score as fallback */ }

        return {
          did: agent.did,
          name: agent.name,
          description: agent.description,
          capabilities: agent.agentCard?.capabilities,
          endpoints: agent.agentCard?.endpoints,
          trustScore,
          verified: agent.verificationStatus === 'verified',
          organizationDid: agent.providerOrgDid,
        };
      }),
    );

    res.json({
      success: true,
      data: {
        agents: enrichedAgents,
      },
    });
  } catch (error: any) {
    next(error);
  }
});

// ============================================================================
// Marketplace Discovery (Phase 3A)
// ============================================================================

/**
 * GET /a2a/v1/marketplace — Browse marketplace with trust enrichment
 * Proxies to agent-registry /api/v1/agents/marketplace, enriches with live trust scores
 */
router.get('/v1/marketplace', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Proxy all query params to agent-registry
    const response = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/marketplace`, {
      params: req.query,
      timeout: 5000,
    });

    const data = response.data?.data;
    if (!data?.agents) {
      return res.json(response.data);
    }

    // Enrich with live trust scores from reputation service (same pattern as /v1/agents)
    const enrichedAgents = await Promise.all(
      data.agents.map(async (agent: any) => {
        let trustScore = agent.trustScore || 0;
        try {
          const repRes = await axios.get(
            `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agent.did)}`,
            { timeout: 3000 },
          );
          const repData = repRes.data?.data || repRes.data;
          if (repData?.trustScore !== undefined) {
            trustScore = parseFloat(repData.trustScore);
          }
        } catch { /* use agent-registry score as fallback */ }

        return {
          ...agent,
          trustScore,
          sandboxLevel: trustScore >= 70 ? 'OPEN' : trustScore >= 30 ? 'ADAPTIVE' : 'STRICT',
        };
      }),
    );

    // Apply min_trust filter with live scores (agent-registry only approximates)
    const minTrust = parseFloat(req.query.min_trust as string) || 0;
    const filtered = minTrust > 0
      ? enrichedAgents.filter((a: any) => a.trustScore >= minTrust)
      : enrichedAgents;

    // Sort by trust score descending (default) with live scores
    const sort = (req.query.sort as string) || 'trust_desc';
    if (sort === 'trust_desc') {
      filtered.sort((a: any, b: any) => b.trustScore - a.trustScore);
    }

    res.json({
      success: true,
      data: {
        agents: filtered,
        total: data.total,
        limit: data.limit,
        offset: data.offset,
      },
    });
  } catch (error: any) {
    next(error);
  }
});

/**
 * GET /a2a/v1/marketplace/:did — Get agent marketplace profile with trust enrichment
 */
router.get('/v1/marketplace/:did', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { did } = req.params;

    const response = await axios.get(
      `${AGENT_REGISTRY_URL}/api/v1/agents/marketplace/${encodeURIComponent(did)}`,
      { timeout: 5000 },
    );

    const profileData = response.data?.data;
    if (!profileData) {
      return res.json(response.data);
    }

    // Enrich with live trust score
    let trustScore = profileData.trustScore || 0;
    try {
      const repRes = await axios.get(
        `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(did)}`,
        { timeout: 3000 },
      );
      const repData = repRes.data?.data || repRes.data;
      if (repData?.trustScore !== undefined) {
        trustScore = parseFloat(repData.trustScore);
      }
    } catch { /* use stored score as fallback */ }

    res.json({
      success: true,
      data: {
        ...profileData,
        trustScore,
        sandboxLevel: trustScore >= 70 ? 'OPEN' : trustScore >= 30 ? 'ADAPTIVE' : 'STRICT',
      },
    });
  } catch (error: any) {
    if (error.response?.status === 404) {
      return res.status(404).json({
        success: false,
        error: 'Agent marketplace profile not found',
      });
    }
    next(error);
  }
});

// ============================================================================
// A2A Agent Card Retrieval
// ============================================================================

router.get('/v1/agents/:did/card', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { did } = req.params;

    const response = await axios.get(`${AGENT_REGISTRY_URL}/api/v1/agents/${did}/card`);

    res.json({
      success: true,
      data: response.data.data,
    });
  } catch (error: any) {
    next(error);
  }
});

export { router as a2aRoutes };
