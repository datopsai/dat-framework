// ============================================================================
// LLM Rate Limit Manager — Token-Budget-Aware Call Queue + Cost Tracking
// Reads Anthropic's ratelimit response headers to proactively gate API calls.
// Prevents 429 cascades when multiple agents (Atlas/Scout/Herald) run in parallel.
//
// Cost Tracking (Token FinOps):
//   Every LLM call's token usage is converted to USD cost and attributed to
//   the org + agent that initiated the task. Per-org/per-agent daily/monthly
//   Redis counters mirror the x402 spend aggregation pattern exactly.
//   Budget enforcement optionally blocks LLM calls when limits are exceeded.
//
// Strategy:
//   > 20K tokens remaining: free-fire (no gating)
//   5K-20K tokens remaining: serialize to 1 concurrent call via Redis semaphore
//   < 5K tokens remaining: sleep until the rate limit window resets
//   No data yet (first call): pass through, learn budget from response
// ============================================================================

import { redis } from '../lib/redis';
import { LLMGenerateResult } from '../types';
import { logger } from '../index';

// Redis keys — rate limiting
const KEY_REMAINING = 'dat:llm:remaining';       // tokens remaining (from Anthropic headers)
const KEY_RESET = 'dat:llm:reset';               // epoch seconds when budget resets
const KEY_SEMAPHORE = 'dat:llm:semaphore';        // NX lock for serializing calls
const KEY_METRICS = 'dat:llm:metrics';            // rolling call history (LPUSH/LTRIM)

// Redis keys — cost tracking (mirrors x402 pattern)
const COST_PREFIX = 'dat:llm:cost:';
const dailyAgentCostKey = (agentDid: string, date: string) => `${COST_PREFIX}daily:agent:${agentDid}:${date}`;
const dailyOrgCostKey = (orgDid: string, date: string) => `${COST_PREFIX}daily:org:${orgDid}:${date}`;
const monthlyOrgCostKey = (orgDid: string, month: string) => `${COST_PREFIX}monthly:org:${orgDid}:${month}`;
const agentStatsKey = (agentDid: string) => `${COST_PREFIX}agent:${agentDid}`;
const orgStatsKey = (orgDid: string) => `${COST_PREFIX}org:${orgDid}`;
const budgetKey = (orgDid: string) => `${COST_PREFIX}budget:${orgDid}`;
const alertCooldownKey = (orgDid: string, alertType: string) => `${COST_PREFIX}alert-cooldown:${orgDid}:${alertType}`;
const alertsKey = (orgDid: string) => `${COST_PREFIX}alerts:${orgDid}`;

// LLM pricing (USD per 1M tokens)
// See: https://docs.anthropic.com/en/docs/about-claude/pricing
export const LLM_PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  // Haiku 4.5 (default)
  'claude-haiku-4-5-20251001': { input: 0.80, output: 4.00, cacheRead: 0.08, cacheWrite: 1.00 },
  // Sonnet 4
  'claude-sonnet-4-20250514': { input: 3.00, output: 15.00, cacheRead: 0.30, cacheWrite: 3.75 },
  // Opus 4
  'claude-opus-4-20250514': { input: 15.00, output: 75.00, cacheRead: 1.50, cacheWrite: 18.75 },
  // Fallback for unknown models
  'default': { input: 3.00, output: 15.00, cacheRead: 0.30, cacheWrite: 3.75 },
};

/**
 * Calculate USD cost from token counts and model.
 */
export function calculateCostUSD(
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  model: string,
): number {
  const pricing = LLM_PRICING[model] || LLM_PRICING['default'];
  const cost =
    (inputTokens * pricing.input / 1_000_000) +
    (outputTokens * pricing.output / 1_000_000) +
    (cacheReadTokens * pricing.cacheRead / 1_000_000) +
    (cacheWriteTokens * pricing.cacheWrite / 1_000_000);
  return cost;
}

