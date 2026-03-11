// ============================================================================
// Slack Authentication Middleware
// HMAC-SHA256 signature verification + admin secret verification
// ============================================================================

import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../index';

const SLACK_SIGNING_SECRET = process.env.SLACK_SIGNING_SECRET;
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET;

// Maximum age of a request timestamp (5 minutes) for replay protection
const MAX_REQUEST_AGE_SECONDS = 300;

// ============================================================================
// Slack Request Signature Verification
// https://api.slack.com/authentication/verifying-requests-from-slack
// ============================================================================

export function verifySlackSignature(req: Request, res: Response, next: NextFunction) {
  if (!SLACK_SIGNING_SECRET) {
    logger.warn('SLACK_SIGNING_SECRET not configured — rejecting request');
    res.status(503).json({
      success: false,
      error: { code: 'SLACK_NOT_CONFIGURED', message: 'Slack signing secret not configured' },
    });
    return;
  }

  const timestamp = req.get('X-Slack-Request-Timestamp');
  const slackSignature = req.get('X-Slack-Signature');

  if (!timestamp || !slackSignature) {
    res.status(401).json({
      success: false,
      error: { code: 'MISSING_SIGNATURE', message: 'X-Slack-Request-Timestamp and X-Slack-Signature headers required' },
    });
    return;
  }

  // Replay protection: reject if timestamp >5 min old
  const requestAge = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (requestAge > MAX_REQUEST_AGE_SECONDS) {
    logger.warn('Slack request timestamp too old', { requestAge });
    res.status(401).json({
      success: false,
      error: { code: 'REQUEST_TOO_OLD', message: 'Request timestamp is too old' },
    });
    return;
  }

  // Compute expected signature: v0=HMAC-SHA256(v0:{timestamp}:{rawBody})
  const rawBody = (req as any).rawBody || '';
  const sigBase = `v0:${timestamp}:${rawBody}`;
  const expectedSignature = 'v0=' + crypto
    .createHmac('sha256', SLACK_SIGNING_SECRET)
    .update(sigBase)
    .digest('hex');

  // Timing-safe comparison to prevent timing attacks
  try {
    const expected = Buffer.from(expectedSignature, 'utf8');
    const actual = Buffer.from(slackSignature, 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      logger.warn('Invalid Slack request signature');
      res.status(401).json({
        success: false,
        error: { code: 'INVALID_SIGNATURE', message: 'Invalid request signature' },
      });
      return;
    }
  } catch {
    logger.warn('Slack signature verification failed (comparison error)');
    res.status(401).json({
      success: false,
      error: { code: 'INVALID_SIGNATURE', message: 'Invalid request signature' },
    });
    return;
  }

  next();
}

// ============================================================================
// Admin Secret Verification
// Used for mapping management endpoints
// ============================================================================

export function verifySlackAdmin(req: Request, res: Response, next: NextFunction) {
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
      logger.warn('Invalid admin secret for Slack mapping management');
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
