// ============================================================================
// Agent Routes — Agent identity and status endpoints
// Mounted at /api/v1/agent
// ============================================================================

import { Router, Request, Response } from 'express';
import { DATFrameworkAgent } from '../services/datAgentIdentity';
import { TrustGate } from '../services/trustGate';
import { ToolRegistry } from '../services/toolRegistry';
import { Orchestrator } from '../services/orchestrator';
import { didResolver } from '../services/didResolver';
import { requireAuth, requireAuthWithUser } from '../middleware/auth';

const router = Router();

// Lazy references (set during route mounting)
let trustGate: TrustGate | null = null;
let toolRegistry: ToolRegistry | null = null;
let orchestrator: Orchestrator | null = null;

export function setAgentDeps(tg: TrustGate, tr: ToolRegistry, orch?: Orchestrator): void {
  trustGate = tg;
  toolRegistry = tr;
  if (orch) orchestrator = orch;
}

/**
 * GET /identity — Agent DID, trust score, sandbox level, ready status (authenticated)
 */
router.get('/identity', async (_req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(_req, res);
    if (!auth) return;

    const agent = DATFrameworkAgent.getInstance();

    if (!agent.isReady()) {
      res.json({
        success: true,
        data: {
          ready: false,
          status: 'initializing',
        },
      });
      return;
    }

    const publicInfo = agent.getPublicInfo();
    const { trustScore, sandboxLevel } = trustGate
      ? await trustGate.getCurrentSandboxLevel()
      : { trustScore: publicInfo.trustScore || 0, sandboxLevel: 'STRICT' as const };

    // Resolve LLM provider info for the user's org
    const isGeminiDefault = !!process.env.GOOGLE_API_KEY;
    const defaultProvider = isGeminiDefault ? 'google' : 'anthropic';
    const defaultModel = process.env.AGENT_DEFAULT_MODEL ||
      (isGeminiDefault ? 'gemini-2.5-flash-lite' : 'claude-haiku-4-5-20251001');
    let llmProvider: { source: string; provider?: string; model?: string } = {
      source: 'platform',
      provider: defaultProvider,
      model: defaultModel,
    };
    if (auth.organizationDid && orchestrator) {
      try {
        const orgConfig = await orchestrator.resolveOrgLLMConfig(auth.organizationDid);
        if (orgConfig) {
          llmProvider = {
            source: 'byok',
            provider: orgConfig.provider,
            model: orgConfig.model,
          };
        }
      } catch { /* fall back to platform default */ }
    }

    res.json({
      success: true,
      data: {
        ready: true,
        did: publicInfo.did,
        trustScore,
        sandboxLevel,
        totalInteractions: publicInfo.totalInteractions,
        verificationStatus: publicInfo.verificationStatus,
        registeredAt: publicInfo.registeredAt,
        llmProvider,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: 'Failed to get agent identity' });
  }
});

/**
 * GET /capabilities — Available tools at current trust level (authenticated)
 */
router.get('/capabilities', async (_req: Request, res: Response) => {
  try {
    if (!(await requireAuth(_req, res))) return;

    if (!trustGate || !toolRegistry) {
      res.status(503).json({ success: false, error: 'Agent not ready' });
      return;
    }

    const { trustScore, sandboxLevel } = await trustGate.getCurrentSandboxLevel();
    const availableTools = toolRegistry.getAvailableTools(sandboxLevel);

    res.json({
      success: true,
      data: {
        trustScore,
        sandboxLevel,
        tools: availableTools.map(({ server, tool }) => ({
          name: `${server}/${tool.name}`,
          description: tool.description,
          riskLevel: tool.riskLevel,
          requiresApproval: tool.requiresApproval,
        })),
        totalTools: availableTools.length,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: 'Failed to get capabilities' });
  }
});

/**
 * GET /signing-key — Agent's Ed25519 public key for audit signature verification.
 * Public endpoint — enables external SOC2 auditors to verify TaskStep integrity.
 */
router.get('/signing-key', async (_req: Request, res: Response) => {
  try {
    const publicKeyHex = didResolver.getPublicKeyHex();
    const agentDid = didResolver.getAgentDid();

    if (!publicKeyHex || !agentDid) {
      res.status(503).json({
        success: false,
        error: 'Agent identity not initialized',
      });
      return;
    }

    res.json({
      success: true,
      data: {
        publicKeyHex,
        signerDid: agentDid,
        algorithm: 'Ed25519',
        usage: 'Verify TaskStep audit signatures. Decompose signature field as "hex_sig:timestamp_ms:nonce", reconstruct SignedMessage { payload: signedPayload, signature: hex_sig, signerDid, timestamp, nonce }, verify with Ed25519.',
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: 'Failed to get signing key' });
  }
});

/**
 * POST /verify-step — Verify an audit signature from a TaskStep record.
 * Public endpoint — enables external auditors to verify step integrity.
 */
router.post('/verify-step', async (req: Request, res: Response) => {
  try {
    const { signature, signedPayload } = req.body;

    if (!signature || !signedPayload) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields: signature, signedPayload',
      });
      return;
    }

    const valid = await didResolver.verifyAuditSignature(signature, signedPayload);

    res.json({
      success: true,
      data: { valid },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: 'Failed to verify signature' });
  }
});

export { router as agentRoutes };
