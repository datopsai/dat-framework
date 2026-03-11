// ============================================================================
// x402 Trust-Gated Payments Service
// Pricing, payment verification, recording, trust signal forwarding,
// spend aggregation, threshold alerting
// ============================================================================

import { logger } from '../index';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;
const X402_FACILITATOR_URL = process.env.X402_FACILITATOR_URL || 'https://x402.org/facilitator';
const X402_WALLET_ADDRESS = process.env.X402_WALLET_ADDRESS || '';
const X402_NETWORK = process.env.X402_NETWORK || 'eip155:84532';
const X402_ENABLED = process.env.X402_ENABLED === 'true';
const AGENT_REGISTRY_URL = process.env.AGENT_REGISTRY_URL || 'http://agent-registry-service:3015';

// ============================================================================
// Types
// ============================================================================

export interface PricingTier {
  minTrust: number;
  maxTrust: number;
  priceUSD: string;
  label: string;
}

export interface PaymentRecord {
  id: string;
  agentDid: string;
  amount: string;
  currency: string;
  network: string;
  trustScore: number;
  priceTier: string;
  txRef?: string;
  timestamp: string;
}

export interface PaymentStats {
  totalRevenue: string;
  totalPayments: number;
  averagePrice: string;
  network: string;
  byTier: Record<string, { count: number; revenue: string }>;
  last24h: { payments: number; revenue: string };
}

export interface VerificationResult {
  valid: boolean;
  error?: string;
}

export interface SettlementResult {
  settled: boolean;
  txHash?: string;
  error?: string;
}

export interface SpendThresholdConfig {
  orgDailyLimit: number;
  agentDailyLimit: number;
  orgMonthlyLimit: number;
  alertChannels: string[];
  enabled: boolean;
  updatedAt?: string;
}

export interface SpendAlert {
  id: string;
  alertType: string; // 'org_daily' | 'agent_daily' | 'org_monthly'
  orgDid: string;
  agentDid?: string;
  currentSpend: number;
  limit: number;
  period: string;
  timestamp: string;
}

// ============================================================================
// Default Pricing Tiers
// ============================================================================

const DEFAULT_PRICING_TIERS: PricingTier[] = [
  { minTrust: 85, maxTrust: 100, priceUSD: '0',     label: 'trusted' },
  { minTrust: 70, maxTrust: 84,  priceUSD: '0.001', label: 'minimal' },
  { minTrust: 50, maxTrust: 69,  priceUSD: '0.005', label: 'standard' },
  { minTrust: 30, maxTrust: 49,  priceUSD: '0.01',  label: 'elevated' },
  { minTrust: 0,  maxTrust: 29,  priceUSD: '0.05',  label: 'untrusted' },
];

// ============================================================================
// Redis Keys
// ============================================================================

const REDIS_PREFIX = 'dat:x402:';
const KEY_PRICING = `${REDIS_PREFIX}pricing`;
const KEY_STATS = `${REDIS_PREFIX}stats`;

function trustCacheKey(did: string): string {
  return `${REDIS_PREFIX}trust:${did}`;
}

function paymentsDayKey(date: string): string {
  return `${REDIS_PREFIX}payments:${date}`;
}

function nonceKey(hash: string): string {
  return `${REDIS_PREFIX}nonce:${hash}`;
}

function agentStatsKey(did: string): string {
  return `${REDIS_PREFIX}agent:${did}`;
}

function orgMapKey(agentDid: string): string {
  return `${REDIS_PREFIX}org-map:${agentDid}`;
}

function orgStatsKey(orgDid: string): string {
  return `${REDIS_PREFIX}org:${orgDid}`;
}

function dailyAgentSpendKey(agentDid: string, date: string): string {
  return `${REDIS_PREFIX}daily:agent:${agentDid}:${date}`;
}

function dailyOrgSpendKey(orgDid: string, date: string): string {
  return `${REDIS_PREFIX}daily:org:${orgDid}:${date}`;
}

function monthlyOrgSpendKey(orgDid: string, month: string): string {
  return `${REDIS_PREFIX}monthly:org:${orgDid}:${month}`;
}

function thresholdsKey(orgDid: string): string {
  return `${REDIS_PREFIX}thresholds:${orgDid}`;
}

