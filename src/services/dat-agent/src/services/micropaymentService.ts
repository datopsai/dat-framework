// ============================================================================
// Micropayment Service — Virtual credit escrow for agent-to-agent delegation
// Phase 3C: hold before delegation, settle after completion, refund on failure
// ============================================================================

import { v4 as uuidv4 } from 'uuid';
import { logger } from '../index';
import { prisma, Prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { DATFrameworkAgent } from './datAgentIdentity';
import {
  AgentBalanceInfo,
  MicropaymentTransactionInfo,
  MicropaymentSpendStats,
  MicropaymentStatus,
  HoldFundsParams,
  MICROPAYMENT_CURRENCY,
  MICROPAYMENT_BALANCE_CACHE_TTL,
  MICROPAYMENT_MAX_SEED_AMOUNT,
  MICROPAYMENT_MIN_AMOUNT,
} from '../types';

const BALANCE_CACHE_PREFIX = 'dat:micropay:balance:';
const HELD_TX_PREFIX = 'dat:micropay:held:';
const DAILY_SPEND_PREFIX = 'dat:micropay:daily:agent:';

const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';
const SIEM_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

function forwardToSiem(
  eventType: string,
  data: Record<string, unknown>,
  agentDid?: string,
): void {
  if (!ORG_WEBHOOK_URL || !SIEM_ADMIN_SECRET) return;
  fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': SIEM_ADMIN_SECRET,
    },
    body: JSON.stringify({
      orgDid: process.env.DAT_ORG_DID,
      agentDid,
      eventCategory: 'trust_signal',
      eventType,
      data,
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {}); // Fire-and-forget
}

export class MicropaymentService {

  // ==========================================================================
  // Balance operations
  // ==========================================================================

  /**
   * Get agent balance (Redis-cached with Prisma fallback).
   */
  async getBalance(agentDid: string): Promise<AgentBalanceInfo | null> {
    // Redis fast path
    const cached = await redis.get(`${BALANCE_CACHE_PREFIX}${agentDid}`);
    if (cached) {
      try { return JSON.parse(cached); } catch { /* fall through */ }
    }

    const record = await prisma.agentBalance.findUnique({
      where: { agentDid },
    });
    if (!record) return null;

    const info: AgentBalanceInfo = {
      agentDid: record.agentDid,
      organizationDid: record.organizationDid,
      available: Number(record.available),
      held: Number(record.held),
      lifetimeEarned: Number(record.lifetimeEarned),
      lifetimeSpent: Number(record.lifetimeSpent),
      currency: record.currency,
    };

    await redis.set(
      `${BALANCE_CACHE_PREFIX}${agentDid}`,
      JSON.stringify(info),
      'EX',
      MICROPAYMENT_BALANCE_CACHE_TTL,
    );

    return info;
  }

  /**
   * List all agent balances (admin overview).
   */
  async listAllBalances(): Promise<AgentBalanceInfo[]> {
    const records = await prisma.agentBalance.findMany({
      orderBy: { updatedAt: 'desc' },
    });
    return records.map(record => ({
      agentDid: record.agentDid,
      organizationDid: record.organizationDid,
      available: Number(record.available),
      held: Number(record.held),
      lifetimeEarned: Number(record.lifetimeEarned),
      lifetimeSpent: Number(record.lifetimeSpent),
      currency: record.currency,
    }));
  }

  /**
   * Get or create a balance record for an agent.
   */
  async getOrCreateBalance(agentDid: string, organizationDid: string): Promise<AgentBalanceInfo> {
    const existing = await this.getBalance(agentDid);
    if (existing) return existing;

    const record = await prisma.agentBalance.create({
      data: {
        agentDid,
        organizationDid,
        available: 0,
        held: 0,
        lifetimeEarned: 0,
        lifetimeSpent: 0,
        currency: MICROPAYMENT_CURRENCY,
      },
    });

    const info: AgentBalanceInfo = {
      agentDid: record.agentDid,
      organizationDid: record.organizationDid,
      available: 0,
      held: 0,
      lifetimeEarned: 0,
      lifetimeSpent: 0,
      currency: record.currency,
    };

    await this.invalidateBalanceCache(agentDid);
    return info;
  }

  /**
   * Admin: seed credits to an agent's balance.
   */
  async seedBalance(agentDid: string, organizationDid: string, amount: number): Promise<AgentBalanceInfo> {
    if (amount <= 0 || amount > MICROPAYMENT_MAX_SEED_AMOUNT) {
      throw new Error(`Seed amount must be between 0 and ${MICROPAYMENT_MAX_SEED_AMOUNT}`);
    }

    // Upsert balance — create if not exists, increment if exists
    const record = await prisma.agentBalance.upsert({
      where: { agentDid },
      create: {
        agentDid,
        organizationDid,
        available: amount,
        held: 0,
        lifetimeEarned: 0,
        lifetimeSpent: 0,
        currency: MICROPAYMENT_CURRENCY,
      },
      update: {
        available: { increment: amount },
      },
    });

    await this.invalidateBalanceCache(agentDid);

    forwardToSiem('micropayment_seeded', {
      source: 'micropayment_service',
      agentDid,
      amount,
      newBalance: Number(record.available),
    }, agentDid);

    logger.info('Balance seeded', { agentDid, amount, newBalance: Number(record.available) });

    return {
      agentDid: record.agentDid,
      organizationDid: record.organizationDid,
      available: Number(record.available),
      held: Number(record.held),
      lifetimeEarned: Number(record.lifetimeEarned),
      lifetimeSpent: Number(record.lifetimeSpent),
      currency: record.currency,
    };
  }

  // ==========================================================================
  // Escrow operations: hold / settle / refund
  // ==========================================================================

  /**
   * Hold funds in escrow before delegation.
   * Atomic: decrement payer.available, increment payer.held, create tx record.
   */
  async holdFunds(params: HoldFundsParams): Promise<MicropaymentTransactionInfo> {
    const { payerDid, payeeDid, amount, delegationId, negotiationId, metadata } = params;

    if (amount < MICROPAYMENT_MIN_AMOUNT) {
      throw new Error(`Amount ${amount} below minimum ${MICROPAYMENT_MIN_AMOUNT}`);
    }

    // Verify payer has sufficient available balance
    const payer = await prisma.agentBalance.findUnique({ where: { agentDid: payerDid } });
    if (!payer) {
      throw new Error(`No balance record for payer ${payerDid}. Seed credits first.`);
    }
    if (Number(payer.available) < amount) {
      forwardToSiem('micropayment_hold_failed', {
        source: 'micropayment_service',
        payerDid,
        payeeDid,
        amount,
        available: Number(payer.available),
        reason: 'insufficient_balance',
      }, payerDid);
      throw new Error(
        `Insufficient balance: ${payerDid} has ${Number(payer.available)} available, needs ${amount}`
      );
    }

    const txId = uuidv4();

    // Atomic transaction: move funds to held + create tx record
    const [, tx] = await prisma.$transaction([
      prisma.agentBalance.update({
        where: { agentDid: payerDid },
        data: {
          available: { decrement: amount },
          held: { increment: amount },
        },
      }),
      prisma.micropaymentTransaction.create({
        data: {
          id: txId,
          delegationId,
          negotiationId: negotiationId || null,
          payerDid,
          payeeDid,
          amount,
          currency: MICROPAYMENT_CURRENCY,
          status: 'held',
          metadata: metadata ? (metadata as Prisma.InputJsonValue) : Prisma.JsonNull,
        },
      }),
    ]);

    // Cache held tx reference for fast lookup by delegationId
    await redis.set(
      `${HELD_TX_PREFIX}${delegationId}`,
      txId,
      'EX',
      86400, // 24h TTL
    );

    await this.invalidateBalanceCache(payerDid);

    // Increment daily spend counter
    const today = new Date().toISOString().slice(0, 10);
    const dailyKey = `${DAILY_SPEND_PREFIX}${payerDid}:${today}`;
    await redis.incrbyfloat(dailyKey, amount);
    await redis.expire(dailyKey, 2592000); // 30d TTL

    forwardToSiem('micropayment_held', {
      source: 'micropayment_service',
      transactionId: txId,
      delegationId,
      negotiationId,
      payerDid,
      payeeDid,
      amount,
    }, payerDid);

    logger.info('Funds held in escrow', { txId, delegationId, payerDid, payeeDid, amount });

    return this.toTransactionInfo(tx);
  }

  /**
   * Settle funds after successful delegation completion.
   * Atomic: payer.held down, payee.available + lifetimeEarned up, payer.lifetimeSpent up.
   */
  async settleFunds(delegationId: string): Promise<MicropaymentTransactionInfo> {
    const tx = await this.findHeldTransaction(delegationId);
    if (!tx) {
      throw new Error(`No held micropayment for delegation ${delegationId}`);
    }
    if (tx.status !== 'held') {
      throw new Error(`Transaction ${tx.id} is "${tx.status}", not "held"`);
    }

    const amount = Number(tx.amount);

    // Ensure payee has a balance record
    const payee = await prisma.agentBalance.findUnique({ where: { agentDid: tx.payeeDid } });
    const payeeOrgDid = payee?.organizationDid || process.env.DAT_ORG_DID || '';
    if (!payee) {
      await prisma.agentBalance.create({
        data: {
          agentDid: tx.payeeDid,
          organizationDid: payeeOrgDid,
          available: 0,
          held: 0,
          lifetimeEarned: 0,
          lifetimeSpent: 0,
          currency: MICROPAYMENT_CURRENCY,
        },
      });
    }

    // Atomic settlement
    await prisma.$transaction([
      // Payer: held down, lifetimeSpent up
      prisma.agentBalance.update({
        where: { agentDid: tx.payerDid },
        data: {
          held: { decrement: amount },
          lifetimeSpent: { increment: amount },
        },
      }),
      // Payee: available up, lifetimeEarned up
      prisma.agentBalance.update({
        where: { agentDid: tx.payeeDid },
        data: {
          available: { increment: amount },
          lifetimeEarned: { increment: amount },
        },
      }),
      // Transaction: settled
      prisma.micropaymentTransaction.update({
        where: { id: tx.id },
        data: {
          status: 'settled',
          settledAt: new Date(),
        },
      }),
    ]);

    // Invalidate both balance caches
    await this.invalidateBalanceCache(tx.payerDid);
    await this.invalidateBalanceCache(tx.payeeDid);
    await redis.del(`${HELD_TX_PREFIX}${delegationId}`);

    forwardToSiem('micropayment_settled', {
      source: 'micropayment_service',
      transactionId: tx.id,
      delegationId,
      payerDid: tx.payerDid,
      payeeDid: tx.payeeDid,
      amount,
    }, tx.payerDid);

    logger.info('Micropayment settled', { txId: tx.id, delegationId, amount });

    return this.toTransactionInfo({
      ...tx,
      status: 'settled',
      settledAt: new Date(),
    });
  }

  /**
   * Refund held funds on delegation failure/timeout.
   * Atomic: payer.held down, payer.available up, tx → refunded.
   */
  async refundFunds(delegationId: string, reason?: string): Promise<MicropaymentTransactionInfo> {
    const tx = await this.findHeldTransaction(delegationId);
    if (!tx) {
      throw new Error(`No held micropayment for delegation ${delegationId}`);
    }
    if (tx.status !== 'held') {
      throw new Error(`Transaction ${tx.id} is "${tx.status}", not "held"`);
    }

    const amount = Number(tx.amount);

    await prisma.$transaction([
      prisma.agentBalance.update({
        where: { agentDid: tx.payerDid },
        data: {
          held: { decrement: amount },
          available: { increment: amount },
        },
      }),
      prisma.micropaymentTransaction.update({
        where: { id: tx.id },
        data: {
          status: 'refunded',
          refundedAt: new Date(),
          failureReason: reason || null,
        },
      }),
    ]);

    await this.invalidateBalanceCache(tx.payerDid);
    await redis.del(`${HELD_TX_PREFIX}${delegationId}`);

    forwardToSiem('micropayment_refunded', {
      source: 'micropayment_service',
      transactionId: tx.id,
      delegationId,
      payerDid: tx.payerDid,
      payeeDid: tx.payeeDid,
      amount,
      reason,
    }, tx.payerDid);

    logger.info('Micropayment refunded', { txId: tx.id, delegationId, amount, reason });

    return this.toTransactionInfo({
      ...tx,
      status: 'refunded',
      refundedAt: new Date(),
      failureReason: reason || null,
    });
  }

  // ==========================================================================
  // Fleet exemption
  // ==========================================================================

  /**
   * Determine if payment should be skipped (self-delegation or fleet-internal).
   */
  shouldSkipPayment(initiatorDid: string, responderDid: string): boolean {
    // Self-delegation
    if (initiatorDid === responderDid) return true;
    // Fleet-internal: orchestrator delegating to same-org specialist
    const agentDid = DATFrameworkAgent.getInstance().getDID();
    if (initiatorDid === agentDid && process.env.AGENT_ROLE === 'orchestrator') return true;
    return false;
  }

  // ==========================================================================
  // Query operations
  // ==========================================================================

  /**
   * Get a single transaction by ID.
   */
  async getTransaction(id: string): Promise<MicropaymentTransactionInfo | null> {
    const tx = await prisma.micropaymentTransaction.findUnique({ where: { id } });
    return tx ? this.toTransactionInfo(tx) : null;
  }

  /**
   * Find the held transaction for a delegation.
   */
  async getTransactionByDelegation(delegationId: string): Promise<MicropaymentTransactionInfo | null> {
    const tx = await this.findHeldTransaction(delegationId);
    return tx ? this.toTransactionInfo(tx) : null;
  }

  /**
   * List transactions with filters and pagination.
   */
  async listTransactions(params: {
    agentDid?: string;
    payerDid?: string;
    payeeDid?: string;
    status?: MicropaymentStatus;
    limit?: number;
    offset?: number;
  }): Promise<{ transactions: MicropaymentTransactionInfo[]; total: number }> {
    const where: any = {};
    // agentDid is a convenience filter: matches payer OR payee
    if (params.agentDid) {
      where.OR = [
        { payerDid: params.agentDid },
        { payeeDid: params.agentDid },
      ];
    }
    if (params.payerDid) where.payerDid = params.payerDid;
    if (params.payeeDid) where.payeeDid = params.payeeDid;
    if (params.status) where.status = params.status;

    const [transactions, total] = await Promise.all([
      prisma.micropaymentTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit || 20,
        skip: params.offset || 0,
      }),
      prisma.micropaymentTransaction.count({ where }),
    ]);

    return {
      transactions: transactions.map(tx => this.toTransactionInfo(tx)),
      total,
    };
  }

  /**
   * Get agent spend stats (today, this month, lifetime, held).
   */
  async getAgentSpendStats(agentDid: string): Promise<MicropaymentSpendStats> {
    const balance = await this.getBalance(agentDid);

    // Today's spend from Redis counter
    const today = new Date().toISOString().slice(0, 10);
    const dailyKey = `${DAILY_SPEND_PREFIX}${agentDid}:${today}`;
    const todayStr = await redis.get(dailyKey);
    const todaySpend = todayStr ? parseFloat(todayStr) : 0;

    // This month: sum daily counters
    const month = today.slice(0, 7);
    const keys = await redis.keys(`${DAILY_SPEND_PREFIX}${agentDid}:${month}-*`);
    let monthSpend = 0;
    if (keys.length > 0) {
      const values = await redis.mget(...keys);
      for (const v of values) {
        if (v) monthSpend += parseFloat(v);
      }
    }

    return {
      today: todaySpend,
      thisMonth: monthSpend,
      lifetime: balance?.lifetimeSpent || 0,
      heldAmount: balance?.held || 0,
    };
  }

  // ==========================================================================
  // Internal helpers
  // ==========================================================================

  private async findHeldTransaction(delegationId: string): Promise<any | null> {
    // Redis fast path
    const cachedTxId = await redis.get(`${HELD_TX_PREFIX}${delegationId}`);
    if (cachedTxId) {
      const tx = await prisma.micropaymentTransaction.findUnique({
        where: { id: cachedTxId },
      });
      if (tx) return tx;
    }

    // Prisma fallback
    const tx = await prisma.micropaymentTransaction.findFirst({
      where: { delegationId, status: 'held' },
      orderBy: { createdAt: 'desc' },
    });
    return tx;
  }

  private async invalidateBalanceCache(agentDid: string): Promise<void> {
    await redis.del(`${BALANCE_CACHE_PREFIX}${agentDid}`);
  }

  private toTransactionInfo(tx: any): MicropaymentTransactionInfo {
    return {
      id: tx.id,
      delegationId: tx.delegationId,
      negotiationId: tx.negotiationId || undefined,
      payerDid: tx.payerDid,
      payeeDid: tx.payeeDid,
      amount: Number(tx.amount),
      currency: tx.currency,
      status: tx.status as MicropaymentStatus,
      holdAt: tx.holdAt instanceof Date ? tx.holdAt.toISOString() : String(tx.holdAt),
      settledAt: tx.settledAt ? (tx.settledAt instanceof Date ? tx.settledAt.toISOString() : String(tx.settledAt)) : undefined,
      refundedAt: tx.refundedAt ? (tx.refundedAt instanceof Date ? tx.refundedAt.toISOString() : String(tx.refundedAt)) : undefined,
      failureReason: tx.failureReason || undefined,
      metadata: tx.metadata || undefined,
    };
  }
}
