// ============================================================================
// SAML 2.0 SSO Routes — SP-initiated SSO
// ============================================================================
//
// Endpoints:
//   GET  /metadata/:orgId       — Public SP metadata XML for IdP registration
//   POST /init                  — Start SSO flow (email → resolve domain → redirect URL)
//   POST /acs                   — Assertion Consumer Service (IdP POST-back)
//   POST /check-domain          — Check if email domain has SSO enabled
//   GET  /config                — Admin: get org's SAML config
//   PUT  /config                — Admin: create/update SAML config
//   DELETE /config              — Admin: remove SAML config
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as crypto from 'crypto';
import { hashAPIKey } from '@dat/crypto';
import { DATError, ErrorCodes } from '../middleware/errorHandler.js';
import { setSecureSessionCookie } from '../middleware/security.js';
import { getClientIP } from '../middleware/security.js';
import { securityEventService } from '../services/securityEvents.js';
import { prisma } from '../lib/prisma.js';
import { getSessionKey, setSessionKey, setUserSession, sessionRedis } from './auth.js';
import { generateAPIKey } from '@dat/crypto';
import { logger } from '../index.js';
import {
  buildSamlInstance,
  generateAuthRequest,
  validateAssertion,
  resolveOrgBySamlDomain,
  jitProvisionUser,
  generateSpMetadataXml,
  generateSpKeyPair,
  encryptSpPrivateKey,
  extractEmailDomain,
} from '../services/samlService.js';

const router = Router();

const BASE_URL = process.env.BASE_URL || 'https://www.datops.ai';
const SESSION_TTL_SECONDS = 24 * 60 * 60; // 24 hours

// ============================================================================
// Session Auth Helper (same pattern as team.ts)
// ============================================================================

interface SessionUser {
  userId: string;
  role: string;
  organizationId: string;
  organizationDid: string;
}

async function resolveSessionUser(req: Request): Promise<SessionUser> {
  const apiKey = req.cookies?.dat_api_key;
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('dat_')) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Authentication required', 401);
  }
  const keyHash = hashAPIKey(apiKey);
  const sessionData = await getSessionKey(keyHash);
  if (!sessionData || sessionData.expiresAt < new Date()) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Session expired. Please log in again.', 401);
  }
  const org = await prisma.organization.findUnique({
    where: { did: sessionData.organizationDid },
    select: { id: true, did: true },
  });
  if (!org) {
    throw new DATError(ErrorCodes.UNAUTHORIZED, 'Organization not found', 401);
  }
  return {
    userId: sessionData.userId,
    role: sessionData.role || 'member',
    organizationId: org.id,
    organizationDid: org.did,
  };
}

function requireAdmin(user: SessionUser): void {
  if (user.role !== 'admin') {
    throw new DATError(ErrorCodes.FORBIDDEN, 'Admin access required', 403);
  }
}

// ============================================================================
// Validation Schemas
// ============================================================================

const InitSSOSchema = z.object({
  email: z.string().email(),
});

const CheckDomainSchema = z.object({
  email: z.string().email(),
});

const SaveConfigSchema = z.object({
  idpType: z.enum(['okta', 'azure', 'generic']),
  idpEntityId: z.string().min(1).max(500),
  idpSsoUrl: z.string().url().max(1000),
  idpCertificate: z.string().min(50).max(10000),
  idpCertificateBackup: z.string().max(10000).optional().nullable(),
  emailDomain: z.string().min(3).max(100).regex(/^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/i),
  enabled: z.boolean().optional().default(false),
  enforceSSO: z.boolean().optional().default(false),
  jitProvisioning: z.boolean().optional().default(true),
  defaultRole: z.enum(['admin', 'member', 'viewer']).optional().default('member'),
  attributeMapping: z.record(z.string()).optional().default({}),
});

// ============================================================================
// GET /metadata/:orgId — Public SP metadata XML
// ============================================================================