// Budget enforcement config
export interface TokenBudgetConfig {
  enabled: boolean;
  agentDailyLimit: number;   // USD — 0 = no limit
  orgDailyLimit: number;     // USD — 0 = no limit
  orgMonthlyLimit: number;   // USD — 0 = no limit
  alertChannels: string[];   // ['telegram', 'slack', 'siem']
  hardLimit: boolean;        // true = block LLM calls, false = alert only
}

export const DEFAULT_TOKEN_BUDGET: TokenBudgetConfig = {
  enabled: false,
  agentDailyLimit: 0,
  orgDailyLimit: 0,
  orgMonthlyLimit: 0,
  alertChannels: [],
  hardLimit: false,
};

// Budget exceeded error
export class BudgetExceededError extends Error {
  public alertType: string;
  public currentSpend: number;
  public limit: number;

  constructor(alertType: string, currentSpend: number, limit: number) {
    super(`LLM budget exceeded: ${alertType} — current $${currentSpend.toFixed(4)}, limit $${limit.toFixed(4)}`);
    this.name = 'BudgetExceededError';
    this.alertType = alertType;
    this.currentSpend = currentSpend;
    this.limit = limit;
  }
}

// Thresholds (tunable)
const FREE_FIRE_THRESHOLD = 20000;   // Above this: all calls pass immediately
const SERIALIZE_THRESHOLD = 5000;    // Below this: wait for reset window
const SEMAPHORE_TTL = 120;           // Semaphore auto-expires after 120s (crash safety)
const POLL_INTERVAL_MS = 200;        // How often to check semaphore availability
const MAX_WAIT_MS = 65000;           // Max wait before giving up (slightly over 1 minute)

export class LLMRateLimitManager {
  private static instance: LLMRateLimitManager;
  private holdsSemaphore = false;

  // Per-task context for cost attribution (set by orchestrator before each task)
  private currentOrgDid: string | undefined;
  private currentAgentDid: string | undefined;
  private currentBudget: TokenBudgetConfig | null = null;

  private constructor() {}

  static getInstance(): LLMRateLimitManager {
    if (!LLMRateLimitManager.instance) {
      LLMRateLimitManager.instance = new LLMRateLimitManager();
    }
    return LLMRateLimitManager.instance;
  }

  /**
   * Set per-task context for cost attribution.
   * Called by orchestrator at the start of each task (alongside DLP/cognitive policy resolution).
   */
  setTaskContext(orgDid: string | undefined, agentDid: string | undefined, budget: TokenBudgetConfig | null): void {
    this.currentOrgDid = orgDid;
    this.currentAgentDid = agentDid;
    this.currentBudget = budget;
  }

  /**
   * Clear per-task context (called in orchestrator finally block).
   */
  clearTaskContext(): void {
    this.currentOrgDid = undefined;
    this.currentAgentDid = undefined;
    this.currentBudget = null;
  }

  /**
   * Acquire a call slot before making an LLM API call.
   * Blocks if token budget is low, serializes if medium, passes through if high.
   * Throws BudgetExceededError if org/agent has exceeded cost limits (hardLimit mode).
   */
  async acquireSlot(taskId: string): Promise<void> {
    // Budget enforcement: check org/agent cost limits before allowing the LLM call
    if (this.currentBudget?.enabled && this.currentBudget.hardLimit) {
      await this.checkBudgetLimits(taskId);
    }

    const [remainingStr, resetStr] = await redis.mget(KEY_REMAINING, KEY_RESET);
    const rawRemaining = remainingStr ? parseInt(remainingStr, 10) : null;
    const resetEpoch = resetStr ? parseFloat(resetStr) : null;

    // First call ever — no budget data yet, pass through
    if (rawRemaining === null) {
      return;
    }

    // Apply 20% safety margin — Anthropic rounds tokens to nearest 1K,
    // and concurrent Redis reads may see stale values between calls.
    const remaining = Math.floor(rawRemaining * 0.8);

    // Free-fire: budget is healthy
    if (remaining > FREE_FIRE_THRESHOLD) {
      return;
    }

    // Budget is critically low — wait for reset window
    if (remaining < SERIALIZE_THRESHOLD) {
      const waitMs = this.calculateWaitMs(resetEpoch);
      if (waitMs > 0) {
        logger.info('LLM rate limit: waiting for reset', {
          taskId,
          remaining,
          waitMs: Math.round(waitMs),
          resetAt: resetEpoch ? new Date(resetEpoch * 1000).toISOString() : 'unknown',
        });
        await this.sleep(Math.min(waitMs, MAX_WAIT_MS));
      }
      return;
    }

    // Medium budget — serialize calls via semaphore (only 1 concurrent)
    const acquired = await this.tryAcquireSemaphore();
    if (acquired) {
      logger.info('LLM rate limit: serializing — budget low', {
        taskId, remaining,
      });
      return;
    }

    // Someone else holds the semaphore — wait for it
    logger.info('LLM rate limit: waiting for semaphore', {
      taskId, remaining,
    });
    await this.waitForSemaphore(taskId);
  }

