// ============================================================================
// Shadow Agent Detection Middleware
// Detects unregistered agents attempting to interact with the platform.
// Records fingerprint data for admin review. Observe-first mode by default
// (does NOT block unless explicitly blocklisted via admin action).
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { logger } from '../index';

// ioredis ESM shim (CJS compat)
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://localhost:3015';
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

// ============================================================================
// Constants
// ============================================================================

const SIGHTING_TTL = 7 * 24 * 60 * 60; // 7 days
const MAX_SIGHTINGS = 100;
const AGENT_CACHE_TTL = 60; // 1 min cache for known agents

// Redis key patterns
const KEY_SIGHTINGS = (did: string) => `dat:shadow:sighting:${did}`;
const KEY_AGENTS = 'dat:shadow:agents';
const KEY_FINGERPRINT = (did: string) => `dat:shadow:fingerprint:${did}`;
const KEY_KNOWN = (did: string) => `dat:shadow:known:${did}`;

// ============================================================================
// Types
// ============================================================================

export interface ShadowSighting {
  timestamp: string;
  ip: string;
  userAgent: string;
  method: string;
  path: string;
  hasSignature: boolean;
  hasSessionToken: boolean;
}

export interface ShadowFingerprint {
  firstSeen: string;
  lastSeen: string;
  sightingCount: number;
  uniqueIPs: string[];
  uniqueUAs: string[];
  hasValidSig: boolean;
  blockedAt: string | null;
}

export interface ShadowAgent {
  did: string;
  fingerprint: ShadowFingerprint;
  riskScore: number;
}

export interface ShadowProfile {
  did: string;
  fingerprint: ShadowFingerprint;
  riskScore: number;
  recentSightings: ShadowSighting[];
}

// ============================================================================
// Middleware: Shadow Agent Detector
// Runs BEFORE verifyIdentity on MCP/A2A routes.
// Checks X-DAT-Agent-DID header, looks up in agent-registry (Redis-cached).
// If agent NOT found, records shadow sighting in Redis.
// If agent is blocked (blockedAt set), returns 403 immediately.
// Does NOT block by default -- observe-first mode.
// ============================================================================