router.get(
  '/metadata/:orgId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { orgId } = req.params;
      const config = await prisma.samlConfig.findUnique({
        where: { organizationId: orgId },
      });
      if (!config) {
        throw new DATError(ErrorCodes.INVALID_REQUEST, 'SAML configuration not found', 404);
      }
      const metadata = generateSpMetadataXml(config as any);
      res.set('Content-Type', 'application/xml');
      res.send(metadata);
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// POST /init — Start SSO flow
// ============================================================================

router.post(
  '/init',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = InitSSOSchema.parse(req.body);
      const domain = extractEmailDomain(input.email);
      if (!domain) {
        throw new DATError(ErrorCodes.VALIDATION_ERROR, 'Invalid email address', 400);
      }

      const config = await resolveOrgBySamlDomain(domain);
      if (!config) {
        throw new DATError(ErrorCodes.INVALID_REQUEST, 'SSO is not configured for this email domain', 404);
      }

      const redirectUrl = await generateAuthRequest(config as any);

      res.json({
        success: true,
        data: { redirectUrl },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// POST /acs — Assertion Consumer Service (IdP POST-back)
// ============================================================================

router.post(
  '/acs',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { SAMLResponse, RelayState } = req.body;
      if (!SAMLResponse) {
        return res.redirect(`${BASE_URL}/pages/login.html?sso_error=${encodeURIComponent('Missing SAML response')}`);
      }

      // We need to figure out which org this assertion belongs to.
      // The RelayState contains the org info (stored in Redis during /init).
      // First decode to get the org, then validate.

      // Peek at RelayState to find the org
      const relayKey = `dat:saml:relay:${RelayState || ''}`;
      const relayRaw = await sessionRedis.get(relayKey);
      if (!relayRaw) {
        return res.redirect(`${BASE_URL}/pages/login.html?sso_error=${encodeURIComponent('Invalid or expired SSO session. Please try again.')}`);
      }

      const relayData = JSON.parse(relayRaw);
      const config = await prisma.samlConfig.findUnique({
        where: { organizationId: relayData.organizationId },
        include: { organization: true },
      });

      if (!config || !config.enabled) {
        return res.redirect(`${BASE_URL}/pages/login.html?sso_error=${encodeURIComponent('SSO is not configured or disabled for this organization')}`);
      }

      // Validate the SAML assertion (this also consumes the RelayState)
      const result = await validateAssertion(
        { SAMLResponse, RelayState },
        config as any,
      );

      // JIT provision or find existing user
      const user = await jitProvisionUser(config as any, result.profile);

      if (!user.organization) {
        return res.redirect(`${BASE_URL}/pages/login.html?sso_error=${encodeURIComponent('User organization not found')}`);
      }

      // ================================================================
      // Create session — reuse same pattern as auth.ts login route
      // ================================================================

      const sessionToken = crypto.randomBytes(32).toString('hex');
      setSecureSessionCookie(res, 'dat_session', sessionToken);

      const sessionId = crypto.randomBytes(32).toString('hex');
      setSecureSessionCookie(res, 'sessionId', sessionId);

      const sessionApiKey = generateAPIKey();
      const sessionApiKeyHash = hashAPIKey(sessionApiKey);

      await setSessionKey(sessionApiKeyHash, {
        organizationDid: user.organization.did,
        userId: user.id,
        expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
        role: user.role,
        approvalRoles: (user as any).approvalRoles || [],
      });

      await setUserSession(user.id, sessionApiKeyHash);

      setSecureSessionCookie(res, 'dat_api_key', sessionApiKey, {
        path: '/api',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });

      res.cookie('dat_logged_in', '1', {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        sameSite: (process.env.NODE_ENV === 'production' ? 'strict' : 'lax') as 'strict' | 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
        path: '/',
      });

      // Log successful SSO login
      securityEventService.logEvent({
        userId: user.id,
        email: user.email,
        eventType: 'login_success',
        severity: 'info',
        ipAddress: getClientIP(req),
        userAgent: req.get('user-agent'),
        details: { method: 'saml', idpType: config.idpType },
      }).catch(() => {});

      // ================================================================
      // Redirect to sso-callback.html with auth data
      // (Can't return JSON — this is a POST from the IdP)
      // ================================================================

      const userData = Buffer.from(JSON.stringify({
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
      })).toString('base64url');

      const orgData = Buffer.from(JSON.stringify({
        id: user.organization.id,
        did: user.organization.did,
        name: user.organization.name,
      })).toString('base64url');

      const callbackUrl = `${BASE_URL}/pages/sso-callback.html?token=${sessionToken}&apiKey=${sessionApiKey}&user=${userData}&org=${orgData}`;
      return res.redirect(callbackUrl);

    } catch (error: any) {
      logger.error('SAML ACS error:', error);
      const errorMsg = error?.message || 'SSO authentication failed';
      return res.redirect(`${BASE_URL}/pages/login.html?sso_error=${encodeURIComponent(errorMsg)}`);
    }
  }
);

// ============================================================================
// POST /check-domain — Check if email domain has SSO enabled
// ============================================================================

router.post(
  '/check-domain',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = CheckDomainSchema.parse(req.body);
      const domain = extractEmailDomain(input.email);
      if (!domain) {
        return res.json({ success: true, data: { ssoEnabled: false } });
      }

      const config = await resolveOrgBySamlDomain(domain);
      if (!config) {
        return res.json({ success: true, data: { ssoEnabled: false } });
      }

      res.json({
        success: true,
        data: {
          ssoEnabled: true,
          idpType: config.idpType,
          orgName: config.organization.name,
          enforceSSO: config.enforceSSO,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// GET /config — Admin: get org's SAML config
// ============================================================================

router.get(
  '/config',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await resolveSessionUser(req);
      requireAdmin(user);

      const config = await prisma.samlConfig.findUnique({
        where: { organizationId: user.organizationId },
      });

      if (!config) {
        return res.json({ success: true, data: null });
      }

      // Return config without sensitive fields
      res.json({
        success: true,
        data: {
          id: config.id,
          idpType: config.idpType,
          idpEntityId: config.idpEntityId,
          idpSsoUrl: config.idpSsoUrl,
          idpCertificate: config.idpCertificate,
          idpCertificateBackup: config.idpCertificateBackup,
          emailDomain: config.emailDomain,
          enabled: config.enabled,
          enforceSSO: config.enforceSSO,
          jitProvisioning: config.jitProvisioning,
          defaultRole: config.defaultRole,
          attributeMapping: config.attributeMapping,
          spEntityId: config.spEntityId,
          spMetadataUrl: `${BASE_URL}/api/v1/auth/saml/metadata/${user.organizationId}`,
          acsUrl: `${BASE_URL}/api/v1/auth/saml/acs`,
          createdAt: config.createdAt,
          updatedAt: config.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// PUT /config — Admin: create/update SAML config
// ============================================================================

router.put(
  '/config',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await resolveSessionUser(req);
      requireAdmin(user);

      const input = SaveConfigSchema.parse(req.body);

      // Validate IdP certificate format
      if (!input.idpCertificate.includes('BEGIN CERTIFICATE') &&
          !input.idpCertificate.includes('MII')) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          'IdP certificate must be in PEM format (-----BEGIN CERTIFICATE-----) or raw base64',
          400
        );
      }

      // Normalize cert — ensure PEM wrapper
      const idpCert = normalizePemCert(input.idpCertificate);
      const idpCertBackup = input.idpCertificateBackup
        ? normalizePemCert(input.idpCertificateBackup)
        : null;

      // Check if email domain is already claimed by another org
      const existingDomain = await prisma.samlConfig.findUnique({
        where: { emailDomain: input.emailDomain.toLowerCase() },
      });
      if (existingDomain && existingDomain.organizationId !== user.organizationId) {
        throw new DATError(
          ErrorCodes.VALIDATION_ERROR,
          `Email domain ${input.emailDomain} is already configured for another organization`,
          409
        );
      }

      // Check if config already exists for this org
      const existing = await prisma.samlConfig.findUnique({
        where: { organizationId: user.organizationId },
      });

      // Generate SP key pair only if creating new config
      let spCertificate: string;
      let spPrivateKeyEnc: string;
      if (existing) {
        // Reuse existing SP key pair
        spCertificate = existing.spCertificate;
        spPrivateKeyEnc = existing.spPrivateKeyEnc;
      } else {
        // Generate new SP key pair
        const keyPair = generateSpKeyPair();
        spCertificate = keyPair.certificate;
        spPrivateKeyEnc = encryptSpPrivateKey(keyPair.privateKey);
      }

      const spEntityId = `${BASE_URL}/saml/${user.organizationId}`;

      const config = await prisma.samlConfig.upsert({
        where: { organizationId: user.organizationId },
        create: {
          organizationId: user.organizationId,
          idpType: input.idpType,
          idpEntityId: input.idpEntityId,
          idpSsoUrl: input.idpSsoUrl,
          idpCertificate: idpCert,
          idpCertificateBackup: idpCertBackup,
          spEntityId,
          spCertificate,
          spPrivateKeyEnc,
          emailDomain: input.emailDomain.toLowerCase(),
          enabled: input.enabled ?? false,
          enforceSSO: input.enforceSSO ?? false,
          jitProvisioning: input.jitProvisioning ?? true,
          defaultRole: input.defaultRole ?? 'member',
          attributeMapping: input.attributeMapping ?? {},
        },
        update: {
          idpType: input.idpType,
          idpEntityId: input.idpEntityId,
          idpSsoUrl: input.idpSsoUrl,
          idpCertificate: idpCert,
          idpCertificateBackup: idpCertBackup,
          emailDomain: input.emailDomain.toLowerCase(),
          enabled: input.enabled ?? false,
          enforceSSO: input.enforceSSO ?? false,
          jitProvisioning: input.jitProvisioning ?? true,
          defaultRole: input.defaultRole ?? 'member',
          attributeMapping: input.attributeMapping ?? {},
        },
      });

      logger.info(`SAML config saved for org ${user.organizationId} (${input.idpType}, domain: ${input.emailDomain})`);

      res.json({
        success: true,
        data: {
          id: config.id,
          idpType: config.idpType,
          emailDomain: config.emailDomain,
          enabled: config.enabled,
          spEntityId: config.spEntityId,
          spMetadataUrl: `${BASE_URL}/api/v1/auth/saml/metadata/${user.organizationId}`,
          acsUrl: `${BASE_URL}/api/v1/auth/saml/acs`,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// DELETE /config — Admin: remove SAML config
// ============================================================================

router.delete(
  '/config',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await resolveSessionUser(req);
      requireAdmin(user);

      const existing = await prisma.samlConfig.findUnique({
        where: { organizationId: user.organizationId },
      });

      if (!existing) {
        throw new DATError(ErrorCodes.INVALID_REQUEST, 'No SAML configuration found', 404);
      }

      await prisma.samlConfig.delete({
        where: { organizationId: user.organizationId },
      });

      logger.info(`SAML config deleted for org ${user.organizationId}`);

      res.json({
        success: true,
        data: { message: 'SAML configuration removed' },
      });
    } catch (error) {
      next(error);
    }
  }
);

// ============================================================================
// Helpers
// ============================================================================

/**
 * Normalize a certificate to PEM format.
 * Accepts raw base64, PEM-wrapped, or single-line formats.
 */
function normalizePemCert(cert: string): string {
  // Already in PEM format
  if (cert.includes('-----BEGIN CERTIFICATE-----')) {
    return cert.trim();
  }

  // Strip whitespace and newlines from raw base64
  const raw = cert.replace(/[\s\n\r]/g, '');

  // Wrap in PEM headers
  const lines: string[] = [];
  for (let i = 0; i < raw.length; i += 64) {
    lines.push(raw.substring(i, i + 64));
  }
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`;
}

export { router as samlRoutes };
