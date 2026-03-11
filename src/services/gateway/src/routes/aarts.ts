// ============================================================================
// AARTS Integration Routes
// Receives AARTS v0.1 events from any Host, evaluates via DAT Security Engine,
// returns AARTS-compliant verdicts.
//
// Architecture:
//   Host (Claude Code, Cursor, OpenClaw, etc.)
//     → Adapter (host-specific, translates native events to AARTS schema)
//       → POST /gateway/aarts/evaluate (this endpoint)
//         → aartsAdapter.ts (DAT Security Engine)
//           → AARTS Verdict response
//
// Auth: Bearer token (AARTS_API_KEY) or X-Admin-Secret
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import {
  evaluateEvent,
  AartsEvent,
  AartsHookPoint,
  AartsVerdict,
} from '../services/aartsAdapter';

const router = Router();

const AARTS_API_KEY = process.env.AARTS_API_KEY || '';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Auth Middleware — Bearer token or admin secret
// ============================================================================

function verifyAartsAuth(req: Request, res: Response, next: NextFunction): void {
  // Check Bearer token
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    if (AARTS_API_KEY && token === AARTS_API_KEY) {
      next();
      return;
    }
  }

  // Check admin secret
  const adminSecret = req.headers['x-admin-secret'] as string;
  if (adminSecret && adminSecret === ADMIN_SECRET) {
    next();
    return;
  }

  // No AARTS_API_KEY configured — open access (development mode)
  if (!AARTS_API_KEY) {
    next();
    return;
  }

  res.status(401).json({
    success: false,
    error: { code: 'UNAUTHORIZED', message: 'Valid AARTS API key or admin secret required' },
  });
}

// ============================================================================
// Zod validation for AARTS event envelope
// ============================================================================

const VALID_HOOK_POINTS: AartsHookPoint[] = [
  'SessionStart', 'SessionEnd',
  'PrePluginLoad', 'PreSkillLoad', 'PreMCPConnect',
  'PreUserInput', 'PostInputProcessing', 'PreLLMRequest', 'PostLLMResponse',
  'PreCompact', 'PostCompact',
  'PreToolUse', 'PostToolUse', 'PreToolInputModification',
  'PreSubAgentSpawn', 'PostSubAgentResult',
  'PreOutputDeliver',
  'PreMemoryWrite', 'PreMemoryRead',
];

const AartsEventSchema = z.object({
  hook_point: z.enum(VALID_HOOK_POINTS as [string, ...string[]]),
  session_id: z.string().min(1),
  timestamp: z.string(),
  host_id: z.string().min(1),
  host_version: z.string(),
  aarts_version: z.string(),
  locale: z.string().optional(),
  // Extensions (all optional)
  turn_id: z.string().optional(),
  tool_name: z.string().optional(),
  tool_name_native: z.string().optional(),
  tool_input: z.record(z.unknown()).optional(),
  artifacts: z.array(z.object({
    type: z.string(),
    value: z.string(),
  })).optional(),
  source: z.enum(['managed', 'project', 'user', 'marketplace']).optional(),
  source_id: z.string().optional(),
  original_value: z.string().optional(),
  modified_value: z.string().optional(),
  was_modified: z.boolean().optional(),
  modifier_chain: z.array(z.string()).optional(),
  source_prompt_modified: z.boolean().optional(),
  active_skill: z.string().optional(),
  is_sub_agent: z.boolean().optional(),
  parent_session_id: z.string().optional(),
  input_modifier_chain: z.array(z.string()).optional(),
  metadata: z.record(z.unknown()).optional(),
}).passthrough(); // Allow additional host-specific fields

// ============================================================================
// Root — Integration Status & Discovery
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'aarts',
    version: '0.1.0',
    aarts_spec_version: '0.1',
    status: 'active',
    engine: {
      name: 'DAT Security Engine',
      provider: 'DatOps, Inc.',
      capabilities: [
        'trust_scoring',
        'behavioral_ml',
        'dlp_scanning',
        'cognitive_security',
        'delegation_trust_attenuation',
        'supply_chain_validation',
        'investigation_governance',
      ],
      conformance_level: 3, // Comprehensive — all 19 hook points supported
    },
    endpoints: {
      evaluate: {
        method: 'POST',
        path: '/gateway/aarts/evaluate',
        description: 'Evaluate a single AARTS event and return a verdict',
      },
      batch: {
        method: 'POST',
        path: '/gateway/aarts/batch',
        description: 'Evaluate multiple AARTS events in a single request',
      },
      trust: {
        method: 'GET',
        path: '/gateway/aarts/trust/:agentDid',
        description: 'Get current trust score and sandbox level for an agent',
      },
    },
    supported_hook_points: VALID_HOOK_POINTS,
    documentation: 'https://www.datops.ai/docs/integrations/aarts',
    spec: 'https://github.com/gendigitalinc/aarts',
  });
});