export async function shadowDetector(req: Request, res: Response, next: NextFunction) {
  try {
    const agentDid = req.get('X-DAT-Agent-DID');

    // No DID header — let verifyIdentity handle the 401
    if (!agentDid) {
      next();
      return;
    }

    // Check if this is a known registered agent (Redis cache first)
    const cached = await redis.get(KEY_KNOWN(agentDid));
    if (cached === '1') {
      // Known agent — pass through
      next();
      return;
    }

    // Look up in agent-registry
    let isRegistered = false;
    try {
      const response = await fetch(`${AGENT_REGISTRY_URL}/api/v1/agents/${agentDid}`, {
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        isRegistered = true;
        // Cache known agent for 60s
        await redis.set(KEY_KNOWN(agentDid), '1', 'EX', AGENT_CACHE_TTL);
      }
    } catch (err: any) {
      // Agent-registry unavailable — allow through (fail-open for registered agent check)
      logger.warn('Shadow detector: agent-registry lookup failed', {
        agentDid,
        error: err.message,
      });
      next();
      return;
    }

    if (isRegistered) {
      next();
      return;
    }

    // --- Shadow agent detected ---

    // Check if blocked
    const blockedAt = await redis.hget(KEY_FINGERPRINT(agentDid), 'blockedAt');
    if (blockedAt && blockedAt !== 'null') {
      logger.warn('Shadow agent BLOCKED', { agentDid, blockedAt });
      res.status(403).json({
        success: false,
        error: {
          code: 'SHADOW_AGENT_BLOCKED',
          message: 'This agent has been blocked by platform administrators',
        },
      });
      return;
    }

    // Record sighting (fire-and-forget — don't block the request)
    const sighting: ShadowSighting = {
      timestamp: new Date().toISOString(),
      ip: req.ip || 'unknown',
      userAgent: req.get('user-agent') || 'unknown',
      method: req.method,
      path: req.path,
      hasSignature: !!req.get('X-DAT-Signature'),
      hasSessionToken: !!req.get('X-DAT-Session-Token'),
    };

    recordShadowSighting(agentDid, sighting).catch((err) => {
      logger.error('Failed to record shadow sighting', { agentDid, error: err.message });
    });

    logger.info('Shadow agent detected (observe mode)', {
      agentDid,
      ip: sighting.ip,
      path: sighting.path,
    });

    // Forward SIEM event (fire-and-forget)
    forwardShadowSiemEvent(agentDid, 'shadow_agent_detected', 5, {
      ip: sighting.ip,
      userAgent: sighting.userAgent,
      method: sighting.method,
      path: sighting.path,
      hasSignature: sighting.hasSignature,
    });

    // Pass through — observe-first mode
    next();
  } catch (err: any) {
    // Shadow detection failure should never block legitimate traffic
    logger.error('Shadow detector error (allowing through)', { error: err.message });
    next();
  }
}

// ============================================================================
// Record a Shadow Sighting
// ============================================================================

export async function recordShadowSighting(did: string, sighting: ShadowSighting): Promise<void> {
  const pipeline = redis.pipeline();
  const now = new Date().toISOString();

  // Add sighting to list (capped at MAX_SIGHTINGS)
  pipeline.lpush(KEY_SIGHTINGS(did), JSON.stringify(sighting));
  pipeline.ltrim(KEY_SIGHTINGS(did), 0, MAX_SIGHTINGS - 1);
  pipeline.expire(KEY_SIGHTINGS(did), SIGHTING_TTL);

  // Add to shadow agents set
  pipeline.sadd(KEY_AGENTS, did);

  await pipeline.exec();

  // Update fingerprint hash
  const existing = await redis.hgetall(KEY_FINGERPRINT(did));
  const firstSeen = existing.firstSeen || now;
  const existingIPs: string[] = existing.uniqueIPs ? JSON.parse(existing.uniqueIPs) : [];
  const existingUAs: string[] = existing.uniqueUAs ? JSON.parse(existing.uniqueUAs) : [];
  const sightingCount = existing.sightingCount ? parseInt(existing.sightingCount) + 1 : 1;

  // Add unique IP and UA
  if (sighting.ip && !existingIPs.includes(sighting.ip)) {
    existingIPs.push(sighting.ip);
    // Cap at 50 unique IPs to prevent unbounded growth
    if (existingIPs.length > 50) existingIPs.shift();
  }
  if (sighting.userAgent && !existingUAs.includes(sighting.userAgent)) {
    existingUAs.push(sighting.userAgent);
    if (existingUAs.length > 50) existingUAs.shift();
  }

  const hasValidSig = existing.hasValidSig === 'true' || sighting.hasSignature;

  await redis.hmset(KEY_FINGERPRINT(did), {
    firstSeen,
    lastSeen: now,
    sightingCount: sightingCount.toString(),
    uniqueIPs: JSON.stringify(existingIPs),
    uniqueUAs: JSON.stringify(existingUAs),
    hasValidSig: hasValidSig.toString(),
    blockedAt: existing.blockedAt || 'null',
  });
  await redis.expire(KEY_FINGERPRINT(did), SIGHTING_TTL);
}

// ============================================================================
// Get All Shadow Agent DIDs with Profiles
// ============================================================================

export async function getShadowAgents(): Promise<ShadowAgent[]> {
  const dids = await redis.smembers(KEY_AGENTS);
  const agents: ShadowAgent[] = [];

  for (const did of dids) {
    const raw = await redis.hgetall(KEY_FINGERPRINT(did));
    if (!raw.firstSeen) {
      // Stale entry — fingerprint expired but DID still in set
      await redis.srem(KEY_AGENTS, did);
      continue;
    }

    const fingerprint = parseFingerprint(raw);
    agents.push({
      did,
      fingerprint,
      riskScore: computeRiskScore(fingerprint),
    });
  }

  // Sort by risk score descending
  agents.sort((a, b) => b.riskScore - a.riskScore);
  return agents;
}

// ============================================================================
// Get Detailed Shadow Profile with Recent Sightings
// ============================================================================

export async function getShadowProfile(did: string): Promise<ShadowProfile | null> {
  const raw = await redis.hgetall(KEY_FINGERPRINT(did));
  if (!raw.firstSeen) return null;

  const fingerprint = parseFingerprint(raw);

  // Get recent sightings
  const rawSightings = await redis.lrange(KEY_SIGHTINGS(did), 0, MAX_SIGHTINGS - 1);
  const recentSightings: ShadowSighting[] = rawSightings.map((s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  }).filter(Boolean);

  return {
    did,
    fingerprint,
    riskScore: computeRiskScore(fingerprint),
    recentSightings,
  };
}

// ============================================================================
// Block a Shadow Agent
// ============================================================================

export async function blockShadowAgent(did: string): Promise<void> {
  const now = new Date().toISOString();
  await redis.hset(KEY_FINGERPRINT(did), 'blockedAt', now);
  logger.info('Shadow agent blocked', { did, blockedAt: now });
}

// ============================================================================
// Clear / Dismiss Shadow Agent Data
// ============================================================================

export async function clearShadowAgent(did: string): Promise<void> {
  const pipeline = redis.pipeline();
  pipeline.del(KEY_SIGHTINGS(did));
  pipeline.del(KEY_FINGERPRINT(did));
  pipeline.srem(KEY_AGENTS, did);
  await pipeline.exec();
  logger.info('Shadow agent data cleared', { did });
}

// ============================================================================
// Compute Risk Score (0-100)
// ============================================================================

function computeRiskScore(fingerprint: ShadowFingerprint): number {
  const { sightingCount, uniqueIPs, hasValidSig, firstSeen, lastSeen } = fingerprint;

  // Frequency: 10+ sightings = 20 pts
  const frequencyScore = Math.min(sightingCount / 10, 1) * 20;

  // Multiple IPs: 15 pts
  const multipleIPScore = uniqueIPs.length > 1 ? 15 : 0;

  // Many IPs: additional 15 pts
  const manyIPScore = uniqueIPs.length > 5 ? 15 : 0;

  // No valid signature: 20 pts
  const noSigScore = hasValidSig ? 0 : 20;

  // Persistent (>7 days since first seen): 15 pts
  const daysSinceFirst = (Date.now() - new Date(firstSeen).getTime()) / (1000 * 60 * 60 * 24);
  const persistentScore = daysSinceFirst > 7 ? 15 : 0;

  // Actively probing (last seen within 1 hour): 15 pts
  const hoursSinceLastSeen = (Date.now() - new Date(lastSeen).getTime()) / (1000 * 60 * 60);
  const activeScore = hoursSinceLastSeen < 1 ? 15 : 0;

  const total = frequencyScore + multipleIPScore + manyIPScore + noSigScore + persistentScore + activeScore;
  return Math.min(100, Math.round(total));
}

// ============================================================================
// Internal Helpers
// ============================================================================

function parseFingerprint(raw: Record<string, string>): ShadowFingerprint {
  return {
    firstSeen: raw.firstSeen || '',
    lastSeen: raw.lastSeen || '',
    sightingCount: parseInt(raw.sightingCount || '0'),
    uniqueIPs: raw.uniqueIPs ? JSON.parse(raw.uniqueIPs) : [],
    uniqueUAs: raw.uniqueUAs ? JSON.parse(raw.uniqueUAs) : [],
    hasValidSig: raw.hasValidSig === 'true',
    blockedAt: raw.blockedAt === 'null' ? null : raw.blockedAt || null,
  };
}

function forwardShadowSiemEvent(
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
