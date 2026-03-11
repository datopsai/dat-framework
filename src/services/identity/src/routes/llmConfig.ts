// ============================================================================
// LLM Config Routes — BYOK (Bring Your Own Key) org-level LLM provider config
// Mounted at /api/v1/auth/llm-config
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as crypto from 'crypto';
import { hashAPIKey } from '@dat/crypto';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';
import { getSessionKey } from './auth.js';
import { encryptData, decryptData } from '../lib/encryption.js';
import { logger } from '../index.js';

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

const router = Router();

const LLM_ENCRYPTION_INFO = 'dat-llm-key-encryption';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Validation Schemas
// ============================================================================

const llmConfigSchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'google']),
  model: z.string().min(1).max(200),
  apiKey: z.string().min(10).max(500),
  endpointUrl: z.string().url().max(500).optional().nullable(),
});

// ============================================================================
// Session Auth Helper — same pattern as team.ts
// ============================================================================

interface SessionUser {
  userId: string;
  role: string;
  organizationId: string;
  organizationDid: string;
}

async function resolveSessionUser(req: Request): Promise<SessionUser> {
  const apiKey = req.cookies?.dat_api_key;
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('dat_')) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
  }

  const keyHash = hashAPIKey(apiKey);
  const sessionData = await getSessionKey(keyHash);

  if (!sessionData) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }

  if (sessionData.expiresAt < new Date()) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }

  const org = await prisma.organization.findUnique({
    where: { did: sessionData.organizationDid },
    select: { id: true, did: true },
  });

  if (!org) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Organization not found', 401);
  }

  return {
    userId: sessionData.userId,
    role: sessionData.role || 'member',
    organizationId: org.id,
    organizationDid: org.did,
  };
}

function requireAdmin(user: SessionUser): void {
  if (user.role !== 'admin') {
    throw new DATError(ErrorCodes.FORBIDDEN, 'Admin access required', 403);
  }
}

// ============================================================================
// Key Validation — test API key with a minimal request
// ============================================================================

