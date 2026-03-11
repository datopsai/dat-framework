// ============================================================================
// WhatsApp Authentication Middleware
// HMAC-SHA256 signature verification (X-Hub-Signature-256) + admin secret
// ============================================================================

import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../index';

const WHATSAPP_APP_SECRET = process.env.WHATSAPP_APP_SECRET;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

// ============================================================================
// WhatsApp Webhook Signature Verification
// https://developers.facebook.com/docs/graph-api/webhooks/getting-started#verification-requests
// ============================================================================

export function verifyWhatsappWebhook(req: Request, res: Response, next: NextFunction) {
  if (!WHATSAPP_APP_SECRET) {
    logger.warn('WHATSAPP_APP_SECRET not configured — rejecting request');
    res.status(503).json({
      success: false,
      error: { code: 'WHATSAPP_NOT_CONFIGURED', message: 'WhatsApp app secret not configured' },
    });
    return;
  }

  const signature = req.get('X-Hub-Signature-256');

  if (!signature) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_SIGNATURE', message: 'X-Hub-Signature-256 header required' },
    });
    return;
  }

  // Compute expected signature: sha256=HMAC-SHA256(app_secret, rawBody)
  const rawBody = (req as any).rawBody || '';
  const expectedSignature = 'sha256=' + crypto
    .createHmac('sha256', WHATSAPP_APP_SECRET)
    .update(rawBody)
    .digest('hex');

  // Timing-safe comparison
  try {
    const expected = Buffer.from(expectedSignature, 'utf8');
    const actual = Buffer.from(signature, 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      logger.warn('Invalid WhatsApp webhook signature');
      res.status(401).json({
        success: false,
        error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature' },
      });
      return;
    }
  } catch {
    logger.warn('WhatsApp signature verification failed (comparison error)');
    res.status(401).json({
      success: false,
      error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature' },
    });
    return;
  }

  next();
}

// ============================================================================
// Admin Secret Verification
// Used for mapping management endpoints
// ============================================================================

export function verifyWhatsappAdmin(req: Request, res: Response, next: NextFunction) {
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
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      logger.warn('Invalid admin secret for WhatsApp mapping management');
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
