// ============================================================================
// OAuth Config Resolver — resolves OAuth credentials from database or env vars
// Follows the BYOK pattern: database config takes priority, env vars as fallback
// ============================================================================

import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { decryptData } from '../lib/encryption';
import { logger } from '../index';

const OAUTH_CONFIG_INFO = 'dat-email-mcp-oauth-config-encryption';
const CACHE_TTL = 300; // 5 minutes

export interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
  tenantId: string;
  redirectUri: string;
  source: 'database' | 'environment';
}

/**
 * Resolve OAuth credentials for a given org + provider.
 * Priority: database (per-org config) > environment variables.
 * Throws if neither source has credentials.
 */
export async function resolveOAuthCredentials(
  orgDid: string,
  provider: 'microsoft' | 'google',
): Promise<OAuthCredentials> {
  const cacheKey = `dat:email-mcp:oauth-config:${orgDid}:${provider}`;

  // Check Redis cache for source indicator
  try {
    const cached = await redis.get(cacheKey);
    if (cached === 'env') {
      return resolveFromEnv(provider);
    }
    // If cached === 'db', still need to decrypt from DB (don't cache secrets)
  } catch {
    // Redis miss or error — continue to DB lookup
  }

  // Check database
  try {
    const config = await prisma.oAuthProviderConfig.findUnique({
      where: {
        organizationDid_provider: { organizationDid: orgDid, provider },
      },
    });

    if (config && config.enabled) {
      const clientId = decryptData(config.clientIdEncrypted, OAUTH_CONFIG_INFO);
      const clientSecret = decryptData(config.clientSecretEncrypted, OAUTH_CONFIG_INFO);

      const baseUrl = process.env.BASE_URL || 'https://www.datops.ai';
      const defaultRedirectUri = `${baseUrl}/api/v1/email/auth/callback/${provider}`;

      // Cache the source indicator (not the secrets)
      try { await redis.set(cacheKey, 'db', 'EX', CACHE_TTL); } catch {}

      return {
        clientId,
        clientSecret,
        tenantId: config.tenantId || (provider === 'microsoft' ? 'common' : ''),
        redirectUri: config.redirectUri || defaultRedirectUri,
        source: 'database',
      };
    }
  } catch (error: any) {
    logger.warn('Failed to resolve OAuth config from database', {
      orgDid, provider, error: error.message,
    });
  }

  // Fallback to environment variables
  const envCreds = resolveFromEnv(provider);

  // Cache the source indicator
  try { await redis.set(cacheKey, 'env', 'EX', CACHE_TTL); } catch {}

  return envCreds;
}

/**
 * Resolve credentials from environment variables.
 * Throws if required env vars are not set.
 */
function resolveFromEnv(provider: 'microsoft' | 'google'): OAuthCredentials {
  const baseUrl = process.env.BASE_URL || 'https://www.datops.ai';

  if (provider === 'microsoft') {
    const clientId = process.env.MICROSOFT_CLIENT_ID || '';
    const clientSecret = process.env.MICROSOFT_CLIENT_SECRET || '';

    if (!clientId || !clientSecret) {
      throw new Error('Microsoft OAuth not configured. Set up credentials in Settings or set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET environment variables.');
    }

    return {
      clientId,
      clientSecret,
      tenantId: process.env.MICROSOFT_TENANT_ID || 'common',
      redirectUri: process.env.MICROSOFT_REDIRECT_URI || `${baseUrl}/api/v1/email/auth/callback/microsoft`,
      source: 'environment',
    };
  }

  // Google
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';

  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth not configured. Set up credentials in Settings or set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET environment variables.');
  }

  return {
    clientId,
    clientSecret,
    tenantId: '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || `${baseUrl}/api/v1/email/auth/callback/google`,
    source: 'environment',
  };
}

/**
 * Check if OAuth credentials are configured for a given org + provider.
 * Returns { configured, source } without decrypting secrets.
 */
export async function isOAuthConfigured(
  orgDid: string,
  provider: 'microsoft' | 'google',
): Promise<{ configured: boolean; source: 'database' | 'environment' | 'none'; tenantId?: string }> {
  // Check database first
  try {
    const config = await prisma.oAuthProviderConfig.findUnique({
      where: {
        organizationDid_provider: { organizationDid: orgDid, provider },
      },
      select: { enabled: true, tenantId: true },
    });

    if (config && config.enabled) {
      return { configured: true, source: 'database', tenantId: config.tenantId || undefined };
    }
  } catch {}

  // Check env vars
  if (provider === 'microsoft') {
    if (process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET) {
      return { configured: true, source: 'environment' };
    }
  } else {
    if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
      return { configured: true, source: 'environment' };
    }
  }

  return { configured: false, source: 'none' };
}

/**
 * Invalidate the cached OAuth config for a given org + provider.
 */
export async function invalidateOAuthConfigCache(orgDid: string, provider: string): Promise<void> {
  const cacheKey = `dat:email-mcp:oauth-config:${orgDid}:${provider}`;
  try { await redis.del(cacheKey); } catch {}
}

export { OAUTH_CONFIG_INFO };
