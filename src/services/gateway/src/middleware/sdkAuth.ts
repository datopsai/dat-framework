// ============================================================================
// SDK API Key Authentication Middleware
// Validates dat_xxx API keys from Agent SDKs (TypeScript + Python).
// Uses SHA-256 hashed keys, Redis-cached lookups, per-key rate limiting.
// Pattern adapted from reputation/src/middleware/taasAuth.ts
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { createHash } from 'crypto';
import { logger } from '../index';

// ioredis ESM shim (gateway is CJS)
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

// ─── Config ─────────────────────────────────────────────────────────────────

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// Redis key prefixes
const KEY_CACHE_PREFIX = 'dat:sdk:key:';   // Cached key lookups (5 min TTL)
const RATE_PREFIX = 'dat:sdk:rate:';       // Per-second rate limiter

const KEY_CACHE_TTL = 300;  // 5 minutes
const RATE_LIMIT = 20;      // 20 req/s default
const RATE_WINDOW = 1;      // 1-second window

let redis: InstanceType<typeof Redis> | null = null;

function getRedis() {
  if (!redis) {
    redis = new Redis(REDIS_URL);
    redis.on('error', (err: Error) => {
      logger.warn('SDK auth Redis error (non-fatal):', err.message);
    });
  }
  return redis;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * SHA-256 hash an API key for lookup/caching.
 */
function hashKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Extract API key from request headers.
 * Accepts both formats:
 *   - X-API-Key: dat_xxx  (TypeScript SDK)
 *   - Authorization: Bearer dat_xxx  (Python SDK)
 */
function extractApiKey(req: Request): string | null {
  // Check X-API-Key first (TypeScript SDK)
  const xApiKey = req.get('X-API-Key');
  if (xApiKey) return xApiKey;

  // Check Authorization: Bearer (Python SDK)
  const authHeader = req.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  return null;
}

/**
 * Look up an SDK API key by hash.
 * Redis cache → agent-registry internal endpoint fallback.
 */
async function lookupKey(keyHash: string): Promise<{
  agentDid: string;
  organizationDid: string;
  permissions: string[];
  enabled: boolean;
  agentName: string;
  keyId: string;
} | null> {
  const r = getRedis();

  // Try Redis cache first
  const cacheKey = `${KEY_CACHE_PREFIX}${keyHash}`;
  try {
    const cached = await r.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
  } catch {
    // Redis error — fall through to HTTP
  }

  // HTTP fallback: call agent-registry internal endpoint
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    const res = await fetch(
      `${AGENT_REGISTRY_URL}/api/v1/agents/internal/by-key-hash/${keyHash}`,
      {
        method: 'GET',
        headers: { 'X-Admin-Secret': ADMIN_SECRET },
        signal: controller.signal,
      }
    );
    clearTimeout(timeout);

    if (!res.ok) {
      // 404 = key not found, 403 = revoked/expired/disabled
      if (res.status === 404 || res.status === 403) {
        return null;
      }
      return null;
    }

    const body = await res.json() as any;
    const data = body.data;

    if (!data || !data.agentDid) {
      return null;
    }

    // Cache in Redis
    try {
      await r.set(cacheKey, JSON.stringify(data), 'EX', KEY_CACHE_TTL);
    } catch {
      // Non-critical
    }

    return data;
  } catch (err) {
    logger.error('SDK key lookup failed:', (err as Error).message);
    return null;
  }
}

/**
 * Check per-second rate limit.
 */
async function checkRateLimit(keyHash: string): Promise<boolean> {
  const r = getRedis();
  const rateKey = `${RATE_PREFIX}${keyHash}`;
  try {
    const current = await r.incr(rateKey);
    if (current === 1) {
      await r.expire(rateKey, RATE_WINDOW);
    }
    return current <= RATE_LIMIT;
  } catch {
    // Redis error — fail open
    return true;
  }
}

// ─── Middleware ──────────────────────────────────────────────────────────────

export interface SdkAgent {
  agentDid: string;
  organizationDid: string;
  permissions: string[];
  agentName: string;
  keyId: string;
}

/**
 * SDK authentication middleware.
 * Validates API key from X-API-Key or Authorization: Bearer header.
 * Attaches req.sdkAgent on success.
 */
export async function sdkAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const apiKey = extractApiKey(req);

  if (!apiKey) {
    res.status(401).json({
      error: 'MISSING_API_KEY',
      message: 'Missing API key. Include X-API-Key or Authorization: Bearer header.',
    });
    return;
  }

  // Hash for lookup
  const keyHash = hashKey(apiKey);

  // Look up key
  const keyData = await lookupKey(keyHash);

  if (!keyData) {
    res.status(401).json({
      error: 'INVALID_API_KEY',
      message: 'Invalid or expired API key.',
    });
    return;
  }

  if (!keyData.enabled) {
    res.status(403).json({
      error: 'AGENT_DISABLED',
      message: 'Agent account is disabled.',
    });
    return;
  }

  // Rate limit
  const withinRate = await checkRateLimit(keyHash);
  if (!withinRate) {
    res.status(429).json({
      error: 'RATE_LIMIT_EXCEEDED',
      message: `Rate limit exceeded. Maximum ${RATE_LIMIT} requests per second.`,
      retryAfter: 1,
    });
    return;
  }

  // Attach agent info to request
  (req as any).sdkAgent = {
    agentDid: keyData.agentDid,
    organizationDid: keyData.organizationDid,
    permissions: keyData.permissions,
    agentName: keyData.agentName,
    keyId: keyData.keyId,
  } as SdkAgent;

  next();
}
