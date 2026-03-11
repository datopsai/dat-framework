// ============================================================================
// User Profile Service — Fetches user profile from identity service for
// system prompt personalization (name, timezone, preferences)
// Redis-cached (5-min TTL) per userId
// ============================================================================

import { redis } from '../lib/redis';

const CACHE_KEY_PREFIX = 'dat:agent:user-profile:';
const CACHE_TTL = 300; // 5 minutes

const IDENTITY_SERVICE_URL = process.env.IDENTITY_SERVICE_URL || 'http://identity-service:3001';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Types
// ============================================================================

export interface UserProfile {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
  timezone: string | null;
  preferences: Record<string, unknown>;
  approvalRoles: string[];
  organizationName: string | null;
  organizationDid: string | null;
}

// ============================================================================
// Profile Resolution
// ============================================================================

/**
 * Resolve user profile for personalization.
 * Redis cache → identity service HTTP → null fallback.
 * Graceful: returns null if fetch fails (agent works without personalization).
 */
export async function resolveUserProfile(userId: string | undefined): Promise<UserProfile | null> {
  if (!userId || userId === '__admin__' || userId === '__telegram__' || userId === '__slack__' || userId === '__teams__' || userId === '__whatsapp__') {
    return null; // Service-to-service callers have no user profile
  }

  // 1. Check Redis cache
  try {
    const cacheKey = `${CACHE_KEY_PREFIX}${userId}`;
    const cached = await redis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as UserProfile;
    }
  } catch (err) {
    // Redis failure → fall through to HTTP
  }

  // 2. Fetch from identity service
  if (!ADMIN_SECRET) {
    return null;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    const response = await fetch(`${IDENTITY_SERVICE_URL}/api/v1/auth/internal/profile/${userId}`, {
      headers: {
        'X-Admin-Secret': ADMIN_SECRET,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      return null;
    }

    const body = await response.json() as { success: boolean; data: UserProfile };
    if (!body.success || !body.data) {
      return null;
    }

    const profile = body.data;

    // 3. Cache in Redis
    try {
      const cacheKey = `${CACHE_KEY_PREFIX}${userId}`;
      await redis.set(cacheKey, JSON.stringify(profile), 'EX', CACHE_TTL);
    } catch (err) {
      // Cache failure is non-fatal
    }

    return profile;
  } catch (err) {
    // HTTP failure → return null (agent works without personalization)
    return null;
  }
}
