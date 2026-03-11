// ============================================================================
// Telegram Authentication Middleware
// Webhook secret verification + admin secret verification
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { logger } from '../index';

const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

// ============================================================================
// Webhook Secret Verification
// Telegram sends X-Telegram-Bot-Api-Secret-Token header on webhook calls
// ============================================================================

export function verifyTelegramWebhook(req: Request, res: Response, next: NextFunction) {
  if (!TELEGRAM_WEBHOOK_SECRET) {
    logger.warn('TELEGRAM_WEBHOOK_SECRET not configured — rejecting webhook');
    res.status(503).json({
      success: false,
      error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Telegram webhook secret not configured' },
    });
    return;
  }

  const token = req.get('X-Telegram-Bot-Api-Secret-Token');
  if (!token) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_SECRET', message: 'X-Telegram-Bot-Api-Secret-Token header required' },
    });
    return;
  }

  try {
    const expected = Buffer.from(TELEGRAM_WEBHOOK_SECRET, 'utf8');
    const actual = Buffer.from(token, 'utf8');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      logger.warn('Invalid Telegram webhook secret');
      res.status(401).json({
        success: false,
        error: { code: 'INVALID_SECRET', message: 'Invalid webhook secret' },
      });
      return;
    }
  } catch {
    logger.warn('Telegram webhook secret comparison failed');
    res.status(401).json({
      success: false,
      error: { code: 'INVALID_SECRET', message: 'Invalid webhook secret' },
    });
    return;
  }

  next();
}

// ============================================================================
// Admin Secret Verification
// Used for mapping management and webhook setup endpoints
// ============================================================================

export function verifyTelegramAdmin(req: Request, res: Response, next: NextFunction) {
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
      logger.warn('Invalid admin secret for Telegram mapping management');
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
