// ============================================================================
// Session Service - Binding Session Management
// ============================================================================

import { prisma, Prisma } from '../lib/prisma.js';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { logger } from '../index.js';

// ============================================================================
// Types
// ============================================================================

export interface CreateSessionInput {
  bindingId: string;
  ipAddress?: string;
  userAgent?: string;
  deviceFingerprint?: string;
  geolocation?: {
    latitude: number;
    longitude: number;
    country?: string;
    city?: string;
  };
  expiresIn?: number; // seconds, default 24 hours
}

// ============================================================================
// Create Session
// ============================================================================

export async function createSession(input: CreateSessionInput) {
  const binding = await prisma.binding.findUnique({
    where: { bindingId: input.bindingId },
  });

  if (!binding) {
    throw new Error('Binding not found');
  }

  if (binding.status !== 'active') {
    throw new Error('Binding is not active');
  }

  if (binding.expiresAt < new Date()) {
    throw new Error('Binding has expired');
  }

  // Generate session token
  const token = generateSessionToken();
  const tokenHash = hashToken(token);

  // Calculate expiration (default 24 hours, max is binding expiration)
  const expiresIn = input.expiresIn || 86400; // 24 hours
  const sessionExpiry = new Date(Date.now() + expiresIn * 1000);
  const expiresAt = sessionExpiry < binding.expiresAt ? sessionExpiry : binding.expiresAt;

  const session = await prisma.bindingSession.create({
    data: {
      bindingId: input.bindingId,
      humanDid: binding.humanDid,
      agentDid: binding.agentDid,
      token,
      tokenHash,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      deviceFingerprint: input.deviceFingerprint,
      geolocation: (input.geolocation as Prisma.InputJsonValue) || undefined,
      expiresAt,
    },
  });

  logger.info('Session created', {
    sessionId: session.sessionId,
    bindingId: input.bindingId,
  });

  return {
    sessionId: session.sessionId,
    token, // Only returned once!
    humanDid: session.humanDid,
    agentDid: session.agentDid,
    expiresAt: session.expiresAt,
  };
}

// ============================================================================
// Verify Session
// ============================================================================

export async function verifySession(token: string) {
  const tokenHash = hashToken(token);

  const session = await prisma.bindingSession.findUnique({
    where: { tokenHash },
    include: {
      binding: true,
    },
  });

  if (!session) {
    return { valid: false, reason: 'Session not found' };
  }

  if (session.status !== 'active') {
    return { valid: false, reason: `Session is ${session.status}` };
  }

  if (session.expiresAt < new Date()) {
    // Mark as expired
    await prisma.bindingSession.update({
      where: { sessionId: session.sessionId },
      data: { status: 'expired' },
    });
    return { valid: false, reason: 'Session has expired' };
  }

  if (session.binding.status !== 'active') {
    return { valid: false, reason: 'Binding is not active' };
  }

  // Update last activity
  await prisma.bindingSession.update({
    where: { sessionId: session.sessionId },
    data: { lastActivityAt: new Date() },
  });

  return {
    valid: true,
    session: {
      sessionId: session.sessionId,
      bindingId: session.bindingId,
      humanDid: session.humanDid,
      agentDid: session.agentDid,
      scopes: session.binding.scopes,
      spendingLimits: session.binding.spendingLimits,
      expiresAt: session.expiresAt,
    },
  };
}

// ============================================================================
// Get Session
// ============================================================================

export async function getSession(sessionId: string) {
  const session = await prisma.bindingSession.findUnique({
    where: { sessionId },
    include: {
      binding: true,
    },
  });

  if (!session) {
    throw new Error('Session not found');
  }

  return {
    sessionId: session.sessionId,
    bindingId: session.bindingId,
    humanDid: session.humanDid,
    agentDid: session.agentDid,
    status: session.status,
    ipAddress: session.ipAddress,
    userAgent: session.userAgent,
    lastActivityAt: session.lastActivityAt,
    expiresAt: session.expiresAt,
    createdAt: session.createdAt,
    binding: {
      scopes: session.binding.scopes,
      spendingLimits: session.binding.spendingLimits,
      verificationLevel: session.binding.verificationLevel,
    },
  };
}

// ============================================================================
// List Sessions
// ============================================================================

export async function listSessions(bindingId: string, options: {
  status?: string;
  limit?: number;
  offset?: number;
} = {}) {
  const { status, limit = 50, offset = 0 } = options;

  const where: any = { bindingId };
  if (status) where.status = status;

  const [sessions, total] = await Promise.all([
    prisma.bindingSession.findMany({
      where,
      take: limit,
      skip: offset,
      orderBy: { createdAt: 'desc' },
      select: {
        sessionId: true,
        status: true,
        ipAddress: true,
        userAgent: true,
        lastActivityAt: true,
        expiresAt: true,
        createdAt: true,
      },
    }),
    prisma.bindingSession.count({ where }),
  ]);

  return {
    sessions,
    pagination: { total, limit, offset, hasMore: offset + sessions.length < total },
  };
}

// ============================================================================
// Revoke Session
// ============================================================================

export async function revokeSession(sessionId: string) {
  const session = await prisma.bindingSession.findUnique({
    where: { sessionId },
  });

  if (!session) {
    throw new Error('Session not found');
  }

  if (session.status !== 'active') {
    throw new Error('Session is not active');
  }

  await prisma.bindingSession.update({
    where: { sessionId },
    data: { status: 'revoked' },
  });

  logger.info('Session revoked', { sessionId });

  return { revoked: true };
}

// ============================================================================
// Revoke All Sessions
// ============================================================================

export async function revokeAllSessions(bindingId: string) {
  const result = await prisma.bindingSession.updateMany({
    where: { bindingId, status: 'active' },
    data: { status: 'revoked' },
  });

  logger.info('All sessions revoked', { bindingId, count: result.count });

  return { revoked: result.count };
}

// ============================================================================
// Cleanup Expired Sessions
// ============================================================================

export async function cleanupExpiredSessions() {
  const result = await prisma.bindingSession.updateMany({
    where: {
      status: 'active',
      expiresAt: { lt: new Date() },
    },
    data: { status: 'expired' },
  });

  logger.info('Expired sessions cleaned up', { count: result.count });

  return { cleaned: result.count };
}

// ============================================================================
// Helper Functions
// ============================================================================

function generateSessionToken(): string {
  return `dat_sess_${crypto.randomBytes(32).toString('hex')}`;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
