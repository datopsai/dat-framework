// ============================================================================
// Shadow Agent Discovery Routes
// Admin-authenticated endpoints for managing detected shadow agents
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { logger } from '../index';
import {
  getShadowAgents,
  getShadowProfile,
  blockShadowAgent,
  clearShadowAgent,
} from '../middleware/shadowDetector';

const router = Router();

const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL;

// ============================================================================
// Admin Auth Middleware
// ============================================================================

function verifyAdmin(req: Request, res: Response, next: NextFunction) {
  const adminSecret = req.get('X-Admin-Secret');
  if (!REPUTATION_ADMIN_SECRET || adminSecret !== REPUTATION_ADMIN_SECRET) {
    res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Valid X-Admin-Secret header required' },
    });
    return;
  }
  next();
}

// ============================================================================
// Root -- Integration Status & Discovery
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'shadow_agent_discovery',
    version: '1.0.0',
    status: 'active',
    description: 'Detects and tracks unregistered agents interacting with the platform',
    endpoints: {
      list: 'GET /gateway/shadow/agents',
      detail: 'GET /gateway/shadow/agents/:did',
      block: 'POST /gateway/shadow/agents/:did/block',
      register: 'POST /gateway/shadow/agents/:did/register',
      dismiss: 'DELETE /gateway/shadow/agents/:did',
    },
    documentation: 'https://www.datops.ai/docs/security/shadow-agent-discovery',
  });
});

// ============================================================================
// GET /agents -- List All Shadow Agents (admin)
// ============================================================================

router.get('/agents', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const agents = await getShadowAgents();

    res.json({
      success: true,
      data: {
        totalCount: agents.length,
        blockedCount: agents.filter((a) => a.fingerprint.blockedAt !== null).length,
        highRiskCount: agents.filter((a) => a.riskScore >= 70).length,
        agents,
      },
    });
  } catch (err: any) {
    logger.error('Failed to list shadow agents', { error: err.message });
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to retrieve shadow agents' },
    });
  }
});

// ============================================================================
// GET /agents/:did -- Detailed Shadow Profile (admin)
// ============================================================================

router.get('/agents/:did', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { did } = req.params;
    const profile = await getShadowProfile(did);

    if (!profile) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Shadow agent not found' },
      });
      return;
    }

    res.json({
      success: true,
      data: profile,
    });
  } catch (err: any) {
    logger.error('Failed to get shadow profile', { did: req.params.did, error: err.message });
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to retrieve shadow profile' },
    });
  }
});

// ============================================================================
// POST /agents/:did/block -- Block a Shadow Agent (admin)
// ============================================================================

router.post('/agents/:did/block', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { did } = req.params;
    const profile = await getShadowProfile(did);

    if (!profile) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Shadow agent not found' },
      });
      return;
    }

    if (profile.fingerprint.blockedAt) {
      res.status(409).json({
        success: false,
        error: { code: 'ALREADY_BLOCKED', message: 'Shadow agent is already blocked' },
      });
      return;
    }

    await blockShadowAgent(did);

    // Forward to SIEM (fire-and-forget)
    forwardSiemEvent(did, 'shadow_agent_blocked', 7, {
      riskScore: profile.riskScore,
      sightingCount: profile.fingerprint.sightingCount,
      uniqueIPs: profile.fingerprint.uniqueIPs,
      reason: req.body?.reason || 'Admin action',
    });

    logger.info('Shadow agent blocked via admin action', { did, riskScore: profile.riskScore });

    res.json({
      success: true,
      data: {
        did,
        blocked: true,
        blockedAt: new Date().toISOString(),
        riskScore: profile.riskScore,
      },
    });
  } catch (err: any) {
    logger.error('Failed to block shadow agent', { did: req.params.did, error: err.message });
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to block shadow agent' },
    });
  }
});

// ============================================================================
// POST /agents/:did/register -- Force-Register in Agent-Registry (admin)
// Creates a stub agent with verificationStatus: 'shadow_discovered', trustScore: 0
// ============================================================================

router.post('/agents/:did/register', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { did } = req.params;
    const profile = await getShadowProfile(did);

    if (!profile) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Shadow agent not found' },
      });
      return;
    }

    // Register stub agent in agent-registry
    const response = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': REPUTATION_ADMIN_SECRET || '',
      },
      body: JSON.stringify({
        did: did,
        name: `Shadow Agent ${did.slice(-8)}`,
        description: 'Auto-discovered shadow agent',
        version: '0.0.0',
        providerOrgDid: process.env.DAT_ORG_DID || '',
        verificationStatus: 'shadow_discovered',
        capabilities: { actions: [], dataAccess: [], protocols: [] },
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      logger.error('Failed to register shadow agent in agent-registry', {
        did,
        status: response.status,
        body: errorBody,
      });
      res.status(response.status === 409 ? 409 : 502).json({
        success: false,
        error: {
          code: response.status === 409 ? 'ALREADY_REGISTERED' : 'REGISTRY_ERROR',
          message: response.status === 409
            ? 'Agent already registered in registry'
            : 'Failed to register agent in agent-registry',
        },
      });
      return;
    }

    // Clean up shadow data after successful registration
    await clearShadowAgent(did);

    // Forward to SIEM (fire-and-forget)
    forwardSiemEvent(did, 'shadow_agent_registered', 4, {
      riskScore: profile.riskScore,
      sightingCount: profile.fingerprint.sightingCount,
      uniqueIPs: profile.fingerprint.uniqueIPs,
      registeredAs: 'shadow_discovered',
    });

    logger.info('Shadow agent force-registered', { did, riskScore: profile.riskScore });

    res.json({
      success: true,
      data: {
        did,
        registered: true,
        verificationStatus: 'shadow_discovered',
        shadowDataCleared: true,
      },
    });
  } catch (err: any) {
    logger.error('Failed to register shadow agent', { did: req.params.did, error: err.message });
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to register shadow agent' },
    });
  }
});

// ============================================================================
// DELETE /agents/:did -- Dismiss / Clear Shadow Agent Data (admin)
// ============================================================================

router.delete('/agents/:did', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { did } = req.params;
    const profile = await getShadowProfile(did);

    if (!profile) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Shadow agent not found' },
      });
      return;
    }

    await clearShadowAgent(did);

    logger.info('Shadow agent data dismissed', { did });

    res.json({
      success: true,
      data: {
        did,
        cleared: true,
      },
    });
  } catch (err: any) {
    logger.error('Failed to clear shadow agent', { did: req.params.did, error: err.message });
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to clear shadow agent data' },
    });
  }
});

// ============================================================================
// SIEM Forwarding Helper
// ============================================================================

function forwardSiemEvent(
  agentDid: string,
  eventType: string,
  severity: number,
  data: Record<string, any>
): void {
  if (!ORG_WEBHOOK_URL) return;

  fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': REPUTATION_ADMIN_SECRET || '',
    },
    body: JSON.stringify({
      eventCategory: 'shadow_agent',
      eventType,
      agentDid,
      severity,
      data,
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {});
}

export { router as shadowRoutes };
