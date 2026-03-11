// ============================================================================
// Token Budget Service — Per-org LLM cost budget resolution with Redis cache
// Pattern follows dlpService.ts: Redis → Prisma → defaults
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { TokenBudgetConfig, DEFAULT_TOKEN_BUDGET } from './llmRateLimitManager';

const CACHE_KEY_PREFIX = 'dat:llm:cost:budget:';
const CACHE_TTL = 300; // 5 minutes

// ============================================================================
// Policy Resolution
// ============================================================================

/**
 * Resolve token budget config for an organization.
 * Redis cache → Prisma fallback → defaults.
 */
export async function resolveTokenBudget(orgDid: string | undefined): Promise<TokenBudgetConfig> {
  if (!orgDid) return DEFAULT_TOKEN_BUDGET;

  try {
    // Check Redis cache
    const cached = await redis.get(`${CACHE_KEY_PREFIX}${orgDid}`);
    if (cached) {
      return JSON.parse(cached) as TokenBudgetConfig;
    }

    // Query database
    const record = await (prisma as any).llmBudget.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!record) {
      // Cache the default so we don't keep querying DB
      await redis.set(
        `${CACHE_KEY_PREFIX}${orgDid}`,
        JSON.stringify(DEFAULT_TOKEN_BUDGET),
        'EX', CACHE_TTL,
      );
      return DEFAULT_TOKEN_BUDGET;
    }

    const budget: TokenBudgetConfig = {
      enabled: record.enabled,
      agentDailyLimit: parseFloat(record.agentDailyLimit) || 0,
      orgDailyLimit: parseFloat(record.orgDailyLimit) || 0,
      orgMonthlyLimit: parseFloat(record.orgMonthlyLimit) || 0,
      alertChannels: record.alertChannels as string[],
      hardLimit: record.hardLimit,
    };

    // Cache the result
    await redis.set(
      `${CACHE_KEY_PREFIX}${orgDid}`,
      JSON.stringify(budget),
      'EX', CACHE_TTL,
    );

    return budget;
  } catch (err: any) {
    console.error('[DAT-Agent] Failed to load token budget, using defaults:', err.message);
    return DEFAULT_TOKEN_BUDGET;
  }
}

// ============================================================================
// CRUD Operations (for admin API endpoints)
// ============================================================================

/**
 * Get the token budget config for an organization (or defaults).
 */
export async function getBudget(orgDid: string | undefined): Promise<TokenBudgetConfig> {
  return resolveTokenBudget(orgDid);
}

/**
 * Create or update an org's token budget.
 * Invalidates Redis cache on save.
 */
export async function upsertBudget(
  orgDid: string,
  data: Partial<TokenBudgetConfig>,
): Promise<TokenBudgetConfig> {
  const record = await (prisma as any).llmBudget.upsert({
    where: { organizationDid: orgDid },
    create: {
      organizationDid: orgDid,
      enabled: data.enabled ?? DEFAULT_TOKEN_BUDGET.enabled,
      agentDailyLimit: data.agentDailyLimit ?? DEFAULT_TOKEN_BUDGET.agentDailyLimit,
      orgDailyLimit: data.orgDailyLimit ?? DEFAULT_TOKEN_BUDGET.orgDailyLimit,
      orgMonthlyLimit: data.orgMonthlyLimit ?? DEFAULT_TOKEN_BUDGET.orgMonthlyLimit,
      alertChannels: data.alertChannels ?? DEFAULT_TOKEN_BUDGET.alertChannels,
      hardLimit: data.hardLimit ?? DEFAULT_TOKEN_BUDGET.hardLimit,
    },
    update: {
      ...(data.enabled !== undefined && { enabled: data.enabled }),
      ...(data.agentDailyLimit !== undefined && { agentDailyLimit: data.agentDailyLimit }),
      ...(data.orgDailyLimit !== undefined && { orgDailyLimit: data.orgDailyLimit }),
      ...(data.orgMonthlyLimit !== undefined && { orgMonthlyLimit: data.orgMonthlyLimit }),
      ...(data.alertChannels !== undefined && { alertChannels: data.alertChannels }),
      ...(data.hardLimit !== undefined && { hardLimit: data.hardLimit }),
    },
  });

  const budget: TokenBudgetConfig = {
    enabled: record.enabled,
    agentDailyLimit: parseFloat(record.agentDailyLimit) || 0,
    orgDailyLimit: parseFloat(record.orgDailyLimit) || 0,
    orgMonthlyLimit: parseFloat(record.orgMonthlyLimit) || 0,
    alertChannels: record.alertChannels as string[],
    hardLimit: record.hardLimit,
  };

  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);

  return budget;
}

/**
 * Delete (reset to defaults) an org's token budget.
 */
export async function deleteBudget(orgDid: string): Promise<void> {
  try {
    await (prisma as any).llmBudget.delete({
      where: { organizationDid: orgDid },
    });
  } catch {
    // P2025: record not found — that's fine
  }
  // Invalidate cache
  await redis.del(`${CACHE_KEY_PREFIX}${orgDid}`);
}