async function validateApiKey(provider: string, apiKey: string, model: string, endpointUrl?: string | null): Promise<{ valid: boolean; error?: string }> {
  try {
    if (provider === 'anthropic') {
      const url = endpointUrl || 'https://api.anthropic.com/v1/messages';
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'test' }],
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (response.status === 401 || response.status === 403) {
        return { valid: false, error: 'Invalid API key — authentication failed' };
      }
      if (response.status === 404) {
        return { valid: false, error: `Model "${model}" not found or not accessible with this key` };
      }
      // 200 = success, 429 = rate limited but key is valid
      if (response.status === 200 || response.status === 429) {
        return { valid: true };
      }
      // Any other status (400, 500, etc.) — parse the error message
      try {
        const body = await response.json() as any;
        const msg = body?.error?.message || body?.message || `HTTP ${response.status}`;
        return { valid: false, error: msg };
      } catch {
        return { valid: false, error: `Unexpected response: HTTP ${response.status}` };
      }
    }

    if (provider === 'openai') {
      const url = endpointUrl || 'https://api.openai.com/v1/chat/completions';
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'test' }],
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (response.status === 401 || response.status === 403) {
        return { valid: false, error: 'Invalid API key — authentication failed' };
      }
      if (response.status === 404) {
        return { valid: false, error: `Model "${model}" not found or not accessible with this key` };
      }
      if (response.status === 200 || response.status === 429) {
        return { valid: true };
      }
      try {
        const body = await response.json() as any;
        const msg = body?.error?.message || body?.message || `HTTP ${response.status}`;
        return { valid: false, error: msg };
      } catch {
        return { valid: false, error: `Unexpected response: HTTP ${response.status}` };
      }
    }

    if (provider === 'google') {
      // Gemini API: model name is embedded in the URL path
      const url = endpointUrl ||
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'test' }] }],
          generationConfig: { maxOutputTokens: 1 },
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (response.status === 200 || response.status === 429) {
        return { valid: true };
      }
      // Gemini returns 400 for invalid keys, 403 for permission issues, 404 for bad models
      try {
        const body = await response.json() as any;
        const msg = body?.error?.message || `HTTP ${response.status}`;
        const reason = body?.error?.details?.[0]?.reason || '';
        if (reason === 'API_KEY_INVALID' || msg.includes('API key not valid')) {
          return { valid: false, error: 'Invalid API key — authentication failed' };
        }
        if (msg.includes('API keys are not supported') || msg.includes('OAuth2 access token')) {
          return { valid: false, error: 'This is a Google Cloud credential, not a Gemini API key. Get a free API key from Google AI Studio: https://aistudio.google.com/app/apikey' };
        }
        if (response.status === 403) {
          // Valid key but permission denied — API not enabled or key has restrictions
          if (msg.includes('not enabled') || msg.includes('PERMISSION_DENIED') || reason === 'SERVICE_DISABLED') {
            return { valid: false, error: 'Generative Language API is not enabled in your Google Cloud project. Enable it at https://console.cloud.google.com/apis/library/generativelanguage.googleapis.com' };
          }
          if (msg.includes('IP') || msg.includes('restriction') || reason === 'IP_ADDRESS_BLOCKED') {
            return { valid: false, error: 'API key has IP restrictions that block this server. Remove IP restrictions or add the server IP to the allowed list in Google Cloud Console.' };
          }
          return { valid: false, error: msg.slice(0, 200) };
        }
        if (response.status === 404) {
          return { valid: false, error: `Model "${model}" not found. Check available models at https://ai.google.dev/gemini-api/docs/models` };
        }
        return { valid: false, error: msg.slice(0, 200) };
      } catch {
        if (response.status === 403) {
          return { valid: false, error: 'Permission denied — check that the Generative Language API is enabled and the key has no IP restrictions' };
        }
        return { valid: false, error: `Unexpected response: HTTP ${response.status}` };
      }
    }

    return { valid: false, error: `Unknown provider: ${provider}` };
  } catch (error: any) {
    return { valid: false, error: `Validation request failed: ${error.message}` };
  }
}

