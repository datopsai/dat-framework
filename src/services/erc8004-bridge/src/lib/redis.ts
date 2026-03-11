// ============================================================================
// Redis Client Singleton — ESM shim for ioredis
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

redis.on('error', (err: Error) => {
  console.error('[Bridge] Redis connection error:', err.message);
});

redis.on('connect', () => {
  console.log('[Bridge] Redis connected');
});

export { redis };
