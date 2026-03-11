// ============================================================================
// Auth Routes — OAuth redirect flow and IMAP credential management
// Mounted at /api/v1/email/auth
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { encryptData, decryptData } from '../lib/encryption';
import { requireAuthWithUser } from '../middleware/auth';
import { storeTokens } from '../services/tokenManager';
import { registerWithDatAgent, unregisterFromDatAgent } from '../services/autoRegister';
import { resolveOAuthCredentials, isOAuthConfigured, invalidateOAuthConfigCache, OAUTH_CONFIG_INFO } from '../services/oauthConfigResolver';
import * as microsoft from '../providers/microsoft';
import * as google from '../providers/google';
import * as imap from '../providers/imap';
import { logger } from '../index';

const router = Router();

// ============================================================================
// PKCE Helpers
// ============================================================================

function generateCodeVerifier(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function generateCodeChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

function generateState(): string {
  return crypto.randomBytes(16).toString('hex');
}

// ============================================================================
// PUT /config/:provider — Save OAuth credentials (admin-only)
// ============================================================================

const oauthConfigSchema = z.object({
  clientId: z.string().min(5).max(200),
  clientSecret: z.string().min(5).max(500),
  tenantId: z.string().max(200).optional(),
});

router.put('/config/:provider', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    if (!auth.isAdmin) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const provider = (req.params as any).provider;
    if (!['microsoft', 'google'].includes(provider)) {
      res.status(400).json({ success: false, error: 'Invalid provider. Use: microsoft, google' });
      return;
    }

    const parsed = oauthConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: 'Invalid input', details: (parsed as any).error?.issues });
      return;
    }

    const { clientId, clientSecret, tenantId } = parsed.data;

    // Encrypt credentials
    const clientIdEncrypted = encryptData(clientId, OAUTH_CONFIG_INFO);
    const clientSecretEncrypted = encryptData(clientSecret, OAUTH_CONFIG_INFO);

    // Upsert config
    await prisma.oAuthProviderConfig.upsert({
      where: {
        organizationDid_provider: {
          organizationDid: auth.organizationDid,
          provider,
        },
      },
      update: {
        clientIdEncrypted,
        clientSecretEncrypted,
        tenantId: tenantId || (provider === 'microsoft' ? 'common' : null),
        enabled: true,
        lastValidatedAt: new Date(),
      },
      create: {
        organizationDid: auth.organizationDid,
        provider,
        clientIdEncrypted,
        clientSecretEncrypted,
        tenantId: tenantId || (provider === 'microsoft' ? 'common' : null),
        enabled: true,
        lastValidatedAt: new Date(),
      },
    });

    // Invalidate cache
    await invalidateOAuthConfigCache(auth.organizationDid, provider);

    logger.info('OAuth config saved', { orgDid: auth.organizationDid, provider });

    res.json({
      success: true,
      data: { configured: true, provider, tenantId: tenantId || 'common' },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /config/:provider — Get OAuth config status (admin-only, no secrets)
// ============================================================================

router.get('/config/:provider', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    const provider = (req.params as any).provider;
    if (!['microsoft', 'google'].includes(provider)) {
      res.status(400).json({ success: false, error: 'Invalid provider. Use: microsoft, google' });
      return;
    }

    const status = await isOAuthConfigured(auth.organizationDid, provider as 'microsoft' | 'google');

    res.json({ success: true, data: status });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DELETE /config/:provider — Remove OAuth config (admin-only)
// ============================================================================

router.delete('/config/:provider', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    if (!auth.isAdmin) {
      res.status(403).json({ success: false, error: 'Admin access required' });
      return;
    }

    const provider = (req.params as any).provider;
    if (!['microsoft', 'google'].includes(provider)) {
      res.status(400).json({ success: false, error: 'Invalid provider. Use: microsoft, google' });
      return;
    }

    await prisma.oAuthProviderConfig.deleteMany({
      where: {
        organizationDid: auth.organizationDid,
        provider,
      },
    });

    await invalidateOAuthConfigCache(auth.organizationDid, provider);

    logger.info('OAuth config removed', { orgDid: auth.organizationDid, provider });

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /connect/:provider — Initiate OAuth flow
// ============================================================================

router.get('/connect/:provider', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    const provider = (req.params as any).provider;
    if (!['microsoft', 'google'].includes(provider)) {
      res.status(400).json({ success: false, error: 'Invalid provider. Use: microsoft, google' });
      return;
    }

    // Resolve OAuth credentials (database or env vars)
    let credentials;
    try {
      credentials = await resolveOAuthCredentials(auth.organizationDid, provider as 'microsoft' | 'google');
    } catch (error: any) {
      res.status(400).json({ success: false, error: error.message });
      return;
    }

    // Generate PKCE pair
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = generateCodeChallenge(codeVerifier);
    const state = generateState();

    // Use redirect URI from credentials (may come from DB config or env)
    const redirectUri = credentials.redirectUri;

    // Store state in DB (10-min expiry)
    await prisma.oAuthState.create({
      data: {
        state,
        orgDid: auth.organizationDid,
        provider,
        codeVerifier,
        redirectUrl: redirectUri,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    // Build authorization URL with resolved credentials
    let authUrl: string;
    if (provider === 'microsoft') {
      authUrl = microsoft.buildAuthorizationUrl(redirectUri, state, codeChallenge, {
        clientId: credentials.clientId,
        tenantId: credentials.tenantId,
      });
    } else {
      authUrl = google.buildAuthorizationUrl(redirectUri, state, codeChallenge, {
        clientId: credentials.clientId,
      });
    }

    // Redirect to provider
    res.redirect(authUrl);
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /callback/:provider — OAuth callback handler
// ============================================================================

router.get('/callback/:provider', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const provider = (req.params as any).provider;
    const code = req.query.code as string;
    const state = req.query.state as string;
    const error = req.query.error as string;

    // Handle OAuth errors
    if (error) {
      logger.warn('OAuth error', { provider, error, description: req.query.error_description });
      sendCallbackPage(res, false, `OAuth error: ${error}`);
      return;
    }

    if (!code || !state) {
      sendCallbackPage(res, false, 'Missing authorization code or state');
      return;
    }

    // Validate state
    const oauthState = await prisma.oAuthState.findUnique({ where: { state } });
    if (!oauthState) {
      sendCallbackPage(res, false, 'Invalid or expired state. Please try again.');
      return;
    }

    if (oauthState.expiresAt < new Date()) {
      await prisma.oAuthState.delete({ where: { id: oauthState.id } });
      sendCallbackPage(res, false, 'OAuth session expired. Please try again.');
      return;
    }

    if (oauthState.provider !== provider) {
      sendCallbackPage(res, false, 'Provider mismatch');
      return;
    }

    // Clean up state immediately
    await prisma.oAuthState.delete({ where: { id: oauthState.id } });

    // Resolve OAuth credentials (database or env vars)
    let credentials;
    try {
      credentials = await resolveOAuthCredentials(oauthState.orgDid, provider as 'microsoft' | 'google');
    } catch (credError: any) {
      logger.error('Failed to resolve OAuth credentials in callback', { provider, error: credError.message });
      sendCallbackPage(res, false, `OAuth not configured: ${credError.message}`);
      return;
    }

    // Exchange code for tokens
    let tokens: { accessToken: string; refreshToken: string; expiresIn: number; scopes: string };
    const redirectUri = oauthState.redirectUrl || '';

    if (provider === 'microsoft') {
      tokens = await microsoft.exchangeCodeForTokens(code, oauthState.codeVerifier, redirectUri, {
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
        tenantId: credentials.tenantId,
      });
    } else if (provider === 'google') {
      tokens = await google.exchangeCodeForTokens(code, oauthState.codeVerifier, redirectUri, {
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
      });
    } else {
      sendCallbackPage(res, false, `Unsupported provider: ${provider}`);
      return;
    }

    // Fetch user profile
    let profile: { email: string; displayName: string };
    if (provider === 'microsoft') {
      profile = await microsoft.getProfile(tokens.accessToken);
    } else {
      profile = await google.getProfile(tokens.accessToken);
    }

    // Upsert connection
    const connection = await prisma.emailConnection.upsert({
      where: {
        organizationDid_provider: {
          organizationDid: oauthState.orgDid,
          provider,
        },
      },
      update: {
        userEmail: profile.email,
        displayName: profile.displayName,
        accessTokenEncrypted: encryptData(tokens.accessToken),
        refreshTokenEncrypted: encryptData(tokens.refreshToken),
        tokenExpiresAt: new Date(Date.now() + tokens.expiresIn * 1000),
        scopes: tokens.scopes,
        status: 'active',
        lastError: null,
        calendarEnabled: true,
      },
      create: {
        organizationDid: oauthState.orgDid,
        provider,
        userEmail: profile.email,
        displayName: profile.displayName,
        accessTokenEncrypted: encryptData(tokens.accessToken),
        refreshTokenEncrypted: encryptData(tokens.refreshToken),
        tokenExpiresAt: new Date(Date.now() + tokens.expiresIn * 1000),
        scopes: tokens.scopes,
        status: 'active',
        calendarEnabled: true,
      },
    });

    // Auto-register as Connected App in dat-agent
    const connectedAppId = await registerWithDatAgent(
      oauthState.orgDid,
      provider,
      profile.email,
      true,
    );

    if (connectedAppId) {
      await prisma.emailConnection.update({
        where: { id: connection.id },
        data: { connectedAppId },
      });
    }

    logger.info('OAuth connection established', {
      provider,
      orgDid: oauthState.orgDid,
      email: profile.email,
      connectedAppId,
    });

    sendCallbackPage(res, true, undefined, provider, profile.email);
  } catch (error: any) {
    logger.error('OAuth callback error', { error: error.message });
    sendCallbackPage(res, false, `Connection failed: ${error.message}`);
  }
});

// ============================================================================
// POST /connect/imap — Register IMAP/SMTP connection
// ============================================================================

const imapConfigSchema = z.object({
  imapHost: z.string().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535).default(993),
  smtpHost: z.string().min(1).max(255),
  smtpPort: z.number().int().min(1).max(65535).default(587),
  user: z.string().min(1).max(255),
  password: z.string().min(1).max(500),
});

router.post('/connect/imap', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    const parsed = imapConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid configuration',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const config = parsed.data;

    // Test connection before saving
    const test = await imap.testConnection({
      imapHost: config.imapHost,
      imapPort: config.imapPort,
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      user: config.user,
      password: config.password,
    });

    if (!test.success) {
      res.status(400).json({
        success: false,
        error: `Connection test failed: ${test.error}`,
      });
      return;
    }

    // Encrypt credentials
    const credentialsEncrypted = encryptData(JSON.stringify({
      user: config.user,
      password: config.password,
    }));

    // Upsert connection
    const connection = await prisma.emailConnection.upsert({
      where: {
        organizationDid_provider: {
          organizationDid: auth.organizationDid,
          provider: 'imap',
        },
      },
      update: {
        userEmail: config.user,
        imapHost: config.imapHost,
        imapPort: config.imapPort,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
        credentialsEncrypted,
        status: 'active',
        lastError: null,
        calendarEnabled: false,
      },
      create: {
        organizationDid: auth.organizationDid,
        provider: 'imap',
        userEmail: config.user,
        imapHost: config.imapHost,
        imapPort: config.imapPort,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
        credentialsEncrypted,
        status: 'active',
        calendarEnabled: false,
      },
    });

    // Auto-register as Connected App
    const connectedAppId = await registerWithDatAgent(
      auth.organizationDid,
      'imap',
      config.user,
      false,
    );

    if (connectedAppId) {
      await prisma.emailConnection.update({
        where: { id: connection.id },
        data: { connectedAppId },
      });
    }

    logger.info('IMAP connection established', {
      orgDid: auth.organizationDid,
      email: config.user,
      connectedAppId,
    });

    res.json({
      success: true,
      data: {
        provider: 'imap',
        email: config.user,
        status: 'active',
        calendarEnabled: false,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// POST /disconnect — Remove a provider connection
// ============================================================================

router.post('/disconnect', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    const { provider } = req.body;
    if (!provider || !['microsoft', 'google', 'imap'].includes(provider)) {
      res.status(400).json({ success: false, error: 'Invalid provider' });
      return;
    }

    const connection = await prisma.emailConnection.findUnique({
      where: {
        organizationDid_provider: {
          organizationDid: auth.organizationDid,
          provider,
        },
      },
    });

    if (!connection) {
      res.status(404).json({ success: false, error: 'Connection not found' });
      return;
    }

    // Unregister from dat-agent if we have a connectedAppId
    if (connection.connectedAppId) {
      await unregisterFromDatAgent(auth.organizationDid, connection.connectedAppId);
    }

    // Delete connection
    await prisma.emailConnection.delete({ where: { id: connection.id } });

    logger.info('Provider disconnected', {
      provider,
      orgDid: auth.organizationDid,
      email: connection.userEmail,
    });

    res.json({ success: true, message: `${provider} disconnected` });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET /status — Get connection status for all providers
// ============================================================================

router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;

    if (!auth.organizationDid) {
      res.status(400).json({ success: false, error: 'Organization DID required' });
      return;
    }

    const connections = await prisma.emailConnection.findMany({
      where: { organizationDid: auth.organizationDid },
      select: {
        provider: true,
        userEmail: true,
        displayName: true,
        status: true,
        lastError: true,
        lastUsedAt: true,
        calendarEnabled: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // Check OAuth config status for Microsoft and Google
    const [msConfig, googleConfig] = await Promise.all([
      isOAuthConfigured(auth.organizationDid, 'microsoft').catch(() => ({ configured: false, source: 'none' as const })),
      isOAuthConfigured(auth.organizationDid, 'google').catch(() => ({ configured: false, source: 'none' as const })),
    ]);

    const providers: Record<string, any> = {
      microsoft: { connected: false, oauthConfigured: msConfig.configured, oauthSource: msConfig.source },
      google: { connected: false, oauthConfigured: googleConfig.configured, oauthSource: googleConfig.source },
      imap: { connected: false },
    };

    for (const conn of connections) {
      const base: any = {
        connected: conn.status === 'active',
        email: conn.userEmail,
        displayName: conn.displayName,
        status: conn.status,
        lastError: conn.lastError,
        lastUsedAt: conn.lastUsedAt?.toISOString() || null,
        calendarEnabled: conn.calendarEnabled,
        connectedAt: conn.createdAt.toISOString(),
      };
      // Preserve oauthConfigured for OAuth providers
      if (conn.provider === 'microsoft' || conn.provider === 'google') {
        base.oauthConfigured = providers[conn.provider].oauthConfigured;
        base.oauthSource = providers[conn.provider].oauthSource;
      }
      providers[conn.provider] = base;
    }

    res.json({ success: true, data: providers });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Helper — Send OAuth callback page (closes popup window)
// ============================================================================

function sendCallbackPage(
  res: Response,
  success: boolean,
  errorMsg?: string,
  provider?: string,
  email?: string,
): void {
  const message = success
    ? JSON.stringify({ type: 'email-connected', provider, email })
    : JSON.stringify({ type: 'email-error', error: errorMsg });

  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html>
<head><title>${success ? 'Connected!' : 'Connection Failed'}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #e2e8f0; }
  .container { text-align: center; padding: 2rem; }
  .icon { font-size: 3rem; margin-bottom: 1rem; }
  h2 { margin: 0 0 0.5rem; }
  p { color: #94a3b8; }
  .error { color: #f87171; }
</style>
</head>
<body>
<div class="container">
  <div class="icon">${success ? '✅' : '❌'}</div>
  <h2>${success ? 'Connected!' : 'Connection Failed'}</h2>
  <p${success ? '' : ' class="error"'}>${success ? `${email} is now connected.` : errorMsg}</p>
  <p id="closeMsg">This window will close automatically...</p>
</div>
<script>
  if (window.opener) {
    window.opener.postMessage(${message}, window.location.origin);
  }
  setTimeout(function() {
    window.close();
    // If window.close() was blocked by the browser, show manual close message
    setTimeout(function() {
      var msg = document.getElementById('closeMsg');
      if (msg) msg.textContent = 'You can close this window now.';
    }, 500);
  }, 1500);
</script>
</body>
</html>`);
}

// ============================================================================
// Export
// ============================================================================

export { router as authRoutes };
