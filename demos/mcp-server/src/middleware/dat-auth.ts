// ============================================================================
// DAT Authentication Middleware
// Validates X-DAT-Agent-DID header, verifies agent exists in Identity Service,
// fetches trust score from Reputation Service
// ============================================================================

import { Request, Response, NextFunction } from 'express';

const IDENTITY_URL = process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001';
const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';

export interface DATContext {
  agentDid: string;
  agentName?: string;
  verificationStatus: string;
  trustScore: number;
  totalInteractions: number;
}

// Extend Express Request
declare global {
  namespace Express {
    interface Request {
      datContext?: DATContext;
    }
  }
}

export async function datAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const agentDid = req.headers['x-dat-agent-did'] as string;

  if (!agentDid) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing X-DAT-Agent-DID header. All MCP tool calls require DAT authentication.',
    });
    return;
  }

  // Validate DID format
  if (!agentDid.startsWith('did:dat:')) {
    res.status(400).json({
      error: 'Bad Request',
      message: 'Invalid DID format. Expected: did:dat:<network>:<type>_<id>',
    });
    return;
  }

  try {
    // 1. Verify agent exists in Identity Service
    const identityRes = await fetch(`${IDENTITY_URL}/api/v1/agents/${encodeURIComponent(agentDid)}`);

    if (!identityRes.ok) {
      res.status(403).json({
        error: 'Forbidden',
        message: `Agent not found in DAT Identity Service: ${agentDid}`,
      });
      return;
    }

    const identityData = await identityRes.json() as any;
    const agent = identityData.data || identityData;

    // Check agent is enabled
    if (agent.status === 'disabled') {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Agent is disabled',
      });
      return;
    }

    // 2. Fetch trust score from Reputation Service
    let trustScore = 0;
    let totalInteractions = 0;

    try {
      const repRes = await fetch(`${REPUTATION_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`);
      if (repRes.ok) {
        const repData = await repRes.json() as any;
        trustScore = Number(repData.trustScore ?? repData.data?.trustScore ?? 0);
        totalInteractions = Number(repData.totalInteractions ?? repData.data?.totalInteractions ?? 0);
      }
    } catch {
      // Reputation service unavailable — default to 0
    }

    // 3. Build DAT context and attach to request
    req.datContext = {
      agentDid,
      agentName: agent.name || agent.agentCard?.name,
      verificationStatus: agent.verificationStatus || 'pending',
      trustScore,
      totalInteractions,
    };

    next();
  } catch (error: any) {
    res.status(502).json({
      error: 'Bad Gateway',
      message: `Failed to verify agent identity: ${error.message}`,
    });
  }
}
