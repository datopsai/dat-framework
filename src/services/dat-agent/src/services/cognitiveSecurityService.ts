// ============================================================================
// Cognitive Security Service — Per-org prompt injection policy resolution
// Pattern follows dlpService.ts: Redis → Prisma → defaults
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import {
  CognitiveSecurityPolicyConfig,
  InjectionCategory,
  CognitiveSecurityMode,
  SensitivityLevel,
  CognitiveScanResult,
  DEFAULT_COGNITIVE_POLICY,
  scanForInjections,
} from '../lib/cognitiveGuard';

const CACHE_KEY_PREFIX = 'dat:cognitive:policy:';
const CACHE_TTL = 300; // 5 minutes

// ============================================================================
// Policy Resolution
// ============================================================================

/**
 * Resolve cognitive security policy for an organization.
 * Redis cache → Prisma fallback → defaults.
 */
export async function resolveCognitivePolicy(orgDid: string | undefined): Promise<CognitiveSecurityPolicyConfig> {
  if (!orgDid) return DEFAULT_COGNITIVE_POLICY;

  try {
    // Check Redis cache
    const cached = await redis.get(`${CACHE_KEY_PREFIX}${orgDid}`);
    if (cached) {
      return JSON.parse(cached) as CognitiveSecurityPolicyConfig;
    }

    // Query database
    const record = await (prisma as any).cognitiveSecurityPolicy.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!record) {
      // Cache the default so we don't keep querying DB
      await redis.set(
        `${CACHE_KEY_PREFIX}${orgDid}`,
        JSON.stringify(DEFAULT_COGNITIVE_POLICY),
        'EX', CACHE_TTL,
      );
      return DEFAULT_COGNITIVE_POLICY;
    }

    const policy: CognitiveSecurityPolicyConfig = {
      enabled: record.enabled,
      mode: record.mode as CognitiveSecurityMode,
      categories: record.categories as InjectionCategory[],
      sensitivity: record.sensitivity as SensitivityLevel,
      allowlist: record.allowlist as string[],
      llmClassifierEnabled: record.llmClassifierEnabled ?? false,
    };

    // Cache the result
    await redis.set(
      `${CACHE_KEY_PREFIX}${orgDid}`,
      JSON.stringify(policy),
      'EX', CACHE_TTL,
    );

    return policy;
  } catch (err: any) {
    console.error('[DAT-Agent] Failed to load cognitive security policy, using defaults:', err.message);
    return DEFAULT_COGNITIVE_POLICY;
  }
}

// ============================================================================
// CRUD Operations (for admin API endpoints)
// ============================================================================

/**
 * Get the cognitive security policy for an organization (or defaults).
 */
export async function getPolicy(orgDid: string | undefined): Promise<CognitiveSecurityPolicyConfig> {
  return resolveCognitivePolicy(orgDid);
}

/**
 * Create or update an org's cognitive security policy.
 * Invalidates Redis cache on save.
 */
export async function upsertPolicy(
  orgDid: string,
  data: Partial<CognitiveSecurityPolicyConfig>,
): Promise<CognitiveSecurityPolicyConfig> {
  const record = await (prisma as any).cognitiveSecurityPolicy.upsert({
    where: { organizationDid: orgDid },
    create: {
      organizationDid: orgDid,
      enabled: data.enabled ?? DEFAULT_COGNITIVE_POLICY.enabled,
      mode: data.mode ?? DEFAULT_COGNITIVE_POLICY.mode,
      categories: data.categories ?? DEFAULT_COGNITIVE_POLICY.categories,
      sensitivity: data.sensitivity ?? DEFAULT_COGNITIVE_POLICY.sensitivity,
      allowlist: data.allowlist ?? DEFAULT_COGNITIVE_POLICY.allowlist,
      llmClassifierEnabled: data.llmClassifierEnabled ?? false,
    },
    update: {
      ...(data.enabled !== undefined && { enabled: data.enabled }),
      ...(data.mode !== undefined && { mode: data.mode }),
      ...(data.categories !== undefined && { categories: data.categories }),
      ...(data.sensitivity !== undefined && { sensitivity: data.sensitivity }),
      ...(data.allowlist !== undefined && { allowlist: data.allowlist }),
      ...(data.llmClassifierEnabled !== undefined && { llmClassifierEnabled: data.llmClassifierEnabled }),
    },
  });

  const policy: CognitiveSecurityPolicyConfig = {
    enabled: record.enabled,
    mode: record.mode as CognitiveSecurityMode,
    categories: record.categories as InjectionCategory[],
    sensitivity: record.sensitivity as SensitivityLevel,
    allowlist: record.allowlist as string[],
    llmClassifierEnabled: record.llmClassifierEnabled ?? false,
  };

  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);

  return policy;
}

/**
 * Delete (reset to defaults) an org's cognitive security policy.
 */
export async function deletePolicy(orgDid: string): Promise<void> {
  try {
    await (prisma as any).cognitiveSecurityPolicy.delete({
      where: { organizationDid: orgDid },
    });
  } catch {
    // P2025: record not found — that's fine
  }
  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);
}

/**
 * Test-scan sample text against a policy (for admin preview).
 * If policy override is provided, merges with defaults.
 */
export function testScan(text: string, policy?: Partial<CognitiveSecurityPolicyConfig>): CognitiveScanResult {
  const effectivePolicy: CognitiveSecurityPolicyConfig = {
    ...DEFAULT_COGNITIVE_POLICY,
    ...policy,
  };
  return scanForInjections(text, effectivePolicy);
}