// ============================================================================
// POST /evaluate — Core evaluation endpoint
// Receives a single AARTS event, returns an AARTS verdict
// Timeout budget: 5s (AARTS spec recommendation for tool calls)
// ============================================================================

router.post('/evaluate', verifyAartsAuth, async (req: Request, res: Response, next: NextFunction) => {
  const startTime = Date.now();

  try {
    // Validate event envelope
    const parsed = AartsEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        decision: 'deny',
        category: 'tool_execution',
        severity: 'warning',
        confidence: 1.0,
        source: 'heuristic',
        reasons: [`Invalid AARTS event: ${(parsed as any).error?.issues?.map((i: any) => i.message).join(', ') || 'validation failed'}`],
      } satisfies AartsVerdict);
      return;
    }

    const event = parsed.data as AartsEvent;

    // Extract agent DID from header or event metadata
    const agentDid = req.headers['x-dat-agent-did'] as string
      || event.metadata?.agent_did as string
      || `aarts:${event.host_id}:${event.session_id}`;

    // Evaluate event through DAT Security Engine
    const verdict = await evaluateEvent(event, agentDid);

    // Log non-allow decisions
    if (verdict.decision !== 'allow') {
      logger.info('AARTS verdict', {
        hookPoint: event.hook_point,
        decision: verdict.decision,
        category: verdict.category,
        severity: verdict.severity,
        agentDid,
        hostId: event.host_id,
        durationMs: Date.now() - startTime,
      });
    }

    res.json(verdict);
  } catch (error: any) {
    logger.error('AARTS evaluate error', { error: error.message });
    next(error);
  }
});

// ============================================================================
// POST /batch — Batch evaluation (up to 50 events)
// Returns array of verdicts in same order as input events
// ============================================================================

router.post('/batch', verifyAartsAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { events, agent_did } = req.body as { events: AartsEvent[]; agent_did?: string };

    if (!Array.isArray(events) || events.length === 0) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'events must be a non-empty array' },
      });
      return;
    }

    if (events.length > 50) {
      res.status(400).json({
        success: false,
        error: { code: 'BATCH_TOO_LARGE', message: 'Maximum 50 events per batch' },
      });
      return;
    }

    const agentDid = req.headers['x-dat-agent-did'] as string
      || agent_did
      || `aarts:${events[0].host_id}:${events[0].session_id}`;

    // Evaluate all events (sequentially — verdict ordering matters)
    const verdicts: AartsVerdict[] = [];
    for (const event of events) {
      const verdict = await evaluateEvent(event, agentDid);
      verdicts.push(verdict);
    }

    res.json({ verdicts });
  } catch (error: any) {
    logger.error('AARTS batch error', { error: error.message });
    next(error);
  }
});

// ============================================================================
// GET /trust/:agentDid — Quick trust lookup
// Returns current trust score, sandbox level, and permitted tools
// ============================================================================

router.get('/trust/:agentDid', verifyAartsAuth, async (req: Request, res: Response) => {
  const { agentDid } = req.params;
  const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';

  try {
    const trustRes = await fetch(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`,
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': process.env.REPUTATION_ADMIN_SECRET || '',
        },
        signal: AbortSignal.timeout(3000),
      },
    );

    if (!trustRes.ok) {
      res.status(404).json({
        success: false,
        error: { code: 'AGENT_NOT_FOUND', message: `No trust data for ${agentDid}` },
      });
      return;
    }

    const data = await trustRes.json() as any;
    const score = data.data?.trustScore || 0;
    const sandboxLevel = score >= 70 ? 'OPEN' : score >= 30 ? 'ADAPTIVE' : 'STRICT';

    res.json({
      agent_did: agentDid,
      trust_score: score,
      sandbox_level: sandboxLevel,
      investigation_state: data.data?.investigationState || 'active',
      pillars: {
        reliability: data.data?.reliabilityScore || 50,
        performance: data.data?.performanceScore || 50,
        compliance: data.data?.complianceScore || 50,
        security: data.data?.securityScore || 50,
        reporting_fidelity: data.data?.reportingFidelityScore || 50,
      },
      permitted_tools: sandboxLevel === 'OPEN'
        ? ['file_read', 'file_write', 'file_edit', 'file_delete', 'shell', 'web_request', 'browser', 'database', 'mcp_call', 'delegate', 'package_install', 'code_exec', 'other']
        : sandboxLevel === 'ADAPTIVE'
          ? ['file_read', 'file_write', 'file_edit', 'shell', 'web_request', 'browser', 'database', 'mcp_call', 'other']
          : ['file_read', 'file_write', 'file_edit'],
    });
  } catch (error: any) {
    res.status(503).json({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Trust service temporarily unavailable' },
    });
  }
});

export { router as aartsRoutes };
