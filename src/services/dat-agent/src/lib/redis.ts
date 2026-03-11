// ============================================================================
// Redis Client Singleton — CJS shim for ioredis
// Configured with resilient reconnection to prevent process crashes
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

/**
 * Shared ioredis options for resilient connections:
 * - retryStrategy: exponential backoff up to 5s, max 20 retries
 * - maxRetriesPerRequest: null (never give up on individual commands, wait for reconnect)
 * - enableOfflineQueue: true (queue commands while disconnected)
 * - reconnectOnError: always attempt reconnection
 * - lazyConnect: false (connect immediately)
 */
const redisOptions = {
  maxRetriesPerRequest: null as null,
  enableOfflineQueue: true,
  retryStrategy(times: number) {
    if (times > 20) {
      console.error('[DAT-Agent] Redis: giving up after 20 retries');
      return null; // stop retrying
    }
    const delay = Math.min(times * 200, 5000);
    console.warn(`[DAT-Agent] Redis: retry attempt ${times}, next in ${delay}ms`);
    return delay;
  },
  reconnectOnError(err: Error) {
    // Reconnect on all errors
    return true;
  },
};

const redis = new Redis(REDIS_URL, redisOptions);

// Separate subscriber connection for Pub/Sub (Fix 1: trust score cache invalidation)
const redisSub = new Redis(REDIS_URL, redisOptions);

redis.on('error', (err: Error) => {
  console.error('[DAT-Agent] Redis connection error:', err.message);
});

redis.on('connect', () => {
  console.log('[DAT-Agent] Redis connected');
});

redis.on('reconnecting', (delay: number) => {
  console.warn('[DAT-Agent] Redis reconnecting...');
});

redisSub.on('error', (err: Error) => {
  console.error('[DAT-Agent] Redis subscriber error:', err.message);
});

redisSub.on('reconnecting', () => {
  console.warn('[DAT-Agent] Redis subscriber reconnecting...');
});

/**
 * Create a new Redis subscriber connection for SSE streams.
 * Each SSE client needs its own subscriber (ioredis Pub/Sub limitation:
 * a connection in subscribe mode cannot issue other commands).
 */
function createSubscriber() {
  const sub = new Redis(REDIS_URL, redisOptions);
  sub.on('error', (err: Error) => {
    console.error('[DAT-Agent] SSE subscriber error:', err.message);
  });
  return sub;
}

export { redis, redisSub, createSubscriber };
