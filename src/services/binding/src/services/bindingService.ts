// ============================================================================
// Binding Service - Core Business Logic
// Human-Agent Binding Management
// ============================================================================

import { prisma, Prisma } from '../lib/prisma.js';
import { v4 as uuidv4 } from 'uuid';
import {
  signMessageSync,
  generateNonce,
  generateAPIKey,
  hashAPIKey,
} from '@dat/crypto';
import { logger } from '../index.js';

// ============================================================================
// Types
// ============================================================================

export interface CreateBindingInput {
  humanDid: string;
  agentDid: string;
  scopes: string[];
  spendingLimits?: {
    maxAmount: number;
    currency: string;
    period: 'per_transaction' | 'hourly' | 'daily' | 'weekly' | 'monthly';
  };
  expiresAt: Date;
  verificationMethod: 'basic' | 'biometric' | 'device' | 'biometric+device';
  verificationLevel?: 'basic' | 'standard' | 'enhanced' | 'maximum';
}

export interface DelegationLink {
  from: string;
  to: string;
  type: 'authorization' | 'delegation';
  scope: string[];
  limits?: {
    maxAmount?: number;
    currency?: string;
    period?: string;
  };
  expires?: string;
  signature: string;
  createdAt: string;
}

// ============================================================================
// Create Binding
// ============================================================================

export async function createBinding(input: CreateBindingInput) {
  logger.info('Creating binding', {
    humanDid: input.humanDid,
    agentDid: input.agentDid,
  });

  // Check for existing active binding
  const existing = await prisma.binding.findFirst({
    where: {
      humanDid: input.humanDid,
      agentDid: input.agentDid,
      status: 'active',
      expiresAt: { gt: new Date() },
    },
  });

  if (existing) {
    throw new Error('Active binding already exists between this human and agent');
  }

  // Create initial delegation chain
  const delegationChain: DelegationLink[] = [
    {
      from: input.humanDid,
      to: input.agentDid,
      type: 'authorization',
      scope: input.scopes,
      limits: input.spendingLimits,
      expires: input.expiresAt.toISOString(),
      signature: generateBindingSignature(input.humanDid, input.agentDid, input.scopes),
      createdAt: new Date().toISOString(),
    },
  ];

  const binding = await prisma.binding.create({
    data: {
      humanDid: input.humanDid,
      agentDid: input.agentDid,
      delegationChain: delegationChain as unknown as Prisma.InputJsonValue,
      scopes: input.scopes,
      spendingLimits: (input.spendingLimits as unknown as Prisma.InputJsonValue) || undefined,
      verificationMethod: input.verificationMethod,
      verificationLevel: input.verificationLevel || 'basic',
      expiresAt: input.expiresAt,
      status: 'active',
    },
  });

  logger.info('Binding created', { bindingId: binding.bindingId });

  return {
    bindingId: binding.bindingId,
    humanDid: binding.humanDid,
    agentDid: binding.agentDid,
    scopes: binding.scopes,
    delegationChain,
    expiresAt: binding.expiresAt,
    createdAt: binding.createdAt,
  };
}

// ============================================================================
// Get Binding
// ============================================================================

export async function getBinding(bindingId: string) {
  const binding = await prisma.binding.findUnique({
    where: { bindingId },
    include: {
      sessions: {
        where: { status: 'active' },
        orderBy: { lastActivityAt: 'desc' },
        take: 5,
      },
      consents: {
        orderBy: { createdAt: 'desc' },
        take: 10,
      },
    },
  });

  if (!binding) {
    throw new Error('Binding not found');
  }

  return binding;
}

