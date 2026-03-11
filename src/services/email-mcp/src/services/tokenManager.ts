// ============================================================================
// Token Manager — OAuth token lifecycle management
// Handles token refresh for Microsoft and Google connections
// Background worker refreshes expiring tokens every 15 minutes
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { encryptData, decryptData } from '../lib/encryption';
import * as microsoft from '../providers/microsoft';
import * as google from '../providers/google';
import { logger } from '../index';

const REFRESH_INTERVAL = 15 * 60 * 1000; // 15 minutes
const REFRESH_BUFFER = 5 * 60 * 1000; // 5 minutes before expiry
const LOCK_KEY = 'dat:email-mcp:refresh:lock';
const LOCK_TTL = 300; // 5 minutes

let refreshTimer: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Get Valid Access Token — auto-refresh if expiring soon
// ============================================================================

export async function getValidToken(orgDid: string, provider: string): Promise<string> {
  const connection = await prisma.emailConnection.findUnique({
    where: { organizationDid_provider: { organizationDid: orgDid, provider } },
  });

  if (!connection) {
    throw new Error(`No ${provider} connection found for org ${orgDid}`);
  }

  if (connection.status !== 'active') {
    throw new Error(`${provider} connection is ${connection.status}: ${connection.lastError || 'disconnected'}`);
  }

  // IMAP connections don't have OAuth tokens
  if (provider === 'imap') {
    throw new Error('IMAP connections do not use OAuth tokens');
  }

  if (!connection.accessTokenEncrypted || !connection.refreshTokenEncrypted) {
    throw new Error(`No tokens stored for ${provider} connection`);
  }

  // Check if token is still valid (with 5-min buffer)
  const expiresAt = connection.tokenExpiresAt?.getTime() || 0;
  const now = Date.now();

  if (expiresAt > now + REFRESH_BUFFER) {
    // Token is still valid
    return decryptData(connection.accessTokenEncrypted);
  }

  // Token is expiring or expired — refresh it
  logger.info('Refreshing expiring token', { orgDid, provider });
  return refreshToken(connection.id);
}

// ============================================================================
// Refresh Token — exchange refresh token for new access token
// ============================================================================

export async function refreshToken(connectionId: string): Promise<string> {
  const connection = await prisma.emailConnection.findUnique({
    where: { id: connectionId },
  });

  if (!connection || !connection.refreshTokenEncrypted) {
    throw new Error('Connection or refresh token not found');
  }

  const refreshTokenValue = decryptData(connection.refreshTokenEncrypted);

  try {
    let result: { accessToken: string; refreshToken: string; expiresIn: number };

    // Resolve OAuth credentials from database or env vars
    let oauthCredentials: any;
    try {
      const { resolveOAuthCredentials } = await import('./oauthConfigResolver');
      oauthCredentials = await resolveOAuthCredentials(
        connection.organizationDid,
        connection.provider as 'microsoft' | 'google',
      );
    } catch {
      // Fallback: provider functions will use process.env
      oauthCredentials = null;
    }

    if (connection.provider === 'microsoft') {
      result = await microsoft.refreshAccessToken(refreshTokenValue, oauthCredentials ? {
        clientId: oauthCredentials.clientId,
        clientSecret: oauthCredentials.clientSecret,
        tenantId: oauthCredentials.tenantId,
      } : undefined);
    } else if (connection.provider === 'google') {
      result = await google.refreshAccessToken(refreshTokenValue, oauthCredentials ? {
        clientId: oauthCredentials.clientId,
        clientSecret: oauthCredentials.clientSecret,
      } : undefined);
    } else {
      throw new Error(`Unsupported provider for token refresh: ${connection.provider}`);
    }

    // Store updated tokens
    const accessTokenEncrypted = encryptData(result.accessToken);
    const refreshTokenEncrypted = encryptData(result.refreshToken);
    const tokenExpiresAt = new Date(Date.now() + result.expiresIn * 1000);

    await prisma.emailConnection.update({
      where: { id: connectionId },
      data: {
        accessTokenEncrypted,
        refreshTokenEncrypted,
        tokenExpiresAt,
        status: 'active',
        lastError: null,
      },
    });

    logger.info('Token refreshed successfully', {
      connectionId,
      provider: connection.provider,
      orgDid: connection.organizationDid,
      expiresAt: tokenExpiresAt.toISOString(),
    });

    return result.accessToken;
  } catch (error: any) {
    logger.error('Token refresh failed', {
      connectionId,
      provider: connection.provider,
      error: error.message,
    });

    // Mark connection as disconnected
    await prisma.emailConnection.update({
      where: { id: connectionId },
      data: {
        status: 'error',
        lastError: `Token refresh failed: ${error.message}`,
      },
    });

    throw new Error(`Token refresh failed: ${error.message}`);
  }
}

