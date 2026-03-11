// ============================================================================
// SDK Proxy Routes — Token Translation Gateway
//
// Intercepts SDK traffic, validates API key via sdkAuth middleware,
// injects X-Admin-Secret, and proxies to internal services.
// External: /api/v1/sdk/* (via nginx) → /gateway/sdk/* (gateway)
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { sdkAuth, SdkAgent } from '../middleware/sdkAuth';
import { logger } from '../index';

// ioredis ESM shim (gateway is CJS)
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const router = Router();

// ─── Config ─────────────────────────────────────────────────────────────────

const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const DEFAULT_ORG_DID = process.env.DAT_ORG_DID || 'did:dat:testnet:org_example_00000000';

let redis: InstanceType<typeof Redis> | null = null;
function getRedis() {
  if (!redis) {
    redis = new Redis(REDIS_URL);
    redis.on('error', (err: Error) => {
      logger.warn('SDK routes Redis error (non-fatal):', err.message);
    });
  }
  return redis;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Proxy a request to an internal service with X-Admin-Secret.
 * Strips SDK API key, injects admin secret.
 */
async function proxyRequest(
  targetUrl: string,
  method: string,
  body?: unknown,
  timeout = 10000,
): Promise<{ status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Admin-Secret': ADMIN_SECRET,
    };

    const init: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };

    if (body && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
      init.body = JSON.stringify(body);
    }

    const res = await fetch(targetUrl, init);
    clearTimeout(timer);

    // Read response body
    const text = await res.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }

    return { status: res.status, data };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

/**
 * Ownership check — agent can only act on their own DID.
 */
function checkOwnership(req: Request, res: Response): boolean {
  const sdkAgent = (req as any).sdkAgent as SdkAgent;
  const paramDid = req.params.agentDid;

  if (paramDid && sdkAgent.agentDid !== paramDid) {
    res.status(403).json({
      error: 'OWNERSHIP_VIOLATION',
      message: 'You can only access resources for your own agent DID.',
    });
    return false;
  }
  return true;
}

// ─── Discovery ──────────────────────────────────────────────────────────────

/**
 * GET /gateway/sdk/
 * Discovery endpoint — returns version, available endpoints.
 */
router.get('/', (req: Request, res: Response) => {
  res.json({
    service: 'DAT SDK Gateway',
    version: '1.0.0',
    endpoints: {
      register: 'POST /api/v1/sdk/agents',
      initReputation: 'POST /api/v1/sdk/reputation/:agentDid/initialize',
      selfVerify: 'POST /api/v1/sdk/verification/agents/:agentDid/verify-direct',
      reportSignal: 'POST /api/v1/sdk/reputation/:agentDid/update',
      getTrust: 'GET /api/v1/sdk/reputation/:agentDid',
      heartbeat: 'POST /api/v1/sdk/reputation/:agentDid/heartbeat',
    },
    docs: 'https://www.datops.ai/docs/sdk',
  });
});

// ─── Agent Registration (no auth — agent doesn't exist yet) ─────────────────

/**
 * POST /gateway/sdk/agents
 * Register a new agent. No sdkAuth — the agent doesn't have a key yet.
 * Proxies to agent-registry POST /api/v1/agents.
 * After success, caches the new key hash in Redis for immediate use.
 */
router.post(
  '/agents',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // SDK agents may send minimal bodies — inject defaults for fields
      // the agent-registry requires but SDKs shouldn't worry about
      const body = { ...req.body };

      // Default org DID if the SDK sends a non-existent placeholder
      if (!body.providerOrgDid || body.providerOrgDid.includes('org_sdk_default')) {
        body.providerOrgDid = DEFAULT_ORG_DID;
      }

      // Valid endpoint URLs (SDK agents don't expose real endpoints)
      if (!body.endpoints || !body.endpoints.primary ||
          !/^https?:\/\//.test(body.endpoints.primary)) {
        body.endpoints = {
          primary: 'https://sdk.datops.ai/local',
          healthCheck: 'https://sdk.datops.ai/health',
        };
      }

      const result = await proxyRequest(
        `${AGENT_REGISTRY_URL}/api/v1/agents`,
        'POST',
        body,
        15000, // Registration may take longer
      );

      // If registration succeeded and we got an apiKey, pre-cache it
      if (result.status === 201 && result.data?.data?.apiKey && result.data?.data?.agentDid) {
        const { createHash } = await import('crypto');
        const apiKey = result.data.data.apiKey;
        const agentDid = result.data.data.agentDid;
        const keyHash = createHash('sha256').update(apiKey).digest('hex');

        // Cache in Redis so subsequent SDK calls work immediately
        try {
          const r = getRedis();
          const cacheData = JSON.stringify({
            agentDid,
            organizationDid: req.body.providerOrgDid || '',
            permissions: ['read', 'write'],
            enabled: true,
            agentName: req.body.name || '',
            keyId: 'cached-from-registration',
          });
          await r.set(`dat:sdk:key:${keyHash}`, cacheData, 'EX', 300);
        } catch {
          // Non-critical — next call will hit agent-registry
        }
      }

      res.status(result.status).json(result.data);
    } catch (err) {
      logger.error('SDK register proxy error:', (err as Error).message);
      res.status(502).json({
        error: 'PROXY_ERROR',
        message: 'Failed to reach agent registry. Try again.',
      });
    }
  }
);

