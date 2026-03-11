// ============================================================================
// Admin Authentication Middleware
// Checks X-Admin-Secret header OR session cookie (via Redis lookup)
// Pattern from: src/services/reputation/src/middleware/admin.ts
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { redis } from '../lib/redis.js';
import { logger } from '../index.js';

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const SESSION_KEY_PREFIX = 'session:';

function hashAPIKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const match = header.split(';').find(c => c.trim().startsWith(name + '='));
  if (!match) return undefined;
  return decodeURIComponent(match.split('=')[1].trim());
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Method 1: X-Admin-Secret header (service-to-service)
  const headerSecret = req.headers['x-admin-secret'] as string | undefined;
  if (headerSecret && ADMIN_SECRET) {
    try {
      const expected = Buffer.from(ADMIN_SECRET, 'utf8');
      const actual = Buffer.from(headerSecret, 'utf8');
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        next();
        return;
      }
    } catch {
      // Fall through to session auth
    }
  }

  // Method 2: Session cookie with admin role (dashboard users)
  const apiKey = getCookie(req, 'dat_api_key');
  if (apiKey && apiKey.startsWith('dat_')) {
    try {
      const keyHash = hashAPIKey(apiKey);
      const raw = await redis.get(`${SESSION_KEY_PREFIX}${keyHash}`);
      if (raw) {
        const session = JSON.parse(raw);
        if (session.expiresAt && new Date(session.expiresAt) > new Date()) {
          if (session.role === 'admin') {
            next();
            return;
          }
        }
      }
    } catch (err) {
      logger.error('Error checking session for admin auth', { error: (err as Error).message });
    }
  }

  res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: 'Admin authentication required' },
  });
}
