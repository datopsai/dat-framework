// ============================================================================
// Redis Client for AutoTune Service
// Used for distributed locks, override keys, and caching
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

export const redis = new Redis(
  process.env.REDIS_URL || '',
  {
    retryStrategy: (times: number) => Math.min(times * 50, 2000),
    maxRetriesPerRequest: 3,
  }
);
