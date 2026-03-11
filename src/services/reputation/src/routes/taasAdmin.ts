// ============================================================================
// DAT Reputation Service - TaaS Admin Routes
// API key management for Trust as a Service consumers.
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { randomBytes, createHash } from 'crypto';
import { prisma, redis, logger } from '../index.js';
import { requireAdmin } from '../middleware/admin.js';

export const taasAdminRouter = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const CreateKeySchema = z.object({
  ownerName: z.string().min(2).max(100),
  ownerEmail: z.string().email(),
  organizationDid: z.string().startsWith('did:dat:').optional(),
  tier: z.enum(['free', 'starter', 'pro', 'enterprise']).default('free'),
});

const UpdateKeySchema = z.object({
  tier: z.enum(['free', 'starter', 'pro', 'enterprise']).optional(),
  enabled: z.boolean().optional(),
});

// Tier quotas
const TIER_QUOTAS: Record<string, { monthly: number; ratePerSec: number }> = {
  free: { monthly: 1000, ratePerSec: 5 },
  starter: { monthly: 10000, ratePerSec: 20 },
  pro: { monthly: 100000, ratePerSec: 50 },
  enterprise: { monthly: -1, ratePerSec: 200 },
};

/**
 * Generate a TaaS API key. Format: taas_<32 random hex chars>
 */
function generateApiKey(): string {
  return `taas_${randomBytes(16).toString('hex')}`;
}

/**
 * SHA-256 hash for storage.
 */
function hashKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

// ============================================================================
// POST /api/v1/public/trust/admin/keys
// Create a new TaaS API key (returns plaintext key ONCE)
// ============================================================================

