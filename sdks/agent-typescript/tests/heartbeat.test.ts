/**
 * Tests for heartbeat.ts — background heartbeat worker.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HeartbeatWorker } from "../src/heartbeat.js";

describe("HeartbeatWorker", () => {
  let worker: HeartbeatWorker;
  let beatFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    beatFn = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (worker) worker.stop();
    vi.useRealTimers();
  });

  it("calls beat function on start after initial delay", () => {
    worker = new HeartbeatWorker(beatFn, 300, 10);
    worker.start();

    // Before initial delay
    expect(beatFn).not.toHaveBeenCalled();

    // After initial delay (10s)
    vi.advanceTimersByTime(10_000);
    expect(beatFn).toHaveBeenCalledTimes(1);
  });

  it("repeats at the configured interval", () => {
    worker = new HeartbeatWorker(beatFn, 60, 0); // 60s interval, no delay
    worker.start();

    // Initial call
    vi.advanceTimersByTime(100);
    expect(beatFn).toHaveBeenCalledTimes(1);

    // After 60s — second call
    vi.advanceTimersByTime(60_000);
    expect(beatFn).toHaveBeenCalledTimes(2);

    // After another 60s — third call
    vi.advanceTimersByTime(60_000);
    expect(beatFn).toHaveBeenCalledTimes(3);
  });

  it("stops when stop() is called", () => {
    worker = new HeartbeatWorker(beatFn, 60, 0);
    worker.start();

    vi.advanceTimersByTime(100);
    expect(beatFn).toHaveBeenCalledTimes(1);

    worker.stop();

    vi.advanceTimersByTime(120_000);
    expect(beatFn).toHaveBeenCalledTimes(1); // No more calls
  });

  it("swallows errors from beat function", () => {
    const failFn = vi.fn().mockRejectedValue(new Error("Network error"));
    worker = new HeartbeatWorker(failFn, 60, 0);
    worker.start();

    // Should not throw
    expect(() => vi.advanceTimersByTime(100)).not.toThrow();
    expect(failFn).toHaveBeenCalledTimes(1);
  });

  it("does not start twice", () => {
    worker = new HeartbeatWorker(beatFn, 60, 0);
    worker.start();
    worker.start(); // Second start should be ignored

    vi.advanceTimersByTime(100);
    expect(beatFn).toHaveBeenCalledTimes(1); // Only one initial call
  });
});