// ============================================================================
// Store Tokens — encrypt and save after OAuth exchange
// ============================================================================

export async function storeTokens(
  connectionId: string,
  tokens: { accessToken: string; refreshToken: string; expiresIn: number; scopes?: string },
): Promise<void> {
  const accessTokenEncrypted = encryptData(tokens.accessToken);
  const refreshTokenEncrypted = encryptData(tokens.refreshToken);
  const tokenExpiresAt = new Date(Date.now() + tokens.expiresIn * 1000);

  await prisma.emailConnection.update({
    where: { id: connectionId },
    data: {
      accessTokenEncrypted,
      refreshTokenEncrypted,
      tokenExpiresAt,
      scopes: tokens.scopes || null,
      status: 'active',
      lastError: null,
    },
  });
}

// ============================================================================
// Get Decrypted IMAP Credentials
// ============================================================================

export async function getImapCredentials(orgDid: string): Promise<{
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  user: string;
  password: string;
} | null> {
  const connection = await prisma.emailConnection.findUnique({
    where: { organizationDid_provider: { organizationDid: orgDid, provider: 'imap' } },
  });

  if (!connection || !connection.credentialsEncrypted) return null;

  const creds = JSON.parse(decryptData(connection.credentialsEncrypted));
  return {
    imapHost: connection.imapHost || '',
    imapPort: connection.imapPort || 993,
    smtpHost: connection.smtpHost || '',
    smtpPort: connection.smtpPort || 587,
    user: creds.user,
    password: creds.password,
  };
}

// ============================================================================
// Background Refresh Worker — refreshes expiring tokens every 15 minutes
// ============================================================================

async function refreshExpiringTokens(): Promise<void> {
  // Acquire distributed lock
  const lockAcquired = await redis.set(LOCK_KEY, process.pid.toString(), 'EX', LOCK_TTL, 'NX');
  if (!lockAcquired) {
    logger.debug('Token refresh lock already held by another instance');
    return;
  }

  try {
    // Find connections expiring within 15 minutes
    const expiringCutoff = new Date(Date.now() + REFRESH_INTERVAL);
    const connections = await prisma.emailConnection.findMany({
      where: {
        provider: { in: ['microsoft', 'google'] },
        status: 'active',
        tokenExpiresAt: { lt: expiringCutoff },
        refreshTokenEncrypted: { not: null },
      },
      select: { id: true, provider: true, organizationDid: true },
    });

    if (connections.length > 0) {
      logger.info(`Refreshing ${connections.length} expiring tokens`);
    }

    for (const conn of connections) {
      try {
        await refreshToken(conn.id);
      } catch (err: any) {
        logger.warn('Background token refresh failed', {
          connectionId: conn.id,
          provider: conn.provider,
          error: err.message,
        });
      }
    }

    // Cleanup expired OAuth states (>10 min old)
    const expiredStates = await prisma.oAuthState.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (expiredStates.count > 0) {
      logger.debug(`Cleaned up ${expiredStates.count} expired OAuth states`);
    }
  } catch (error: any) {
    logger.error('Token refresh worker error', { error: error.message });
  } finally {
    await redis.del(LOCK_KEY).catch(() => {});
  }
}

// ============================================================================
// Worker Lifecycle
// ============================================================================

export function startRefreshWorker(): void {
  logger.info('Starting token refresh worker (15-min interval)');

  // Initial run after 60 seconds
  setTimeout(() => {
    refreshExpiringTokens().catch(err =>
      logger.error('Initial token refresh failed', { error: err.message }),
    );
  }, 60000);

  // Schedule recurring refreshes
  refreshTimer = setInterval(() => {
    refreshExpiringTokens().catch(err =>
      logger.error('Scheduled token refresh failed', { error: err.message }),
    );
  }, REFRESH_INTERVAL);
}

export function stopRefreshWorker(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
    logger.info('Token refresh worker stopped');
  }
}
