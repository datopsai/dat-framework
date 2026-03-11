// ============================================================================
// Personality Service — Per-org agent persona with Redis cache
// Pattern follows dlpService.ts: Redis → Prisma → defaults
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import {
  AgentPersonalityConfig,
  PersonalityTone,
  PersonalityVerbosity,
  DEFAULT_AGENT_PERSONALITY,
} from '../types';

const CACHE_KEY_PREFIX = 'dat:personality:policy:';
const CACHE_TTL = 300; // 5 minutes

// ============================================================================
// Policy Resolution
// ============================================================================

/**
 * Resolve agent personality for an organization.
 * Redis cache → Prisma fallback → defaults.
 */
export async function resolvePersonality(orgDid: string | undefined): Promise<AgentPersonalityConfig> {
  if (!orgDid) return DEFAULT_AGENT_PERSONALITY;

  try {
    // Check Redis cache
    const cached = await redis.get(`${CACHE_KEY_PREFIX}${orgDid}`);
    if (cached) {
      return JSON.parse(cached) as AgentPersonalityConfig;
    }

    // Query database
    const record = await (prisma as any).agentPersonality.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!record) {
      // Cache the default so we don't keep querying DB
      await redis.set(
        `${CACHE_KEY_PREFIX}${orgDid}`,
        JSON.stringify(DEFAULT_AGENT_PERSONALITY),
        'EX', CACHE_TTL,
      );
      return DEFAULT_AGENT_PERSONALITY;
    }

    const personality: AgentPersonalityConfig = {
      enabled: record.enabled,
      agentName: record.agentName,
      tone: record.tone as PersonalityTone,
      verbosity: record.verbosity as PersonalityVerbosity,
      customInstructions: record.customInstructions,
    };

    // Cache the result
    await redis.set(
      `${CACHE_KEY_PREFIX}${orgDid}`,
      JSON.stringify(personality),
      'EX', CACHE_TTL,
    );

    return personality;
  } catch (err: any) {
    console.error('[DAT-Agent] Failed to load personality config, using defaults:', err.message);
    return DEFAULT_AGENT_PERSONALITY;
  }
}

// ============================================================================
// CRUD Operations (for admin API endpoints)
// ============================================================================

/**
 * Get the personality config for an organization (or defaults).
 */
export async function getPersonality(orgDid: string | undefined): Promise<AgentPersonalityConfig> {
  return resolvePersonality(orgDid);
}

/**
 * Create or update an org's agent personality.
 * Invalidates Redis cache on save.
 */
export async function upsertPersonality(
  orgDid: string,
  data: Partial<AgentPersonalityConfig>,
): Promise<AgentPersonalityConfig> {
  const record = await (prisma as any).agentPersonality.upsert({
    where: { organizationDid: orgDid },
    create: {
      organizationDid: orgDid,
      enabled: data.enabled ?? DEFAULT_AGENT_PERSONALITY.enabled,
      agentName: data.agentName ?? DEFAULT_AGENT_PERSONALITY.agentName,
      tone: data.tone ?? DEFAULT_AGENT_PERSONALITY.tone,
      verbosity: data.verbosity ?? DEFAULT_AGENT_PERSONALITY.verbosity,
      customInstructions: data.customInstructions ?? DEFAULT_AGENT_PERSONALITY.customInstructions,
    },
    update: {
      ...(data.enabled !== undefined && { enabled: data.enabled }),
      ...(data.agentName !== undefined && { agentName: data.agentName }),
      ...(data.tone !== undefined && { tone: data.tone }),
      ...(data.verbosity !== undefined && { verbosity: data.verbosity }),
      ...(data.customInstructions !== undefined && { customInstructions: data.customInstructions }),
    },
  });

  const personality: AgentPersonalityConfig = {
    enabled: record.enabled,
    agentName: record.agentName,
    tone: record.tone as PersonalityTone,
    verbosity: record.verbosity as PersonalityVerbosity,
    customInstructions: record.customInstructions,
  };

  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);

  return personality;
}

/**
 * Delete (reset to defaults) an org's agent personality.
 */
export async function deletePersonality(orgDid: string): Promise<void> {
  try {
    await (prisma as any).agentPersonality.delete({
      where: { organizationDid: orgDid },
    });
  } catch {
    // P2025: record not found — that's fine
  }
  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);
}
