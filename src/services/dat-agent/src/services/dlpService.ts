// ============================================================================
// DLP Service — Per-org PII policy resolution with Redis cache
// Pattern follows approvalPolicyService.ts: Redis → Prisma → defaults
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import {
  DlpPolicyConfig,
  DlpCategory,
  DlpScanResult,
  DEFAULT_DLP_POLICY,
  ALL_DLP_CATEGORIES,
  scanAndRedact,
} from '../lib/dlpFilter';

const CACHE_KEY_PREFIX = 'dat:dlp:policy:';
const CACHE_TTL = 300; // 5 minutes

// ============================================================================
// Policy Resolution
// ============================================================================

/**
 * Resolve DLP policy for an organization.
 * Redis cache → Prisma fallback → defaults.
 */
export async function resolveDlpPolicy(orgDid: string | undefined): Promise<DlpPolicyConfig> {
  if (!orgDid) return DEFAULT_DLP_POLICY;

  try {
    // Check Redis cache
    const cached = await redis.get(`${CACHE_KEY_PREFIX}${orgDid}`);
    if (cached) {
      return JSON.parse(cached) as DlpPolicyConfig;
    }

    // Query database
    const record = await (prisma as any).dlpPolicy.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!record) {
      // Cache the default so we don't keep querying DB
      await redis.set(
        `${CACHE_KEY_PREFIX}${orgDid}`,
        JSON.stringify(DEFAULT_DLP_POLICY),
        'EX', CACHE_TTL,
      );
      return DEFAULT_DLP_POLICY;
    }

    const policy: DlpPolicyConfig = {
      enabled: record.enabled,
      mode: record.mode as 'redact' | 'block',
      categories: record.categories as DlpCategory[],
      allowlist: record.allowlist as string[],
    };

    // Cache the result
    await redis.set(
      `${CACHE_KEY_PREFIX}${orgDid}`,
      JSON.stringify(policy),
      'EX', CACHE_TTL,
    );

    return policy;
  } catch (err: any) {
    console.error('[DAT-Agent] Failed to load DLP policy, using defaults:', err.message);
    return DEFAULT_DLP_POLICY;
  }
}

// ============================================================================
// CRUD Operations (for admin API endpoints)
// ============================================================================

/**
 * Get the DLP policy for an organization (or defaults).
 */
export async function getPolicy(orgDid: string | undefined): Promise<DlpPolicyConfig> {
  return resolveDlpPolicy(orgDid);
}

/**
 * Create or update an org's DLP policy.
 * Invalidates Redis cache on save.
 */
export async function upsertPolicy(
  orgDid: string,
  data: Partial<DlpPolicyConfig>,
): Promise<DlpPolicyConfig> {
  const record = await (prisma as any).dlpPolicy.upsert({
    where: { organizationDid: orgDid },
    create: {
      organizationDid: orgDid,
      enabled: data.enabled ?? DEFAULT_DLP_POLICY.enabled,
      mode: data.mode ?? DEFAULT_DLP_POLICY.mode,
      categories: data.categories ?? DEFAULT_DLP_POLICY.categories,
      allowlist: data.allowlist ?? DEFAULT_DLP_POLICY.allowlist,
    },
    update: {
      ...(data.enabled !== undefined && { enabled: data.enabled }),
      ...(data.mode !== undefined && { mode: data.mode }),
      ...(data.categories !== undefined && { categories: data.categories }),
      ...(data.allowlist !== undefined && { allowlist: data.allowlist }),
    },
  });

  const policy: DlpPolicyConfig = {
    enabled: record.enabled,
    mode: record.mode as 'redact' | 'block',
    categories: record.categories as DlpCategory[],
    allowlist: record.allowlist as string[],
  };

  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);

  return policy;
}

/**
 * Delete (reset to defaults) an org's DLP policy.
 */
export async function deletePolicy(orgDid: string): Promise<void> {
  try {
    await (prisma as any).dlpPolicy.delete({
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
 */
export function testScan(text: string, policy?: Partial<DlpPolicyConfig>): DlpScanResult {
  const effectivePolicy: DlpPolicyConfig = {
    ...DEFAULT_DLP_POLICY,
    ...policy,
  };
  return scanAndRedact(text, effectivePolicy);
}

// ============================================================================
// DLP Intercept Stats (for Governance Dashboard)
// ============================================================================

/**
 * Get aggregate DLP intercept stats for an organization.
 * Reads Redis counters populated by orchestrator.forwardDlpSiem().
 */
export async function getDlpInterceptStats(orgDid: string) {
  const today = new Date().toISOString().split('T')[0];
  const categories: DlpCategory[] = [...ALL_DLP_CATEGORIES];

  const pipeline = redis.pipeline();

  // Today's totals (indices 0-1)
  pipeline.get(`dat:dlp:intercept:daily:org:${orgDid}:${today}:redacted`);
  pipeline.get(`dat:dlp:intercept:daily:org:${orgDid}:${today}:blocked`);

  // Per-category today (indices 2 through 2+categories.length-1)
  for (const cat of categories) {
    pipeline.get(`dat:dlp:intercept:daily:org:${orgDid}:${today}:cat:${cat}`);
  }

  // 7-day trend (indices after categories, 2 per day)
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().split('T')[0];
    pipeline.get(`dat:dlp:intercept:daily:org:${orgDid}:${d}:redacted`);
    pipeline.get(`dat:dlp:intercept:daily:org:${orgDid}:${d}:blocked`);
  }

  const results = await pipeline.exec();
  if (!results) {
    return { todayRedacted: 0, todayBlocked: 0, todayTotal: 0, categoryBreakdown: {} as Record<string, number>, weeklyTrend: [] as Array<{ date: string; redacted: number; blocked: number; total: number }> };
  }

  let idx = 0;
  const todayRedacted = parseInt(results[idx++]?.[1] as string || '0', 10);
  const todayBlocked = parseInt(results[idx++]?.[1] as string || '0', 10);

  const categoryBreakdown: Record<string, number> = {};
  for (const cat of categories) {
    const count = parseInt(results[idx++]?.[1] as string || '0', 10);
    if (count > 0) categoryBreakdown[cat] = count;
  }

  const weeklyTrend: Array<{ date: string; redacted: number; blocked: number; total: number }> = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().split('T')[0];
    const redacted = parseInt(results[idx++]?.[1] as string || '0', 10);
    const blocked = parseInt(results[idx++]?.[1] as string || '0', 10);
    weeklyTrend.push({ date: d, redacted, blocked, total: redacted + blocked });
  }

  return {
    todayRedacted,
    todayBlocked,
    todayTotal: todayRedacted + todayBlocked,
    categoryBreakdown,
    weeklyTrend,
  };
}