  /**
   * Record usage after an LLM API call completes.
   * Updates Redis budget from Anthropic response headers, releases semaphore,
   * and tracks per-org/per-agent cost attribution.
   */
  async recordUsage(result: LLMGenerateResult): Promise<void> {
    // Update budget from Anthropic response headers
    if (result.rateLimitTokensRemaining !== undefined && !isNaN(result.rateLimitTokensRemaining)) {
      await redis.set(KEY_REMAINING, result.rateLimitTokensRemaining.toString(), 'EX', 120);
    }
    if (result.rateLimitTokensReset !== undefined && !isNaN(result.rateLimitTokensReset)) {
      await redis.set(KEY_RESET, result.rateLimitTokensReset.toString(), 'EX', 120);
    }

    // Release semaphore if we hold it
    if (this.holdsSemaphore) {
      await redis.del(KEY_SEMAPHORE);
      this.holdsSemaphore = false;
    }

    // Calculate USD cost for this call
    const costUSD = result.failed ? 0 : calculateCostUSD(
      result.inputTokens,
      result.outputTokens,
      result.cacheReadInputTokens || 0,
      result.cacheCreationInputTokens || 0,
      result.model,
    );

    // Log metrics (rolling list of last 100 calls) — now includes cost + attribution
    const metric = JSON.stringify({
      t: Date.now(),
      input: result.inputTokens,
      output: result.outputTokens,
      cache: result.cacheReadInputTokens || 0,
      cacheWrite: result.cacheCreationInputTokens || 0,
      cost: costUSD,
      model: result.model,
      remaining: result.rateLimitTokensRemaining,
      failed: result.failed,
      orgDid: this.currentOrgDid,
      agentDid: this.currentAgentDid,
    });
    await redis.lpush(KEY_METRICS, metric);
    await redis.ltrim(KEY_METRICS, 0, 99);

    // Per-org/per-agent cost tracking (fire-and-forget, non-fatal)
    if (costUSD > 0) {
      this.trackCost(costUSD).catch((err) => {
        logger.debug('Cost tracking failed (non-fatal)', { error: (err as Error).message });
      });
    }
  }

  /**
   * Get metrics for observability/dashboard.
   */
  async getMetrics(): Promise<{
    remaining: number | null;
    resetAt: string | null;
    recentCalls: number;
  }> {
    const [remainingStr, resetStr, callCount] = await Promise.all([
      redis.get(KEY_REMAINING),
      redis.get(KEY_RESET),
      redis.llen(KEY_METRICS),
    ]);
    return {
      remaining: remainingStr ? parseInt(remainingStr, 10) : null,
      resetAt: resetStr ? new Date(parseFloat(resetStr) * 1000).toISOString() : null,
      recentCalls: callCount,
    };
  }

  // ==========================================================================
  // Cost tracking — per-org/per-agent Redis counters (mirrors x402 pattern)
  // ==========================================================================