taasAdminRouter.post('/keys', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const parsed = CreateKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Invalid request body',
        issues: (parsed as any).error?.issues,
      });
      return;
    }

    const { ownerName, ownerEmail, organizationDid, tier } = parsed.data;
    const quotas = TIER_QUOTAS[tier];

    // Generate key
    const plainKey = generateApiKey();
    const keyHash = hashKey(plainKey);
    const keyPrefix = plainKey.substring(0, 12); // "taas_" + first 7 hex chars

    // Set usage reset to start of next month
    const now = new Date();
    const usageResetAt = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    const apiKey = await prisma.taaSApiKey.create({
      data: {
        ownerName,
        ownerEmail,
        organizationDid: organizationDid || null,
        keyHash,
        keyPrefix,
        tier,
        monthlyQuota: quotas.monthly === -1 ? 999999999 : quotas.monthly,
        ratePerSecond: quotas.ratePerSec,
        usageResetAt,
      },
    });

    logger.info('TaaS API key created', {
      keyId: apiKey.id,
      keyPrefix,
      tier,
      ownerName,
      ownerEmail,
    });

    // Return the plaintext key — this is the ONLY time it's shown
    res.status(201).json({
      id: apiKey.id,
      apiKey: plainKey,
      keyPrefix,
      tier,
      monthlyQuota: quotas.monthly === -1 ? 'unlimited' : quotas.monthly,
      ratePerSecond: quotas.ratePerSec,
      ownerName,
      ownerEmail,
      organizationDid: organizationDid || null,
      createdAt: apiKey.createdAt.toISOString(),
      warning: 'Store this API key securely. It will not be shown again.',
    });
  } catch (error) {
    logger.error('TaaS create key failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/public/trust/admin/keys
// List all TaaS API keys (shows prefix, NOT full key)
// ============================================================================

taasAdminRouter.get('/keys', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const keys = await prisma.taaSApiKey.findMany({
      select: {
        id: true,
        keyPrefix: true,
        ownerName: true,
        ownerEmail: true,
        organizationDid: true,
        tier: true,
        monthlyQuota: true,
        ratePerSecond: true,
        currentMonthUsage: true,
        usageResetAt: true,
        enabled: true,
        lastUsedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Enrich with Redis-based live usage counts
    const enriched = await Promise.all(keys.map(async (key) => {
      let liveUsage = key.currentMonthUsage;
      try {
        const now = new Date();
        const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const usageKey = `dat:taas:usage:${key.id}:${monthKey}`;
        const redisUsage = await redis.get(usageKey);
        if (redisUsage) {
          liveUsage = parseInt(redisUsage, 10);
        }
      } catch (e) {
        // Use DB value as fallback
      }

      return {
        ...key,
        currentMonthUsage: liveUsage,
        lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
        createdAt: key.createdAt.toISOString(),
        usageResetAt: key.usageResetAt.toISOString(),
      };
    }));

    res.json({
      total: enriched.length,
      keys: enriched,
    });
  } catch (error) {
    logger.error('TaaS list keys failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// PATCH /api/v1/public/trust/admin/keys/:id
// Update a TaaS API key (tier, enabled)
// ============================================================================

taasAdminRouter.patch('/keys/:id', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { id } = req.params;
    const parsed = UpdateKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Bad Request',
        message: 'Invalid request body',
        issues: (parsed as any).error?.issues,
      });
      return;
    }

    const updates: Record<string, unknown> = {};
    if (parsed.data.tier !== undefined) {
      const quotas = TIER_QUOTAS[parsed.data.tier];
      updates.tier = parsed.data.tier;
      updates.monthlyQuota = quotas.monthly === -1 ? 999999999 : quotas.monthly;
      updates.ratePerSecond = quotas.ratePerSec;
    }
    if (parsed.data.enabled !== undefined) {
      updates.enabled = parsed.data.enabled;
    }

    const key = await prisma.taaSApiKey.update({
      where: { id },
      data: updates,
      select: {
        id: true,
        keyPrefix: true,
        tier: true,
        enabled: true,
        monthlyQuota: true,
        ratePerSecond: true,
      },
    });

    // Invalidate Redis cache for this key
    // We don't have the hash here, but the cache has a 5-min TTL so it'll refresh

    logger.info('TaaS API key updated', { keyId: id, updates });

    res.json(key);
  } catch (error: any) {
    if (error.code === 'P2025') {
      res.status(404).json({ error: 'Not Found', message: 'API key not found' });
      return;
    }
    logger.error('TaaS update key failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// DELETE /api/v1/public/trust/admin/keys/:id
// Revoke (delete) a TaaS API key
// ============================================================================

taasAdminRouter.delete('/keys/:id', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const { id } = req.params;

    const key = await prisma.taaSApiKey.delete({
      where: { id },
      select: { id: true, keyPrefix: true, ownerName: true },
    });

    logger.info('TaaS API key revoked', { keyId: id, keyPrefix: key.keyPrefix, ownerName: key.ownerName });

    res.json({ message: 'API key revoked', keyPrefix: key.keyPrefix });
  } catch (error: any) {
    if (error.code === 'P2025') {
      res.status(404).json({ error: 'Not Found', message: 'API key not found' });
      return;
    }
    logger.error('TaaS delete key failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// GET /api/v1/public/trust/admin/usage
// Aggregate usage statistics across all keys
// ============================================================================

taasAdminRouter.get('/usage', async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  try {
    const keys = await prisma.taaSApiKey.findMany({
      select: {
        id: true,
        keyPrefix: true,
        ownerName: true,
        tier: true,
        enabled: true,
        monthlyQuota: true,
        currentMonthUsage: true,
      },
    });

    const totalKeys = keys.length;
    const activeKeys = keys.filter(k => k.enabled).length;
    const totalUsage = keys.reduce((sum, k) => sum + k.currentMonthUsage, 0);

    const byTier: Record<string, { count: number; usage: number }> = {};
    for (const key of keys) {
      if (!byTier[key.tier]) {
        byTier[key.tier] = { count: 0, usage: 0 };
      }
      byTier[key.tier].count++;
      byTier[key.tier].usage += key.currentMonthUsage;
    }

    res.json({
      totalKeys,
      activeKeys,
      disabledKeys: totalKeys - activeKeys,
      totalMonthlyUsage: totalUsage,
      byTier,
    });
  } catch (error) {
    logger.error('TaaS usage stats failed', { error: (error as Error).message });
    res.status(500).json({ error: 'Internal Server Error' });
  }
});