// ─── Authenticated Routes (sdkAuth middleware) ──────────────────────────────

/**
 * POST /gateway/sdk/reputation/:agentDid/initialize
 * Initialize reputation score. Ownership enforced.
 */
router.post(
  '/reputation/:agentDid/initialize',
  sdkAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!checkOwnership(req, res)) return;

      const { agentDid } = req.params;
      const result = await proxyRequest(
        `${REPUTATION_URL}/api/v1/reputation/${agentDid}/initialize`,
        'POST',
        req.body,
      );

      res.status(result.status).json(result.data);
    } catch (err) {
      logger.error('SDK init reputation proxy error:', (err as Error).message);
      res.status(502).json({ error: 'PROXY_ERROR', message: 'Failed to reach reputation service.' });
    }
  }
);

/**
 * POST /gateway/sdk/verification/agents/:agentDid/verify-direct
 * Self-verify agent. Ownership enforced.
 */
router.post(
  '/verification/agents/:agentDid/verify-direct',
  sdkAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!checkOwnership(req, res)) return;

      const { agentDid } = req.params;
      const result = await proxyRequest(
        `${AGENT_REGISTRY_URL}/api/v1/verification/agents/${agentDid}/verify-direct`,
        'POST',
        req.body,
      );

      res.status(result.status).json(result.data);
    } catch (err) {
      logger.error('SDK verify proxy error:', (err as Error).message);
      res.status(502).json({ error: 'PROXY_ERROR', message: 'Failed to reach agent registry.' });
    }
  }
);

/**
 * POST /gateway/sdk/reputation/:agentDid/update
 * Report a trust signal. Ownership enforced.
 */
router.post(
  '/reputation/:agentDid/update',
  sdkAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!checkOwnership(req, res)) return;

      const { agentDid } = req.params;
      const result = await proxyRequest(
        `${REPUTATION_URL}/api/v1/reputation/${agentDid}/update`,
        'POST',
        req.body,
      );

      res.status(result.status).json(result.data);
    } catch (err) {
      logger.error('SDK signal proxy error:', (err as Error).message);
      res.status(502).json({ error: 'PROXY_ERROR', message: 'Failed to reach reputation service.' });
    }
  }
);

/**
 * GET /gateway/sdk/reputation/:agentDid
 * Get trust score. Ownership enforced.
 */
router.get(
  '/reputation/:agentDid',
  sdkAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!checkOwnership(req, res)) return;

      const { agentDid } = req.params;
      const result = await proxyRequest(
        `${REPUTATION_URL}/api/v1/reputation/${agentDid}`,
        'GET',
      );

      res.status(result.status).json(result.data);
    } catch (err) {
      logger.error('SDK trust query proxy error:', (err as Error).message);
      res.status(502).json({ error: 'PROXY_ERROR', message: 'Failed to reach reputation service.' });
    }
  }
);

/**
 * POST /gateway/sdk/reputation/:agentDid/heartbeat
 * Send heartbeat. Ownership enforced.
 */
router.post(
  '/reputation/:agentDid/heartbeat',
  sdkAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!checkOwnership(req, res)) return;

      const { agentDid } = req.params;
      const result = await proxyRequest(
        `${REPUTATION_URL}/api/v1/reputation/${agentDid}/heartbeat`,
        'POST',
        req.body,
      );

      res.status(result.status).json(result.data);
    } catch (err) {
      // Heartbeat is best-effort
      res.status(200).json({ success: true, message: 'heartbeat accepted' });
    }
  }
);

export { router as sdkRoutes };