  /**
   * Track cost in per-org/per-agent Redis counters.
   * Called after each successful LLM call with non-zero cost.
   */
  private async trackCost(costUSD: number): Promise<void> {
    const now = new Date();
    const date = now.toISOString().slice(0, 10); // YYYY-MM-DD
    const month = now.toISOString().slice(0, 7); // YYYY-MM
    const agentDid = this.currentAgentDid;
    const orgDid = this.currentOrgDid;

    // Per-agent daily cost
    if (agentDid) {
      const daKey = dailyAgentCostKey(agentDid, date);
      await redis.incrbyfloat(daKey, costUSD);
      await redis.expire(daKey, 30 * 86400); // 30-day TTL

      // Per-agent lifetime stats
      const aKey = agentStatsKey(agentDid);
      await redis.hincrbyfloat(aKey, 'totalCost', costUSD);
      await redis.hincrby(aKey, 'totalCalls', 1);
      await redis.expire(aKey, 90 * 86400); // 90-day TTL
    }

    // Per-org daily + monthly cost
    let newDailyOrgCost = 0;
    let newMonthlyOrgCost = 0;
    if (orgDid) {
      const doKey = dailyOrgCostKey(orgDid, date);
      newDailyOrgCost = parseFloat(await redis.incrbyfloat(doKey, costUSD) as string);
      await redis.expire(doKey, 30 * 86400);

      const moKey = monthlyOrgCostKey(orgDid, month);
      newMonthlyOrgCost = parseFloat(await redis.incrbyfloat(moKey, costUSD) as string);
      await redis.expire(moKey, 90 * 86400);

      // Per-org lifetime stats
      const oKey = orgStatsKey(orgDid);
      await redis.hincrbyfloat(oKey, 'totalCost', costUSD);
      await redis.hincrby(oKey, 'totalCalls', 1);
      await redis.expire(oKey, 90 * 86400);
    }

    // Check cost thresholds and fire alerts (fire-and-forget)
    if (orgDid && this.currentBudget?.enabled) {
      let newDailyAgentCost = 0;
      if (agentDid) {
        const daVal = await redis.get(dailyAgentCostKey(agentDid, date));
        newDailyAgentCost = daVal ? parseFloat(daVal) : 0;
      }
      this.checkCostThresholds(
        agentDid || 'unknown', orgDid,
        newDailyAgentCost, newDailyOrgCost, newMonthlyOrgCost
      ).catch(() => {});
    }
  }

  // ==========================================================================
  // Budget enforcement — block LLM calls when limits exceeded
  // ==========================================================================

  /**
   * Check if current org/agent has exceeded cost limits.
   * Throws BudgetExceededError if hardLimit mode and limits exceeded.
   */
  private async checkBudgetLimits(taskId: string): Promise<void> {
    const budget = this.currentBudget;
    if (!budget || !budget.enabled || !budget.hardLimit) return;

    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const month = now.toISOString().slice(0, 7);
    const orgDid = this.currentOrgDid;
    const agentDid = this.currentAgentDid;

    // Check agent daily limit
    if (budget.agentDailyLimit > 0 && agentDid) {
      const daVal = await redis.get(dailyAgentCostKey(agentDid, date));
      const dailyAgentCost = daVal ? parseFloat(daVal) : 0;
      if (dailyAgentCost >= budget.agentDailyLimit) {
        logger.warn('LLM budget exceeded: agent daily', { taskId, agentDid, dailyAgentCost, limit: budget.agentDailyLimit });
        throw new BudgetExceededError('agent_daily', dailyAgentCost, budget.agentDailyLimit);
      }
    }

    // Check org daily limit
    if (budget.orgDailyLimit > 0 && orgDid) {
      const doVal = await redis.get(dailyOrgCostKey(orgDid, date));
      const dailyOrgCost = doVal ? parseFloat(doVal) : 0;
      if (dailyOrgCost >= budget.orgDailyLimit) {
        logger.warn('LLM budget exceeded: org daily', { taskId, orgDid, dailyOrgCost, limit: budget.orgDailyLimit });
        throw new BudgetExceededError('org_daily', dailyOrgCost, budget.orgDailyLimit);
      }
    }

    // Check org monthly limit
    if (budget.orgMonthlyLimit > 0 && orgDid) {
      const moVal = await redis.get(monthlyOrgCostKey(orgDid, month));
      const monthlyOrgCost = moVal ? parseFloat(moVal) : 0;
      if (monthlyOrgCost >= budget.orgMonthlyLimit) {
        logger.warn('LLM budget exceeded: org monthly', { taskId, orgDid, monthlyOrgCost, limit: budget.orgMonthlyLimit });
        throw new BudgetExceededError('org_monthly', monthlyOrgCost, budget.orgMonthlyLimit);
      }
    }
  }

