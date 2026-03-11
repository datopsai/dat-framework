// ============================================================================
// Redis Session Storage for Agent Registry Service
// Implements SessionStorage interface from @dat/identity-common
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
import type { SessionStorage, SessionKeyData } from '@dat/identity-common';

const SESSION_KEY_PREFIX = 'session:';
const USER_SESSION_PREFIX = 'user_session:';

export const sessionRedis = new Redis(
  process.env.REDIS_URL || 'redis://localhost:6379',
  {
    retryStrategy: (times: number) => Math.min(times * 50, 2000),
    maxRetriesPerRequest: 3,
  }
);

export const sessionStorage: SessionStorage = {
  async getSessionKey(keyHash: string): Promise<SessionKeyData | null> {
    const raw = await sessionRedis.get(`${SESSION_KEY_PREFIX}${keyHash}`);
    if (!raw) return null;
    const data = JSON.parse(raw);
    return {
      organizationDid: data.organizationDid,
      userId: data.userId,
      expiresAt: new Date(data.expiresAt),
    };
  },

  async deleteSessionKey(keyHash: string): Promise<void> {
    await sessionRedis.del(`${SESSION_KEY_PREFIX}${keyHash}`);
  },

  async getUserSession(userId: string): Promise<string | null> {
    return sessionRedis.get(`${USER_SESSION_PREFIX}${userId}`);
  },
};