// ============================================================================
// GET / — Get org's current LLM config (never returns decrypted key)
// ============================================================================

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);

    const config = await prisma.llmConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!config) {
      res.json({
        success: true,
        data: {
          configured: false,
          provider: null,
          model: null,
          hasKey: false,
          endpointUrl: null,
          enabled: false,
          lastValidatedAt: null,
        },
      });
      return;
    }

    res.json({
      success: true,
      data: {
        configured: true,
        provider: config.provider,
        model: config.model,
        hasKey: !!config.apiKeyHash,
        endpointUrl: config.endpointUrl,
        enabled: config.enabled,
        lastValidatedAt: config.lastValidatedAt?.toISOString() || null,
        createdAt: config.createdAt.toISOString(),
        updatedAt: config.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// PUT / — Create or update LLM config (admin only)
// ============================================================================

router.put('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const parsed = llmConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { provider, model, apiKey, endpointUrl } = parsed.data;

    // Validate the key before storing
    const validation = await validateApiKey(provider, apiKey, model, endpointUrl);
    if (!validation.valid) {
      res.status(400).json({
        success: false,
        error: validation.error || 'API key validation failed',
      });
      return;
    }

    // Encrypt the key
    const apiKeyEncrypted = encryptData(apiKey, LLM_ENCRYPTION_INFO);
    const apiKeyHash = crypto.createHash('sha256').update(apiKey).digest('hex');

    // Upsert config
    const config = await prisma.llmConfig.upsert({
      where: { organizationId: user.organizationId },
      update: {
        provider,
        model,
        apiKeyEncrypted,
        apiKeyHash,
        endpointUrl: endpointUrl || null,
        enabled: true,
        lastValidatedAt: new Date(),
      },
      create: {
        organizationId: user.organizationId,
        provider,
        model,
        apiKeyEncrypted,
        apiKeyHash,
        endpointUrl: endpointUrl || null,
        enabled: true,
        lastValidatedAt: new Date(),
      },
    });

    // Invalidate dat-agent cache
    try {
      await redis.del(`dat:agent:llm-config:${user.organizationDid}`);
    } catch (err: any) {
      logger.warn('Failed to invalidate LLM config cache', { error: err.message });
    }

    logger.info('LLM config saved', {
      organizationId: user.organizationId,
      provider,
      model,
      userId: user.userId,
    });

    res.json({
      success: true,
      data: {
        configured: true,
        provider: config.provider,
        model: config.model,
        hasKey: true,
        endpointUrl: config.endpointUrl,
        enabled: config.enabled,
        lastValidatedAt: config.lastValidatedAt?.toISOString() || null,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DELETE / — Remove LLM config (admin only, revert to platform default)
// ============================================================================

router.delete('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const existing = await prisma.llmConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!existing) {
      res.status(404).json({ success: false, error: 'No LLM config found' });
      return;
    }

    await prisma.llmConfig.delete({
      where: { organizationId: user.organizationId },
    });

    // Invalidate dat-agent cache
    try {
      await redis.del(`dat:agent:llm-config:${user.organizationDid}`);
    } catch (err: any) {
      logger.warn('Failed to invalidate LLM config cache', { error: err.message });
    }

    logger.info('LLM config removed', {
      organizationId: user.organizationId,
      userId: user.userId,
    });

    res.json({ success: true, message: 'LLM config removed. Tasks will use platform default.' });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// POST /validate — Test stored key with a lightweight API call
// ============================================================================

router.post('/validate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveSessionUser(req);
    requireAdmin(user);

    const config = await prisma.llmConfig.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (!config) {
      res.status(404).json({ success: false, error: 'No LLM config found' });
      return;
    }

    // Decrypt the stored key
    const apiKey = decryptData(config.apiKeyEncrypted, LLM_ENCRYPTION_INFO);

    // Test it
    const validation = await validateApiKey(config.provider, apiKey, config.model, config.endpointUrl);

    if (validation.valid) {
      await prisma.llmConfig.update({
        where: { organizationId: user.organizationId },
        data: { lastValidatedAt: new Date() },
      });
    }

    res.json({
      success: true,
      data: {
        valid: validation.valid,
        error: validation.error || null,
        lastValidatedAt: validation.valid ? new Date().toISOString() : config.lastValidatedAt?.toISOString() || null,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /internal/:orgDid — Internal: return decrypted config for dat-agent
// Service-to-service only (X-Admin-Secret auth)
// ============================================================================

router.get('/internal/:orgDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Require X-Admin-Secret for service-to-service auth
    const provided = req.headers['x-admin-secret'] as string;
    if (!ADMIN_SECRET || !provided || provided !== ADMIN_SECRET) {
      res.status(403).json({ success: false, error: 'Forbidden' });
      return;
    }

    const { orgDid } = req.params;
    const org = await prisma.organization.findUnique({
      where: { did: orgDid },
      select: { id: true },
    });

    if (!org) {
      res.status(404).json({ success: false, error: 'Organization not found' });
      return;
    }

    const config = await prisma.llmConfig.findUnique({
      where: { organizationId: org.id },
    });

    if (!config || !config.enabled) {
      res.status(404).json({ success: false, error: 'No active LLM config' });
      return;
    }

    // Decrypt the API key for the calling service
    const apiKey = decryptData(config.apiKeyEncrypted, LLM_ENCRYPTION_INFO);

    res.json({
      success: true,
      data: {
        provider: config.provider,
        model: config.model,
        apiKey,
        endpointUrl: config.endpointUrl,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Export
// ============================================================================

export { router as llmConfigRoutes };