export async function getBindingsByHuman(humanDid: string, options: {
  status?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const { status, limit = 50, offset = 0 } = options;

  const where: any = { humanDid };
  if (status) where.status = status;

  const [bindings, total] = await Promise.all([
    prisma.binding.findMany({
      where,
      take: limit,
      skip: offset,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.binding.count({ where }),
  ]);

  return {
    bindings,
    pagination: { total, limit, offset, hasMore: offset + bindings.length < total },
  };
}

export async function getBindingsByAgent(agentDid: string, options: {
  status?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const { status, limit = 50, offset = 0 } = options;

  const where: any = { agentDid };
  if (status) where.status = status;

  const [bindings, total] = await Promise.all([
    prisma.binding.findMany({
      where,
      take: limit,
      skip: offset,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.binding.count({ where }),
  ]);

  return {
    bindings,
    pagination: { total, limit, offset, hasMore: offset + bindings.length < total },
  };
}

// ============================================================================
// Verify Binding
// ============================================================================

export async function verifyBinding(bindingId: string, agentDid: string) {
  const binding = await prisma.binding.findUnique({
    where: { bindingId },
  });

  if (!binding) {
    return { valid: false, reason: 'Binding not found' };
  }

  if (binding.agentDid !== agentDid) {
    return { valid: false, reason: 'Agent mismatch' };
  }

  if (binding.status !== 'active') {
    return { valid: false, reason: `Binding is ${binding.status}` };
  }

  if (binding.expiresAt < new Date()) {
    return { valid: false, reason: 'Binding has expired' };
  }

  return {
    valid: true,
    binding: {
      bindingId: binding.bindingId,
      humanDid: binding.humanDid,
      agentDid: binding.agentDid,
      scopes: binding.scopes,
      spendingLimits: binding.spendingLimits,
      verificationLevel: binding.verificationLevel,
      expiresAt: binding.expiresAt,
    },
  };
}

// ============================================================================
// Revoke Binding
// ============================================================================

export async function revokeBinding(
  bindingId: string,
  revokedBy: string,
  reason?: string
) {
  const binding = await prisma.binding.findUnique({
    where: { bindingId },
  });

  if (!binding) {
    throw new Error('Binding not found');
  }

  if (binding.status === 'revoked') {
    throw new Error('Binding is already revoked');
  }

  // Revoke binding and all active sessions
  await prisma.$transaction([
    prisma.binding.update({
      where: { bindingId },
      data: {
        status: 'revoked',
        revokedAt: new Date(),
        revokedBy,
        revokedReason: reason,
      },
    }),
    prisma.bindingSession.updateMany({
      where: { bindingId, status: 'active' },
      data: { status: 'revoked' },
    }),
  ]);

  logger.info('Binding revoked', { bindingId, revokedBy });

  return { revoked: true, revokedAt: new Date() };
}

// ============================================================================
// Delegate to Sub-Agent
// ============================================================================

export async function delegateToSubAgent(
  bindingId: string,
  fromAgentDid: string,
  toAgentDid: string,
  scopes: string[]
) {
  const binding = await prisma.binding.findUnique({
    where: { bindingId },
  });

  if (!binding) {
    throw new Error('Binding not found');
  }

  if (binding.status !== 'active') {
    throw new Error('Binding is not active');
  }

  // Verify the delegating agent is in the chain
  const chain = binding.delegationChain as unknown as DelegationLink[];
  const hasAuthority = chain.some(
    (link) => link.to === fromAgentDid && link.scope.some((s) => scopes.includes(s))
  );

  if (!hasAuthority) {
    throw new Error('Agent does not have authority to delegate these scopes');
  }

  // Verify scopes are subset of original
  const originalScopes = new Set(binding.scopes);
  const invalidScopes = scopes.filter((s) => !originalScopes.has(s));

  if (invalidScopes.length > 0) {
    throw new Error(`Invalid scopes for delegation: ${invalidScopes.join(', ')}`);
  }

  // Add new delegation link
  const newLink: DelegationLink = {
    from: fromAgentDid,
    to: toAgentDid,
    type: 'delegation',
    scope: scopes,
    signature: generateBindingSignature(fromAgentDid, toAgentDid, scopes),
    createdAt: new Date().toISOString(),
  };

  chain.push(newLink);

  await prisma.binding.update({
    where: { bindingId },
    data: { delegationChain: chain as unknown as Prisma.InputJsonValue },
  });

  logger.info('Delegation added', {
    bindingId,
    from: fromAgentDid,
    to: toAgentDid,
    scopes,
  });

  return { delegationChain: chain };
}

// ============================================================================
// Check Spending Limits
// ============================================================================

export async function checkSpendingLimit(
  bindingId: string,
  amount: number,
  currency: string
) {
  const binding = await prisma.binding.findUnique({
    where: { bindingId },
  });

  if (!binding || !binding.spendingLimits) {
    return { allowed: true };
  }

  const limits = binding.spendingLimits as {
    maxAmount: number;
    currency: string;
    period: string;
  };

  if (limits.currency !== currency) {
    return { allowed: false, reason: 'Currency mismatch' };
  }

  // Get period start based on limit period
  const periodStart = getPeriodStart(limits.period);

  // Sum spending in current period
  const spending = await prisma.spendingRecord.aggregate({
    where: {
      bindingId,
      currency,
      createdAt: { gte: periodStart },
    },
    _sum: { amount: true },
  });

  const currentSpend = Number(spending._sum.amount || 0);

  if (currentSpend + amount > limits.maxAmount) {
    return {
      allowed: false,
      reason: 'Spending limit exceeded',
      currentSpend,
      limit: limits.maxAmount,
      remaining: Math.max(0, limits.maxAmount - currentSpend),
    };
  }

  return {
    allowed: true,
    currentSpend,
    limit: limits.maxAmount,
    remaining: limits.maxAmount - currentSpend - amount,
  };
}

export async function recordSpending(
  bindingId: string,
  agentDid: string,
  humanDid: string,
  amount: number,
  currency: string,
  action: string,
  transactionId?: string
) {
  return prisma.spendingRecord.create({
    data: {
      bindingId,
      agentDid,
      humanDid,
      amount,
      currency,
      action,
      transactionId,
    },
  });
}

// ============================================================================
// Helper Functions
// ============================================================================

function generateBindingSignature(from: string, to: string, scopes: string[]): string {
  const data = `${from}:${to}:${scopes.join(',')}:${Date.now()}`;
  return Buffer.from(data).toString('base64');
}

function getPeriodStart(period: string): Date {
  const now = new Date();

  switch (period) {
    case 'per_transaction':
      return now;
    case 'hourly':
      return new Date(now.setMinutes(0, 0, 0));
    case 'daily':
      return new Date(now.setHours(0, 0, 0, 0));
    case 'weekly':
      const day = now.getDay();
      return new Date(now.setDate(now.getDate() - day));
    case 'monthly':
      return new Date(now.getFullYear(), now.getMonth(), 1);
    default:
      return now;
  }
}

// generateNonce is imported from @dat/crypto