  // ==========================================================================
  // Cost threshold alerts — fire-and-forget, mirrors x402 checkSpendThresholds
  // ==========================================================================

  /**
   * Check cost thresholds and fire alerts if breached (alert-only, not blocking).
   */
  private async checkCostThresholds(
    agentDid: string,
    orgDid: string,
    dailyAgentCost: number,
    dailyOrgCost: number,
    monthlyOrgCost: number,
  ): Promise<void> {
    const budget = this.currentBudget;
    if (!budget || !budget.enabled) return;

    // Check agent daily limit
    if (budget.agentDailyLimit > 0 && dailyAgentCost > budget.agentDailyLimit) {
      await this.fireAlertIfCooldown(orgDid, 'llm_agent_daily', {
        agentDid,
        currentCost: dailyAgentCost,
        limit: budget.agentDailyLimit,
        channels: budget.alertChannels,
      });
    }

    // Check org daily limit
    if (budget.orgDailyLimit > 0 && dailyOrgCost > budget.orgDailyLimit) {
      await this.fireAlertIfCooldown(orgDid, 'llm_org_daily', {
        currentCost: dailyOrgCost,
        limit: budget.orgDailyLimit,
        channels: budget.alertChannels,
      });
    }

    // Check org monthly limit
    if (budget.orgMonthlyLimit > 0 && monthlyOrgCost > budget.orgMonthlyLimit) {
      await this.fireAlertIfCooldown(orgDid, 'llm_org_monthly', {
        currentCost: monthlyOrgCost,
        limit: budget.orgMonthlyLimit,
        channels: budget.alertChannels,
      });
    }
  }

  /**
   * Fire an alert only if cooldown has expired (1h between same alert type).
   */
  private async fireAlertIfCooldown(
    orgDid: string,
    alertType: string,
    opts: {
      agentDid?: string;
      currentCost: number;
      limit: number;
      channels: string[];
    },
  ): Promise<void> {
    const cooldownK = alertCooldownKey(orgDid, alertType);
    // SET NX EX — only succeeds if no cooldown exists
    const set = await redis.set(cooldownK, '1', 'EX', 3600, 'NX');
    if (!set) return; // Cooldown active, skip

    const alert = {
      id: `alert_${Date.now()}_${alertType}`,
      alertType,
      orgDid,
      agentDid: opts.agentDid,
      currentCost: opts.currentCost,
      limit: opts.limit,
      timestamp: new Date().toISOString(),
    };

    // Log to alerts sorted set
    const aKey = alertsKey(orgDid);
    await redis.zadd(aKey, Date.now().toString(), JSON.stringify(alert));
    await redis.expire(aKey, 30 * 86400); // 30-day TTL

    // Dispatch alert (fire-and-forget, dynamically imported to avoid circular)
    try {
      const { dispatchTokenBudgetAlert } = require('./tokenBudgetAlerter');
      dispatchTokenBudgetAlert(orgDid, opts.agentDid || null, alertType, opts.currentCost, opts.limit, opts.channels).catch(() => {});
    } catch {
      logger.debug('tokenBudgetAlerter not available yet');
    }

    logger.info('LLM cost alert fired', { alertType, orgDid, currentCost: opts.currentCost, limit: opts.limit });
  }