function alertCooldownKey(orgDid: string, alertType: string): string {
  return `${REDIS_PREFIX}alert-cooldown:${orgDid}:${alertType}`;
}

function alertsKey(orgDid: string): string {
  return `${REDIS_PREFIX}alerts:${orgDid}`;
}

// ============================================================================
// Redis Helper
// ============================================================================

function createRedis() {
  return new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
}

// ============================================================================
// Configuration Getters
// ============================================================================

export function isEnabled(): boolean {
  return X402_ENABLED;
}

export function getWalletAddress(): string {
  return X402_WALLET_ADDRESS;
}

export function getNetwork(): string {
  return X402_NETWORK;
}

export function getFacilitatorUrl(): string {
  return X402_FACILITATOR_URL;
}

// ============================================================================
// Pricing Tiers
// ============================================================================

/**
 * Get current pricing tiers from Redis, falling back to defaults.
 */
export async function getPricingTiers(): Promise<PricingTier[]> {
  let redis;
  try {
    redis = createRedis();
    const cached = await redis.get(KEY_PRICING);
    if (cached) {
      return JSON.parse(cached);
    }
  } catch (err) {
    logger.debug('Redis pricing lookup failed, using defaults', {
      error: (err as Error).message,
    });
  } finally {
    if (redis) await redis.quit();
  }
  return DEFAULT_PRICING_TIERS;
}

/**
 * Update pricing tiers in Redis (admin operation).
 */
export async function setPricingTiers(tiers: PricingTier[]): Promise<void> {
  const redis = createRedis();
  try {
    await redis.set(KEY_PRICING, JSON.stringify(tiers));
    logger.info('x402 pricing tiers updated', { tierCount: tiers.length });
  } finally {
    await redis.quit();
  }
}

/**
 * Map a trust score to its pricing tier.
 */
export function getPriceForTrust(trustScore: number, tiers: PricingTier[]): PricingTier {
  for (const tier of tiers) {
    if (trustScore >= tier.minTrust && trustScore <= tier.maxTrust) {
      return tier;
    }
  }
  // Fallback: untrusted tier
  return tiers[tiers.length - 1] || DEFAULT_PRICING_TIERS[DEFAULT_PRICING_TIERS.length - 1];
}

// ============================================================================
// Trust Score Lookup
// ============================================================================

/**
 * Fetch agent trust score from reputation service with 60s Redis cache.
 * Returns null if agent not found. Defaults to 50 on errors.
 */
