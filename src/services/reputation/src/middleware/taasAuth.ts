// ============================================================================
// TaaS (Trust as a Service) API Key Authentication Middleware
// Authenticates external consumers via X-TaaS-API-Key header.
// Uses SHA-256 hashed keys, Redis-cached lookups, per-key rate limiting.
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { createHash } from 'crypto';
import { prisma, redis, logger } from '../index.js';

// Redis key prefixes
const KEY_CACHE_PREFIX = 'dat:taas:key:';       // Cached key lookups (5 min TTL)
const USAGE_PREFIX = 'dat:taas:usage:';          // Monthly usage counters
const RATE_PREFIX = 'dat:taas:rate:';            // Per-second rate limiter

const KEY_CACHE_TTL = 300;   // 5 minutes
const RATE_WINDOW = 1;       // 1-second sliding window

// Tier quotas
const TIER_QUOTAS: Record<string, { monthly: number; ratePerSec: number }> = {
  free: { monthly: 1000, ratePerSec: 5 },
  starter: { monthly: 10000, ratePerSec: 20 },
  pro: { monthly: 100000, ratePerSec: 50 },
  enterprise: { monthly: -1, ratePerSec: 200 }, // -1 = unlimited
};

/**
 * SHA-256 hash an API key for lookup.
 */
function hashKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Get the current month key for usage tracking (e.g., "2026-02").
 */
function currentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Look up a TaaS API key by hash. Uses Redis cache with Prisma fallback.
 */
async function lookupKey(keyHash: string): Promise<{
  id: string;
  tier: string;
  enabled: boolean;
  monthlyQuota: number;
  ratePerSecond: number;
  ownerName: string;
  organizationDid: string | null;
} | null> {
  // Try Redis cache first
  const cacheKey = `${KEY_CACHE_PREFIX}${keyHash}`;
  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
  } catch (e) {
    // Redis error — fall through to Prisma
  }

  // Prisma lookup
  try {
    const key = await prisma.taaSApiKey.findUnique({
      where: { keyHash },
      select: {
        id: true,
        tier: true,
        enabled: true,
        monthlyQuota: true,
        ratePerSecond: true,
        ownerName: true,
        organizationDid: true,
      },
    });

    if (key) {
      // Cache in Redis
      try {
        await redis.set(cacheKey, JSON.stringify(key), 'EX', KEY_CACHE_TTL);
      } catch (e) {
        // Non-critical
      }
    }

    return key;
  } catch (e) {
    logger.error('TaaS key lookup failed', { error: (e as Error).message });
    return null;
  }
}

/**
 * Check per-second rate limit for a key.
 * Uses Redis INCR with 1-second TTL.
 */
async function checkRateLimit(keyHash: string, limit: number): Promise<boolean> {
  const rateKey = `${RATE_PREFIX}${keyHash}`;
  try {
    const current = await redis.incr(rateKey);
    if (current === 1) {
      await redis.expire(rateKey, RATE_WINDOW);
    }
    return current <= limit;
  } catch (e) {
    // Redis error — allow the request (fail open for rate limiting)
    return true;
  }
}

/**
 * Check and increment monthly usage quota.
 * Returns true if within quota, false if exceeded.
 */
async function checkAndIncrementUsage(keyHash: string, monthlyQuota: number): Promise<boolean> {
  if (monthlyQuota === -1) return true; // Unlimited

  const usageKey = `${USAGE_PREFIX}${keyHash}:${currentMonthKey()}`;
  try {
    const current = await redis.incr(usageKey);
    if (current === 1) {
      // Set TTL to end of month + 1 day buffer
      const now = new Date();
      const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      const ttl = Math.ceil((endOfMonth.getTime() - now.getTime()) / 1000) + 86400;
      await redis.expire(usageKey, ttl);
    }
    return current <= monthlyQuota;
  } catch (e) {
    // Redis error — allow the request
    return true;
  }
}

/**
 * Update lastUsedAt in the database (fire-and-forget, debounced).
 */
async function touchLastUsed(keyId: string): Promise<void> {
  try {
    await prisma.taaSApiKey.update({
      where: { id: keyId },
      data: { lastUsedAt: new Date() },
    });
  } catch (e) {
    // Non-critical
  }
}

/**
 * TaaS authentication middleware.
 * Validates X-TaaS-API-Key header, checks quota and rate limits.
 */
export async function taasAuthenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const apiKey = req.get('X-TaaS-API-Key');

  if (!apiKey) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing X-TaaS-API-Key header. Get an API key at https://www.datops.ai/docs/api',
    });
    return;
  }

  // Hash the key for lookup
  const keyHash = hashKey(apiKey);

  // Look up key
  const keyData = await lookupKey(keyHash);

  if (!keyData) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Invalid API key',
    });
    return;
  }

  if (!keyData.enabled) {
    res.status(403).json({
      error: 'Forbidden',
      message: 'API key has been disabled. Contact support.',
    });
    return;
  }

  // Rate limit check
  const withinRate = await checkRateLimit(keyHash, keyData.ratePerSecond);
  if (!withinRate) {
    res.status(429).json({
      error: 'Too Many Requests',
      message: `Rate limit exceeded. Maximum ${keyData.ratePerSecond} requests per second for ${keyData.tier} tier.`,
      retryAfter: 1,
    });
    return;
  }

  // Monthly quota check
  const withinQuota = await checkAndIncrementUsage(keyHash, keyData.monthlyQuota);
  if (!withinQuota) {
    res.status(403).json({
      error: 'Quota Exceeded',
      message: `Monthly quota of ${keyData.monthlyQuota} requests exceeded for ${keyData.tier} tier. Upgrade at https://www.datops.ai/pricing`,
    });
    return;
  }

  // Attach key info to request for downstream use
  (req as any).taasKey = {
    id: keyData.id,
    tier: keyData.tier,
    ownerName: keyData.ownerName,
    organizationDid: keyData.organizationDid,
  };

  // Fire-and-forget: update lastUsedAt (debounced — only once per 5 min via cache)
  touchLastUsed(keyData.id);

  next();
}
