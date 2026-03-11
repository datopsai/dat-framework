/**
 * Tests for cache.ts — TTL cache.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TrustCache } from "../src/cache.js";

describe("TrustCache", () => {
  let cache: TrustCache;

  beforeEach(() => {
    vi.useFakeTimers();
    cache = new TrustCache(60); // 60s default TTL
  });

  afterEach(() => {
    cache.clear();
    vi.useRealTimers();
  });

  // ─── Basic operations ──────────────────────────────────────────

  it("stores and retrieves values", () => {
    cache.set("key1", 42);
    expect(cache.get<number>("key1")).toBe(42);
  });

  it("returns undefined for missing keys", () => {
    expect(cache.get("nonexistent")).toBeUndefined();
  });

  it("stores different types", () => {
    cache.set("str", "hello");
    cache.set("num", 123);
    cache.set("obj", { score: 75.5 });

    expect(cache.get<string>("str")).toBe("hello");
    expect(cache.get<number>("num")).toBe(123);
    expect(cache.get<{ score: number }>("obj")).toEqual({ score: 75.5 });
  });

  // ─── TTL expiry ────────────────────────────────────────────────

  it("expires entries after default TTL", () => {
    cache.set("key", "value");
    expect(cache.get("key")).toBe("value");

    // Advance past TTL
    vi.advanceTimersByTime(61_000);

    expect(cache.get("key")).toBeUndefined();
  });

  it("supports custom TTL per entry", () => {
    cache.set("short", "value", 5);
    cache.set("long", "value", 120);

    // After 6 seconds: short expired, long still valid
    vi.advanceTimersByTime(6_000);
    expect(cache.get("short")).toBeUndefined();
    expect(cache.get("long")).toBe("value");
  });

  it("entry is still available just before TTL", () => {
    cache.set("key", "value", 10);

    vi.advanceTimersByTime(9_900);
    expect(cache.get("key")).toBe("value");
  });

  // ─── Overwrite ─────────────────────────────────────────────────

  it("overwrites existing values", () => {
    cache.set("key", 1);
    expect(cache.get("key")).toBe(1);

    cache.set("key", 2);
    expect(cache.get("key")).toBe(2);
  });

  it("resets TTL on overwrite", () => {
    cache.set("key", "old", 10);

    vi.advanceTimersByTime(8_000);
    cache.set("key", "new", 10);

    // 8s into new TTL — should still be alive
    vi.advanceTimersByTime(8_000);
    expect(cache.get("key")).toBe("new");

    // Total: 18s, but new TTL started at 8s → 10s → expires at 18s
    vi.advanceTimersByTime(3_000);
    expect(cache.get("key")).toBeUndefined();
  });

  // ─── Delete ────────────────────────────────────────────────────

  it("deletes individual entries", () => {
    cache.set("a", 1);
    cache.set("b", 2);

    cache.delete("a");

    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
  });

  it("deleting nonexistent key is a no-op", () => {
    expect(() => cache.delete("nonexistent")).not.toThrow();
  });

  // ─── Clear ─────────────────────────────────────────────────────

  it("clears all entries", () => {
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);

    cache.clear();

    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")).toBeUndefined();
  });

  // ─── Has ───────────────────────────────────────────────────────

  it("reports whether a key exists", () => {
    cache.set("key", 42);
    expect(cache.has("key")).toBe(true);
    expect(cache.has("other")).toBe(false);
  });

  it("returns false for expired keys", () => {
    cache.set("key", 42, 5);
    vi.advanceTimersByTime(6_000);
    expect(cache.has("key")).toBe(false);
  });
});
