// ============================================================================
// Okta Authentication Middleware
// Webhook secret verification + API key verification
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { logger } from '../index';

const OKTA_WEBHOOK_SECRET = process.env.OKTA_WEBHOOK_SECRET;
const OKTA_API_KEY_SECRET = process.env.OKTA_API_KEY_SECRET;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

// ============================================================================
// Webhook Secret Verification
// Used for POST /hooks/events — Okta sends Authorization: Bearer <secret>
// ============================================================================

export function verifyOktaWebhook(req: Request, res: Response, next: NextFunction) {
  if (!OKTA_WEBHOOK_SECRET) {
    logger.warn('OKTA_WEBHOOK_SECRET not configured — rejecting webhook');
    res.status(503).json({
      success: false,
      error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Okta webhook secret not configured' },
    });
    return;
  }

  const authHeader = req.get('Authorization');
  if (!authHeader) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_AUTH', message: 'Authorization header required' },
    });
    return;
  }

  // Okta sends "Bearer <secret>" or just the secret
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;

  try {
    const expected = Buffer.from(OKTA_WEBHOOK_SECRET, 'utf8');
    const actual = Buffer.from(token, 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      logger.warn('Invalid Okta webhook secret');
      res.status(401).json({
        success: false,
        error: { code: 'INVALID_SECRET', message: 'Invalid webhook secret' },
      });
      return;
    }
  } catch {
    res.status(401).json({
      success: false,
      error: { code: 'INVALID_SECRET', message: 'Invalid webhook secret' },
    });
    return;
  }

  next();
}

// ============================================================================
// API Key Verification
// Used for trust query endpoints — external systems send X-Okta-API-Key
// ============================================================================

export function verifyOktaApiKey(req: Request, res: Response, next: NextFunction) {
  const apiKey = req.get('X-Okta-API-Key');

  if (!apiKey) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_API_KEY', message: 'X-Okta-API-Key header required' },
    });
    return;
  }

  // Check against dedicated Okta API key
  if (OKTA_API_KEY_SECRET) {
    try {
      const expected = Buffer.from(OKTA_API_KEY_SECRET, 'utf8');
      const actual = Buffer.from(apiKey, 'utf8');
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        next();
        return;
      }
    } catch {
      // Fall through to rejection
    }
  }

  // No valid key matched
  logger.warn('Invalid Okta API key');
  res.status(401).json({
    success: false,
    error: { code: 'INVALID_API_KEY', message: 'Invalid API key' },
  });
}

// ============================================================================
// Admin Secret Verification
// Used for DID mapping management endpoints
// ============================================================================

export function verifyAdminSecret(req: Request, res: Response, next: NextFunction) {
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
      logger.warn('Invalid admin secret for Okta mapping management');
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