  // ==========================================================================
  // Spend query functions — for dashboard API endpoints
  // ==========================================================================

  /**
   * Get per-agent daily cost history for the last N days.
   */
  async getAgentCostHistory(agentDid: string, days: number = 7): Promise<{ date: string; cost: number }[]> {
    const results: { date: string; cost: number }[] = [];
    const now = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const val = await redis.get(dailyAgentCostKey(agentDid, dateStr));
      results.push({ date: dateStr, cost: val ? parseFloat(val) : 0 });
    }
    return results.reverse();
  }

  /**
   * Get per-org cost stats (lifetime + today + this month).
   */
  async getOrgCostStats(orgDid: string): Promise<{
    totalCost: number;
    totalCalls: number;
    todayCost: number;
    thisMonthCost: number;
  }> {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const month = now.toISOString().slice(0, 7);

    const [stats, todayVal, monthVal] = await Promise.all([
      redis.hgetall(orgStatsKey(orgDid)),
      redis.get(dailyOrgCostKey(orgDid, date)),
      redis.get(monthlyOrgCostKey(orgDid, month)),
    ]);

    return {
      totalCost: parseFloat(stats?.totalCost || '0'),
      totalCalls: parseInt(stats?.totalCalls || '0', 10),
      todayCost: todayVal ? parseFloat(todayVal) : 0,
      thisMonthCost: monthVal ? parseFloat(monthVal) : 0,
    };
  }

  /**
   * Get per-agent cost stats.
   */
  async getAgentCostStats(agentDid: string): Promise<{
    totalCost: number;
    totalCalls: number;
    todayCost: number;
  }> {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);

    const [stats, todayVal] = await Promise.all([
      redis.hgetall(agentStatsKey(agentDid)),
      redis.get(dailyAgentCostKey(agentDid, date)),
    ]);

    return {
      totalCost: parseFloat(stats?.totalCost || '0'),
      totalCalls: parseInt(stats?.totalCalls || '0', 10),
      todayCost: todayVal ? parseFloat(todayVal) : 0,
    };
  }

  /**
   * Get budget config for an org from Redis.
   */
  async getBudgetConfig(orgDid: string): Promise<TokenBudgetConfig> {
    const raw = await redis.get(budgetKey(orgDid));
    if (!raw) return DEFAULT_TOKEN_BUDGET;
    try {
      return JSON.parse(raw);
    } catch {
      return DEFAULT_TOKEN_BUDGET;
    }
  }

  /**
   * Get recent cost alerts for an org.
   */
  async getAlerts(orgDid: string, limit: number = 20): Promise<any[]> {
    const aKey = alertsKey(orgDid);
    const raw = await redis.zrevrange(aKey, 0, limit - 1);
    return raw.map((r: string) => {
      try { return JSON.parse(r); } catch { return null; }
    }).filter(Boolean);
  }

  // --- Private helpers ---

  private calculateWaitMs(resetEpoch: number | null): number {
    if (!resetEpoch) return 5000; // Default 5s if no reset time known
    const nowSec = Date.now() / 1000;
    const waitSec = resetEpoch - nowSec;
    return waitSec > 0 ? waitSec * 1000 + 500 : 0; // +500ms buffer past reset
  }

  private async tryAcquireSemaphore(): Promise<boolean> {
    const result = await redis.set(KEY_SEMAPHORE, process.pid.toString(), 'NX', 'EX', SEMAPHORE_TTL);
    if (result === 'OK') {
      this.holdsSemaphore = true;
      return true;
    }
    return false;
  }

  private async waitForSemaphore(taskId: string): Promise<void> {
    const deadline = Date.now() + MAX_WAIT_MS;
    while (Date.now() < deadline) {
      await this.sleep(POLL_INTERVAL_MS);
      const acquired = await this.tryAcquireSemaphore();
      if (acquired) return;
    }
    // Timed out waiting — proceed anyway (better to get a 429 than hang forever)
    logger.warn('LLM rate limit: semaphore wait timed out, proceeding', { taskId });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
