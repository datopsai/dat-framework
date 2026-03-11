/**
 * DatOps Agent SDK — In-memory TTL cache
 *
 * Simple Map + setTimeout TTL. No Redis dependency.
 * Mirrors the Python SDK's cache.py
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

export class TrustCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private defaultTtl: number;

  /**
   * @param defaultTtl Default TTL in seconds (default: 60)
   */
  constructor(defaultTtl = 60) {
    this.defaultTtl = defaultTtl;
  }

  /**
   * Get a cached value. Returns undefined if missing or expired.
   */
  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.delete(key);
      return undefined;
    }

    return entry.value as T;
  }

  /**
   * Set a value with optional TTL override.
   *
   * @param key Cache key
   * @param value Value to cache
   * @param ttlSeconds TTL in seconds (defaults to constructor value)
   */
  set<T>(key: string, value: T, ttlSeconds?: number): void {
    // Clear existing entry if present
    this.delete(key);

    const ttl = ttlSeconds ?? this.defaultTtl;
    const expiresAt = Date.now() + ttl * 1000;

    const timer = setTimeout(() => {
      this.store.delete(key);
    }, ttl * 1000);

    // Don't hold the process open for cache cleanup
    if (timer.unref) {
      timer.unref();
    }

    this.store.set(key, { value, expiresAt, timer });
  }

  /**
   * Delete a cached value.
   */
  delete(key: string): boolean {
    const entry = this.store.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      this.store.delete(key);
      return true;
    }
    return false;
  }

  /**
   * Clear all cached values.
   */
  clear(): void {
    for (const entry of this.store.values()) {
      clearTimeout(entry.timer);
    }
    this.store.clear();
  }

  /**
   * Check if a key exists and is not expired.
   */
  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  /**
   * Number of entries in cache (including possibly expired).
   */
  get size(): number {
    return this.store.size;
  }
}