export async function getTrustScore(agentDid: string): Promise<number | null> {
  let redis;
  try {
    // Check cache first
    redis = createRedis();
    const cached = await redis.get(trustCacheKey(agentDid));
    if (cached !== null) {
      return parseFloat(cached);
    }
  } catch (err) {
    logger.debug('Redis trust cache miss', { agentDid, error: (err as Error).message });
  }

  // Fetch from reputation service
  try {
    const res = await fetch(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (res.status === 404) {
      return null; // Agent not found
    }

    if (!res.ok) {
      logger.warn('Reputation service returned error', { status: res.status, agentDid });
      return 50; // Default on error
    }

    const data = await res.json() as any;
    const trustScore = data.trustScore ?? 50;

    // Cache for 60 seconds
    try {
      if (redis) {
        await redis.set(trustCacheKey(agentDid), String(trustScore), 'EX', 60);
      }
    } catch (cacheErr) {
      // Non-fatal
    }

    return trustScore;
  } catch (err) {
    logger.warn('Trust score lookup failed, using default', {
      agentDid,
      error: (err as Error).message,
    });
    return 50; // Default on network error
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Payment Required Response Builder
// ============================================================================

/**
 * Build the PAYMENT-REQUIRED header value (base64 JSON) and response body.
 */
export function buildPaymentRequired(
  resource: string,
  agentDid: string | null,
  trustScore: number,
  tier: PricingTier
) {
  const paymentRequirements = {
    accepts: [{
      scheme: 'exact',
      network: X402_NETWORK,
      maxAmountRequired: tier.priceUSD,
      resource,
      description: `DAT Trust Query - ${resource}`,
      payTo: X402_WALLET_ADDRESS,
    }],
    version: '1',
  };

  const headerValue = Buffer.from(JSON.stringify(paymentRequirements)).toString('base64');

  const body = {
    error: 'Payment Required',
    message: 'x402 payment required for this endpoint',
    trustScore,
    priceTier: tier.label,
    price: tier.priceUSD,
    currency: 'USDC',
    network: X402_NETWORK,
    payTo: X402_WALLET_ADDRESS,
    ...(agentDid ? { agentDid } : {}),
  };

  return { headerValue, body, paymentRequirements };
}

// ============================================================================
// Payment Verification
// ============================================================================

/**
 * Verify an x402 payment via the facilitator service.
 * POST ${facilitatorUrl}/verify
 */
export async function verifyPayment(
  paymentPayload: string,
  paymentRequirements: any
): Promise<VerificationResult> {
  try {
    const res = await fetch(`${X402_FACILITATOR_URL}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payload: paymentPayload,
        paymentRequirements,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => 'Unknown error');
      return { valid: false, error: `Facilitator error: ${res.status} ${text}` };
    }

    const data = await res.json() as any;
    return { valid: !!data.valid, error: data.error };
  } catch (err) {
    logger.warn('Payment verification failed', { error: (err as Error).message });
    return { valid: false, error: `Verification failed: ${(err as Error).message}` };
  }
}

/**
 * Check for payment replay via Redis nonce tracking.
 * Returns true if this payment hash has been seen before.
 */
export async function isReplayedPayment(paymentHash: string): Promise<boolean> {
  let redis;
  try {
    redis = createRedis();
    // SET NX returns null if key already exists
    const result = await redis.set(nonceKey(paymentHash), '1', 'EX', 86400, 'NX');
    return result === null; // null = key already existed = replay
  } catch (err) {
    logger.debug('Nonce check failed, allowing payment', { error: (err as Error).message });
    return false; // Fail open — facilitator has its own nonce tracking
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Payment Settlement
// ============================================================================

/**
 * Settle an x402 payment via the facilitator service.
 * Fire-and-forget after response is sent to client.
 */
export async function settlePayment(
  paymentPayload: string,
  paymentRequirements: any
): Promise<SettlementResult> {
  try {
    const res = await fetch(`${X402_FACILITATOR_URL}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payload: paymentPayload,
        paymentRequirements,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => 'Unknown error');
      logger.warn('Payment settlement failed', { status: res.status, error: text });
      return { settled: false, error: text };
    }

    const data = await res.json() as any;
    logger.info('x402 payment settled', { txHash: data.txHash });
    return { settled: true, txHash: data.txHash };
  } catch (err) {
    logger.warn('Payment settlement error', { error: (err as Error).message });
    return { settled: false, error: (err as Error).message };
  }
}

// ============================================================================
// Payment Recording
// ============================================================================

/**
 * Record a payment in Redis for dashboarding and stats.
 */
export async function recordPayment(record: PaymentRecord): Promise<void> {
  let redis;
  try {
    redis = createRedis();
    const date = record.timestamp.slice(0, 10); // YYYY-MM-DD
    const key = paymentsDayKey(date);

    // Store in sorted set (score = timestamp for range queries)
    const score = new Date(record.timestamp).getTime();
    await redis.zadd(key, score, JSON.stringify(record));
    await redis.expire(key, 30 * 86400); // 30 day TTL

    // Update aggregate stats
    const amount = parseFloat(record.amount) || 0;
    await redis.hincrbyfloat(KEY_STATS, 'totalRevenue', amount);
    await redis.hincrby(KEY_STATS, 'totalPayments', 1);

    // Per-tier stats
    await redis.hincrby(KEY_STATS, `tier:${record.priceTier}:count`, 1);
    await redis.hincrbyfloat(KEY_STATS, `tier:${record.priceTier}:revenue`, amount);

    // 24h window stats
    const h24Key = `${REDIS_PREFIX}stats:24h`;
    await redis.hincrby(h24Key, 'payments', 1);
    await redis.hincrbyfloat(h24Key, 'revenue', amount);
    await redis.expire(h24Key, 86400);

    // Per-agent stats
    const aKey = agentStatsKey(record.agentDid);
    await redis.hincrby(aKey, 'payments', 1);
    await redis.hincrbyfloat(aKey, 'spent', amount);
    await redis.expire(aKey, 90 * 86400); // 90 day TTL

    // Per-day agent spend
    const daKey = dailyAgentSpendKey(record.agentDid, date);
    const newDailyAgentSpend = parseFloat(await redis.incrbyfloat(daKey, amount) as string);
    await redis.expire(daKey, 30 * 86400);

    // Resolve org (cached, non-fatal)
    const orgDid = await resolveAgentOrg(record.agentDid, redis);
    let newDailyOrgSpend = 0;
    let newMonthlyOrgSpend = 0;
    if (orgDid) {
      // Per-org lifetime
      const oKey = orgStatsKey(orgDid);
      await redis.hincrby(oKey, 'payments', 1);
      await redis.hincrbyfloat(oKey, 'spent', amount);
      await redis.expire(oKey, 90 * 86400);

      // Per-day org spend
      const doKey = dailyOrgSpendKey(orgDid, date);
      newDailyOrgSpend = parseFloat(await redis.incrbyfloat(doKey, amount) as string);
      await redis.expire(doKey, 30 * 86400);

      // Per-month org spend
      const month = record.timestamp.slice(0, 7); // YYYY-MM
      const moKey = monthlyOrgSpendKey(orgDid, month);
      newMonthlyOrgSpend = parseFloat(await redis.incrbyfloat(moKey, amount) as string);
      await redis.expire(moKey, 90 * 86400);
    }

    logger.debug('x402 payment recorded', {
      agentDid: record.agentDid,
      amount: record.amount,
      tier: record.priceTier,
      orgDid: orgDid || 'unknown',
    });

    // Check spend thresholds (fire-and-forget, non-blocking)
    if (orgDid && amount > 0) {
      checkSpendThresholds(
        record.agentDid, orgDid,
        newDailyAgentSpend, newDailyOrgSpend, newMonthlyOrgSpend, redis
      ).catch(() => {});
    }
  } catch (err) {
    logger.warn('Failed to record x402 payment', { error: (err as Error).message });
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Trust Signal Forwarding
// ============================================================================

/**
 * Forward a positive trust signal to reputation service for paying agents.
 * Fire-and-forget, same pattern as Okta signal forwarding.
 */
export async function forwardTrustSignal(agentDid: string, amount: string): Promise<void> {
  try {
    await fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(REPUTATION_ADMIN_SECRET ? { 'X-Admin-Secret': REPUTATION_ADMIN_SECRET } : {}),
      },
      body: JSON.stringify({
        event: 'action_success',
        details: {
          source: 'x402_payment',
          integration: 'x402',
          description: `x402: trust query payment (SUCCESS)`,
          amount,
          network: X402_NETWORK,
          pillar: 'reliability',
          timestamp: new Date().toISOString(),
        },
      }),
      signal: AbortSignal.timeout(2000),
    });
    logger.debug('Forwarded x402 trust signal', { agentDid, amount });
  } catch (err) {
    logger.debug('x402 trust signal forwarding failed (best effort)', {
      error: (err as Error).message,
      agentDid,
    });
  }
}

// ============================================================================
// Admin: Payment History
// ============================================================================

/**
 * Get payment history across recent days.
 */
export async function getPaymentHistory(
  limit: number = 50,
  offset: number = 0,
  agentDid?: string
): Promise<{ payments: PaymentRecord[]; total: number }> {
  let redis;
  try {
    redis = createRedis();
    const payments: PaymentRecord[] = [];

    // Scan last 30 days
    for (let i = 0; i < 30; i++) {
      const date = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const key = paymentsDayKey(date);
      const entries = await redis.zrevrange(key, 0, -1);

      for (const entry of entries) {
        try {
          const record: PaymentRecord = JSON.parse(entry);
          if (!agentDid || record.agentDid === agentDid) {
            payments.push(record);
          }
        } catch {
          // Skip malformed entries
        }
      }
    }

    // Sort by timestamp descending
    payments.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const total = payments.length;
    const paginated = payments.slice(offset, offset + limit);

    return { payments: paginated, total };
  } catch (err) {
    logger.warn('Failed to fetch payment history', { error: (err as Error).message });
    return { payments: [], total: 0 };
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Admin: Payment Stats
// ============================================================================

/**
 * Get aggregate payment statistics (global).
 */
export async function getPaymentStats(): Promise<PaymentStats> {
  let redis;
  try {
    redis = createRedis();

    const stats = await redis.hgetall(KEY_STATS);
    const h24Stats = await redis.hgetall(`${REDIS_PREFIX}stats:24h`);

    const totalRevenue = parseFloat(stats.totalRevenue || '0').toFixed(6);
    const totalPayments = parseInt(stats.totalPayments || '0', 10);
    const averagePrice = totalPayments > 0
      ? (parseFloat(totalRevenue) / totalPayments).toFixed(6)
      : '0';

    // Build tier breakdown
    const tierLabels = ['trusted', 'minimal', 'standard', 'elevated', 'untrusted'];
    const byTier: Record<string, { count: number; revenue: string }> = {};
    for (const label of tierLabels) {
      byTier[label] = {
        count: parseInt(stats[`tier:${label}:count`] || '0', 10),
        revenue: parseFloat(stats[`tier:${label}:revenue`] || '0').toFixed(6),
      };
    }

    return {
      totalRevenue,
      totalPayments,
      averagePrice,
      network: X402_NETWORK,
      byTier,
      last24h: {
        payments: parseInt(h24Stats.payments || '0', 10),
        revenue: parseFloat(h24Stats.revenue || '0').toFixed(6),
      },
    };
  } catch (err) {
    logger.warn('Failed to fetch payment stats', { error: (err as Error).message });
    return {
      totalRevenue: '0',
      totalPayments: 0,
      averagePrice: '0',
      network: X402_NETWORK,
      byTier: {},
      last24h: { payments: 0, revenue: '0' },
    };
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Spend Aggregation: Org Resolution
// ============================================================================

/**
 * Resolve an agent's organization DID via agent-registry with 1h Redis cache.
 * Returns null on failure (non-fatal).
 */
async function resolveAgentOrg(agentDid: string, redis: any): Promise<string | null> {
  if (!agentDid || agentDid === 'anonymous') return null;
  try {
    const cacheKey = orgMapKey(agentDid);
    const cached = await redis.get(cacheKey);
    if (cached) return cached === '__none__' ? null : cached;

    const res = await fetch(
      `${AGENT_REGISTRY_URL}/api/v1/agents/${encodeURIComponent(agentDid)}`,
      { signal: AbortSignal.timeout(2000) }
    );
    if (!res.ok) {
      // Cache miss for 10 min to avoid hammering
      await redis.set(cacheKey, '__none__', 'EX', 600);
      return null;
    }

    const data = await res.json() as any;
    const orgDid = data.organizationDid || data.data?.organizationDid || null;
    if (orgDid) {
      await redis.set(cacheKey, orgDid, 'EX', 3600); // 1h cache
    } else {
      await redis.set(cacheKey, '__none__', 'EX', 600);
    }
    return orgDid;
  } catch (err) {
    logger.debug('resolveAgentOrg failed (non-fatal)', {
      agentDid,
      error: (err as Error).message,
    });
    return null;
  }
}

// ============================================================================
// Spend Aggregation: Threshold Checking
// ============================================================================

/**
 * Check spend thresholds and fire alerts if breached.
 * Called inline from recordPayment (fire-and-forget).
 */
async function checkSpendThresholds(
  agentDid: string,
  orgDid: string,
  dailyAgentSpend: number,
  dailyOrgSpend: number,
  monthlyOrgSpend: number,
  redis: any
): Promise<void> {
  try {
    const raw = await redis.get(thresholdsKey(orgDid));
    if (!raw) return;
    const config: SpendThresholdConfig = JSON.parse(raw);
    if (!config.enabled) return;

    // Check agent daily limit
    if (config.agentDailyLimit > 0 && dailyAgentSpend > config.agentDailyLimit) {
      await fireAlertIfCooldown(redis, orgDid, 'agent_daily', {
        agentDid,
        currentSpend: dailyAgentSpend,
        limit: config.agentDailyLimit,
        period: 'today',
        channels: config.alertChannels,
      });
    }

    // Check org daily limit
    if (config.orgDailyLimit > 0 && dailyOrgSpend > config.orgDailyLimit) {
      await fireAlertIfCooldown(redis, orgDid, 'org_daily', {
        currentSpend: dailyOrgSpend,
        limit: config.orgDailyLimit,
        period: 'today',
        channels: config.alertChannels,
      });
    }

    // Check org monthly limit
    if (config.orgMonthlyLimit > 0 && monthlyOrgSpend > config.orgMonthlyLimit) {
      await fireAlertIfCooldown(redis, orgDid, 'org_monthly', {
        currentSpend: monthlyOrgSpend,
        limit: config.orgMonthlyLimit,
        period: 'this month',
        channels: config.alertChannels,
      });
    }
  } catch (err) {
    logger.debug('checkSpendThresholds failed (non-fatal)', { error: (err as Error).message });
  }
}

/**
 * Fire an alert only if cooldown has expired (1h between same alert type).
 */
async function fireAlertIfCooldown(
  redis: any,
  orgDid: string,
  alertType: string,
  opts: {
    agentDid?: string;
    currentSpend: number;
    limit: number;
    period: string;
    channels: string[];
  }
): Promise<void> {
  const cooldownK = alertCooldownKey(orgDid, alertType);
  // SET NX EX — only succeeds if no cooldown exists
  const set = await redis.set(cooldownK, '1', 'EX', 3600, 'NX');
  if (!set) return; // Cooldown active, skip

  const alertId = `alert_${Date.now()}_${alertType}`;
  const alert: SpendAlert = {
    id: alertId,
    alertType,
    orgDid,
    agentDid: opts.agentDid,
    currentSpend: opts.currentSpend,
    limit: opts.limit,
    period: opts.period,
    timestamp: new Date().toISOString(),
  };

  // Log to alerts sorted set
  const aKey = alertsKey(orgDid);
  await redis.zadd(aKey, Date.now(), JSON.stringify(alert));
  await redis.expire(aKey, 30 * 86400); // 30 day TTL

  // Dispatch alert (fire-and-forget, imported dynamically to avoid circular)
  try {
    const { dispatchSpendAlert } = require('./x402Alerter');
    dispatchSpendAlert(orgDid, opts.agentDid || null, alertType, opts.currentSpend, opts.limit, opts.channels).catch(() => {});
  } catch {
    logger.debug('x402Alerter not available yet');
  }

  logger.info('x402 spend alert fired', { alertType, orgDid, currentSpend: opts.currentSpend, limit: opts.limit });
}

// ============================================================================
// Spend Aggregation: Query Functions
// ============================================================================

/**
 * Get per-agent daily spend history for the last N days.
 */
export async function getAgentSpendHistory(
  agentDid: string,
  days: number = 7
): Promise<{ date: string; spend: number }[]> {
  let redis;
  try {
    redis = createRedis();
    const results: { date: string; spend: number }[] = [];
    const today = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const val = await redis.get(dailyAgentSpendKey(agentDid, dateStr));
      results.push({ date: dateStr, spend: val ? parseFloat(val) : 0 });
    }
    return results.reverse(); // oldest first
  } catch (err) {
    logger.warn('getAgentSpendHistory failed', { error: (err as Error).message });
    return [];
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Get per-agent lifetime stats (total payments + spent).
 */
export async function getAgentSpendStats(agentDid: string): Promise<{ totalPayments: number; totalSpent: string }> {
  let redis;
  try {
    redis = createRedis();
    const stats = await redis.hgetall(agentStatsKey(agentDid));
    return {
      totalPayments: parseInt(stats.payments || '0', 10),
      totalSpent: parseFloat(stats.spent || '0').toFixed(6),
    };
  } catch (err) {
    return { totalPayments: 0, totalSpent: '0' };
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Get per-org daily spend history for the last N days.
 */
export async function getOrgSpendHistory(
  orgDid: string,
  days: number = 7
): Promise<{ date: string; spend: number }[]> {
  let redis;
  try {
    redis = createRedis();
    const results: { date: string; spend: number }[] = [];
    const today = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const val = await redis.get(dailyOrgSpendKey(orgDid, dateStr));
      results.push({ date: dateStr, spend: val ? parseFloat(val) : 0 });
    }
    return results.reverse();
  } catch (err) {
    logger.warn('getOrgSpendHistory failed', { error: (err as Error).message });
    return [];
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Get per-org lifetime stats (total payments + spent).
 */
export async function getOrgSpendStats(orgDid: string): Promise<{ totalPayments: number; totalSpent: string }> {
  let redis;
  try {
    redis = createRedis();
    const stats = await redis.hgetall(orgStatsKey(orgDid));
    return {
      totalPayments: parseInt(stats.payments || '0', 10),
      totalSpent: parseFloat(stats.spent || '0').toFixed(6),
    };
  } catch (err) {
    return { totalPayments: 0, totalSpent: '0' };
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Get top spenders across all agents for the last N days.
 * Scans daily agent spend keys — admin-only (not called per-payment).
 */
export async function getTopSpenders(
  days: number = 7,
  limit: number = 10
): Promise<{ agentDid: string; orgDid: string | null; totalSpend: number; paymentCount: number }[]> {
  let redis;
  try {
    redis = createRedis();
    const agentMap = new Map<string, number>();

    // Scan daily agent spend keys for the date range
    const today = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);

      // SCAN for keys matching dat:x402:daily:agent:*:{date}
      let cursor = '0';
      do {
        const [newCursor, keys] = await redis.scan(cursor, 'MATCH', `${REDIS_PREFIX}daily:agent:*:${dateStr}`, 'COUNT', 100);
        cursor = newCursor;
        for (const k of keys) {
          const val = await redis.get(k);
          if (!val) continue;
          // Extract agentDid from key: dat:x402:daily:agent:{did}:{date}
          const parts = k.replace(`${REDIS_PREFIX}daily:agent:`, '').split(':');
          parts.pop(); // remove date
          const did = parts.join(':'); // rejoin in case DID contains colons
          const current = agentMap.get(did) || 0;
          agentMap.set(did, current + parseFloat(val));
        }
      } while (cursor !== '0');
    }

    // Sort by spend descending
    const sorted = Array.from(agentMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);

    // Enrich with org and payment count
    const results = [];
    for (const [agentDid, totalSpend] of sorted) {
      const orgDid = await resolveAgentOrg(agentDid, redis);
      const agentStats = await redis.hgetall(agentStatsKey(agentDid));
      results.push({
        agentDid,
        orgDid,
        totalSpend: parseFloat(totalSpend.toFixed(6)),
        paymentCount: parseInt(agentStats.payments || '0', 10),
      });
    }

    return results;
  } catch (err) {
    logger.warn('getTopSpenders failed', { error: (err as Error).message });
    return [];
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Spend Aggregation: Threshold CRUD
// ============================================================================

/**
 * Get spend thresholds for an organization.
 */
export async function getSpendThresholds(orgDid: string): Promise<SpendThresholdConfig | null> {
  let redis;
  try {
    redis = createRedis();
    const raw = await redis.get(thresholdsKey(orgDid));
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    logger.warn('getSpendThresholds failed', { error: (err as Error).message });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Set spend thresholds for an organization.
 */
export async function setSpendThresholds(orgDid: string, config: SpendThresholdConfig): Promise<void> {
  let redis;
  try {
    redis = createRedis();
    config.updatedAt = new Date().toISOString();
    await redis.set(thresholdsKey(orgDid), JSON.stringify(config));
    logger.info('Spend thresholds updated', { orgDid, config });
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Spend Aggregation: Alert History
// ============================================================================

/**
 * Get recent spend alerts for an organization.
 */
export async function getSpendAlerts(
  orgDid: string,
  limit: number = 20
): Promise<SpendAlert[]> {
  let redis;
  try {
    redis = createRedis();
    const aKey = alertsKey(orgDid);
    const raw = await redis.zrevrange(aKey, 0, limit - 1);
    return raw.map((r: string) => JSON.parse(r));
  } catch (err) {
    logger.warn('getSpendAlerts failed', { error: (err as Error).message });
    return [];
  } finally {
    if (redis) await redis.quit();
  }
}
