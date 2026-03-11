// ============================================================================
// Admin Authentication Middleware
// Supports two auth methods:
//   1. X-Admin-Secret header (service-to-service, legacy)
//   2. Session cookie (dat_api_key) with admin role (dashboard users)
// ============================================================================

import { Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { redis, logger } from '../index.js';

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const SESSION_KEY_PREFIX = 'session:';

/**
 * Hash an API key the same way as @dat/crypto hashAPIKey (SHA-256 hex).
 */
function hashAPIKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

/**
 * Parse a specific cookie value from the raw Cookie header.
 */
function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const match = header.split(';').find(c => c.trim().startsWith(name + '='));
  if (!match) return undefined;
  return decodeURIComponent(match.split('=')[1].trim());
}

/**
 * Check admin auth. Returns true if authorized, false if response was sent.
 *
 * Method 1: X-Admin-Secret header matches REPUTATION_ADMIN_SECRET env var
 * Method 2: dat_api_key cookie contains a valid session with role "admin"
 */
export async function requireAdmin(req: Request, res: Response): Promise<boolean> {
  // Method 1: X-Admin-Secret header (original)
  if (ADMIN_SECRET) {
    const provided = req.headers['x-admin-secret'] as string;
    if (provided) {
      try {
        const expected = Buffer.from(ADMIN_SECRET, 'utf8');
        const actual = Buffer.from(provided, 'utf8');
        if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
          return true;
        }
      } catch {
        // Fall through to session auth
      }
    }
  }

  // Method 2: Session cookie with admin role
  const apiKey = getCookie(req, 'dat_api_key');
  if (apiKey && apiKey.startsWith('dat_')) {
    try {
      const keyHash = hashAPIKey(apiKey);
      const raw = await redis.get(`${SESSION_KEY_PREFIX}${keyHash}`);
      if (raw) {
        const session = JSON.parse(raw);
        if (session.expiresAt && new Date(session.expiresAt) > new Date()) {
          if (session.role === 'admin' || (session.permissions && session.permissions.includes('*'))) {
            return true;
          }
          logger.warn('Session-based admin auth rejected: insufficient permissions', {
            userId: session.userId,
            role: session.role,
          });
        }
      }
    } catch (err) {
      logger.error('Error checking session for admin auth', { error: (err as Error).message });
    }
  }

  // Neither method succeeded
  if (!ADMIN_SECRET) {
    res.status(503).json({
      error: 'Service Unavailable',
      message: 'Admin operations are not configured',
    });
  } else {
    res.status(403).json({
      error: 'Forbidden',
      message: 'Admin authentication required',
    });
  }
  return false;
}
