// ============================================================================
// SDK Key Management Routes — Dashboard-driven SDK key CRUD
// Creates agents with SDK defaults, returns one-time plaintext API keys.
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { createHash } from 'crypto';
import { hashAPIKey } from '@dat/crypto';
import * as agentService from '../services/agentService.js';
import { prisma } from '../lib/prisma.js';
import { sessionRedis } from '../lib/session.js';
import { authenticateAPIKey } from '../lib/auth.js';
import { requireScopes, SCOPES } from '@dat/identity-common';
import { logger } from '../index.js';

const router = Router();

// Redis key prefix for SDK gateway cache
const SDK_KEY_CACHE_PREFIX = 'dat:sdk:key:';
const SDK_KEY_CACHE_TTL = 300; // 5 minutes

// ============================================================================
// Validation Schemas
// ============================================================================

const CreateSdkKeySchema = z.object({
  name: z.string().min(1).max(100),
  expiry: z.number().int().min(1).max(365).optional(),
});

// ============================================================================
// POST /api/v1/agents/sdk-keys — Create SDK Key
// ============================================================================

router.post(
  '/',
  authenticateAPIKey,
  requireScopes(SCOPES.AGENTS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = CreateSdkKeySchema.safeParse(req.body);
      if (!parsed.success) {
        const issues = (parsed as any).error?.issues || [];
        res.status(400).json({
          success: false,
          error: 'VALIDATION_ERROR',
          message: issues.map((i: any) => i.message).join(', ') || 'Invalid request body',
        });
        return;
      }

      const { name, expiry } = parsed.data;
      const orgDid = (req as any).organizationDid;

      if (!orgDid) {
        res.status(401).json({ success: false, error: 'UNAUTHORIZED', message: 'Organization context required' });
        return;
      }

      // Build registration input with SDK defaults
      const input: agentService.AgentRegistrationInput = {
        name,
        description: `SDK agent created via dashboard`,
        version: '1.0.0',
        providerOrgDid: orgDid,
        capabilities: {
          protocols: ['dat-sdk'],
          actions: [{
            name: 'sdk_action',
            description: 'SDK-managed action',
            riskLevel: 'low',
          }],
          dataAccess: [],
          externalServices: [],
        },
        endpoints: {
          primary: 'https://sdk.datops.ai/local',
          healthCheck: 'https://sdk.datops.ai/health',
        },
      };

      // Register agent + create API key in transaction
      const result = await agentService.registerAgent(input);
      const { agent, apiKey } = result;

      // Set expiry on the API key if requested
      let expiresAt: Date | null = null;
      if (expiry) {
        expiresAt = new Date(Date.now() + expiry * 24 * 60 * 60 * 1000);
        await prisma.agentAPIKey.updateMany({
          where: { agentDid: agent.did },
          data: { expiresAt },
        });
      }

      // Pre-cache key hash in Redis for immediate SDK gateway validation
      try {
        const keyHash = hashAPIKey(apiKey);
        const cacheData = JSON.stringify({
          agentDid: agent.did,
          organizationDid: orgDid,
          permissions: ['read', 'write'],
          enabled: true,
          agentName: name,
          keyId: 'cached-from-dashboard',
        });
        await sessionRedis.set(`${SDK_KEY_CACHE_PREFIX}${keyHash}`, cacheData, 'EX', SDK_KEY_CACHE_TTL);
      } catch (err) {
        // Non-critical — next SDK call will hit agent-registry lookup
        logger.warn('Failed to pre-cache SDK key in Redis:', (err as Error).message);
      }

      // Initialize reputation score so agent appears in Trust Registry
      const reputationUrl = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
      fetch(`${reputationUrl}/api/v1/reputation/${encodeURIComponent(agent.did)}/initialize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      }).catch(err => {
        logger.warn('Failed to initialize reputation (best effort)', { agentDid: agent.did, error: (err as Error).message });
      });

      logger.info('SDK key created via dashboard', { agentDid: agent.did, name, orgDid });

      res.status(201).json({
        success: true,
        data: {
          agentDid: agent.did,
          apiKey, // Plaintext — shown once, never stored
          name,
          createdAt: agent.createdAt,
          expiresAt,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// GET /api/v1/agents/sdk-keys — List SDK Keys
// ============================================================================

router.get(
  '/',
  authenticateAPIKey,
  requireScopes(SCOPES.AGENTS_READ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orgDid = (req as any).organizationDid;
      if (!orgDid) {
        res.status(401).json({ success: false, error: 'UNAUTHORIZED', message: 'Organization context required' });
        return;
      }

      // Find all agents for this org, include their API keys
      const agents = await prisma.agent.findMany({
        where: { providerOrgDid: orgDid },
        include: {
          apiKeys: {
            select: {
              id: true,
              keyHash: true,
              name: true,
              permissions: true,
              lastUsedAt: true,
              expiresAt: true,
              revoked: true,
              revokedAt: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      // Flatten to one entry per key
      const keys = agents.flatMap(agent =>
        agent.apiKeys.map(key => ({
          agentDid: agent.did,
          agentName: agent.name,
          keyId: key.id,
          keyPrefix: `dat_${key.keyHash.substring(0, 8)}`,
          permissions: key.permissions,
          lastUsedAt: key.lastUsedAt,
          expiresAt: key.expiresAt,
          revoked: key.revoked,
          revokedAt: key.revokedAt,
          createdAt: key.createdAt,
        }))
      );

      res.json({ success: true, data: keys });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// DELETE /api/v1/agents/sdk-keys/:keyId — Revoke Key
// ============================================================================

router.delete(
  '/:keyId',
  authenticateAPIKey,
  requireScopes(SCOPES.AGENTS_WRITE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orgDid = (req as any).organizationDid;
      const { keyId } = req.params;

      if (!orgDid) {
        res.status(401).json({ success: false, error: 'UNAUTHORIZED', message: 'Organization context required' });
        return;
      }

      // Find the API key and verify it belongs to this org
      const apiKey = await prisma.agentAPIKey.findUnique({
        where: { id: keyId },
        include: {
          agent: { select: { providerOrgDid: true } },
        },
      });

      if (!apiKey) {
        res.status(404).json({ success: false, error: 'NOT_FOUND', message: 'API key not found' });
        return;
      }

      if (apiKey.agent.providerOrgDid !== orgDid) {
        res.status(403).json({ success: false, error: 'FORBIDDEN', message: 'Key does not belong to your organization' });
        return;
      }

      if (apiKey.revoked) {
        res.status(400).json({ success: false, error: 'ALREADY_REVOKED', message: 'Key is already revoked' });
        return;
      }

      // Revoke the key
      await prisma.agentAPIKey.update({
        where: { id: keyId },
        data: { revoked: true, revokedAt: new Date() },
      });

      // Invalidate Redis cache
      try {
        await sessionRedis.del(`${SDK_KEY_CACHE_PREFIX}${apiKey.keyHash}`);
      } catch {
        // Non-critical
      }

      logger.info('SDK key revoked', { keyId, agentDid: apiKey.agentDid, orgDid });

      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  }
);

export { router as sdkKeyRoutes };
