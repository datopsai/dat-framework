// ============================================================================
// Redis Client Singleton — CJS shim for ioredis
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

const redisOptions = {
  maxRetriesPerRequest: null as null,
  enableOfflineQueue: true,
  retryStrategy(times: number) {
    if (times > 20) {
      console.error('[Email-MCP] Redis: giving up after 20 retries');
      return null;
    }
    const delay = Math.min(times * 200, 5000);
    console.warn(`[Email-MCP] Redis: retry attempt ${times}, next in ${delay}ms`);
    return delay;
  },
  reconnectOnError(_err: Error) {
    return true;
  },
};

const redis = new Redis(REDIS_URL, redisOptions);

redis.on('error', (err: Error) => {
  console.error('[Email-MCP] Redis connection error:', err.message);
});

redis.on('connect', () => {
  console.log('[Email-MCP] Redis connected');
});

redis.on('reconnecting', () => {
  console.warn('[Email-MCP] Redis reconnecting...');
});

export { redis };
