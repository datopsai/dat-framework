// ============================================================================
// Teams Authentication Middleware
// JWT+JWKS token verification + admin secret verification
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';
import { logger } from '../index';

const TEAMS_APP_ID = process.env.TEAMS_APP_ID;
const TEAMS_TENANT_ID = process.env.TEAMS_TENANT_ID;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

// ============================================================================
// JWKS Key Sources — Bot Framework (multi-tenant) + Azure AD (single-tenant)
// Single-tenant bots may receive tokens signed by either issuer depending on
// the Azure Bot Channel configuration and the calling Teams client region.
// ============================================================================

const BOT_FRAMEWORK_JWKS_URI = 'https://login.botframework.com/v1/.well-known/keys';

// Bot Framework JWKS client (always present)
const botFrameworkJwks = jwksClient({
  jwksUri: BOT_FRAMEWORK_JWKS_URI,
  cache: true,
  cacheMaxEntries: 5,
  cacheMaxAge: 600000, // 10 minutes
});

// Azure AD tenant-specific JWKS client (for single-tenant bots)
const tenantJwks = TEAMS_TENANT_ID
  ? jwksClient({
      jwksUri: `https://login.microsoftonline.com/${TEAMS_TENANT_ID}/discovery/v2.0/keys`,
      cache: true,
      cacheMaxEntries: 5,
      cacheMaxAge: 600000,
    })
  : null;

// Accepted issuers — Bot Framework (multi-tenant) + Azure AD (single-tenant)
// jsonwebtoken types require [string, ...string[]] tuple (at least one element)
const VALID_ISSUERS: string | [string, ...string[]] = TEAMS_TENANT_ID
  ? [
      'https://api.botframework.com',
      `https://login.microsoftonline.com/${TEAMS_TENANT_ID}/v2.0`,
      `https://sts.windows.net/${TEAMS_TENANT_ID}/`,
    ]
  : 'https://api.botframework.com';

/**
 * Key retrieval callback for jsonwebtoken verify.
 * Tries Bot Framework JWKS first, falls back to tenant-specific JWKS
 * (single-tenant bots may use either key source).
 */
function getSigningKey(header: jwt.JwtHeader, callback: jwt.SigningKeyCallback): void {
  if (!header.kid) {
    callback(new Error('No kid in JWT header'));
    return;
  }
  // Try Bot Framework JWKS first
  botFrameworkJwks.getSigningKey(header.kid, (err, key) => {
    if (!err && key) {
      const signingKey = key.getPublicKey();
      callback(null, signingKey);
      return;
    }
    // Fallback to tenant-specific JWKS (single-tenant bots)
    if (tenantJwks) {
      tenantJwks.getSigningKey(header.kid, (err2, key2) => {
        if (err2 || !key2) {
          callback(err2 || new Error('Key not found in any JWKS endpoint'));
          return;
        }
        const signingKey = key2.getPublicKey();
        callback(null, signingKey);
      });
      return;
    }
    callback(err);
  });
}

// ============================================================================
// Teams JWT Token Verification
// Microsoft sends: Authorization: Bearer <JWT>
// Validates: issuer, audience (app ID), algorithm (RS256), expiry
// ============================================================================

export function verifyTeamsToken(req: Request, res: Response, next: NextFunction): void {
  if (!TEAMS_APP_ID) {
    logger.warn('TEAMS_APP_ID not configured — rejecting request');
    res.status(503).json({
      success: false,
      error: { code: 'TEAMS_NOT_CONFIGURED', message: 'Teams app ID not configured' },
    });
    return;
  }

  const authHeader = req.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_TOKEN', message: 'Authorization Bearer token required' },
    });
    return;
  }

  const token = authHeader.slice(7);

  jwt.verify(token, getSigningKey, {
    issuer: VALID_ISSUERS,
    audience: TEAMS_APP_ID,
    algorithms: ['RS256'],
  }, (err, decoded) => {
    if (err) {
      logger.warn('Invalid Teams JWT token', { error: err.message });
      res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid or expired JWT token' },
      });
      return;
    }

    // Attach decoded token for downstream use
    (req as any).teamsAuth = decoded;
    next();
  });
}

// ============================================================================
// Admin Secret Verification
// Used for mapping management endpoints (identical to slackAuth.ts)
// ============================================================================

export function verifyTeamsAdmin(req: Request, res: Response, next: NextFunction): void {
  const adminSecret = req.get('X-Admin-Secret');

  if (!adminSecret) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_ADMIN_SECRET', message: 'X-Admin-Secret header required' },
    });
    return;
  }

  if (!REPUTATION_ADMIN_SECRET) {
    res.status(503).json({
      success: false,
      error: { code: 'NOT_CONFIGURED', message: 'Admin secret not configured' },
    });
    return;
  }

  try {
    const expected = Buffer.from(REPUTATION_ADMIN_SECRET, 'utf8');
    const actual = Buffer.from(adminSecret, 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      logger.warn('Invalid admin secret for Teams mapping management');
      res.status(403).json({
        success: false,
        error: { code: 'INVALID_ADMIN_SECRET', message: 'Invalid admin secret' },
      });
      return;
    }
  } catch {
    res.status(403).json({
      success: false,
      error: { code: 'INVALID_ADMIN_SECRET', message: 'Invalid admin secret' },
    });
    return;
  }

  next();
}
