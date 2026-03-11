/**
 * DatOps Agent SDK — Heartbeat worker
 *
 * Sends periodic heartbeats to the DatOps platform.
 * Uses setInterval with unref() so it doesn't prevent process exit.
 * Mirrors the Python SDK's heartbeat.py
 */

export class HeartbeatWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly heartbeatFn: () => Promise<void>;

  /**
   * @param heartbeatFn Async function to call on each heartbeat
   * @param intervalSeconds Interval between heartbeats (default: 300s = 5 min)
   * @param initialDelaySeconds Delay before first heartbeat (default: 30s)
   */
  constructor(
    heartbeatFn: () => Promise<void>,
    intervalSeconds = 300,
    initialDelaySeconds = 30,
  ) {
    this.heartbeatFn = heartbeatFn;
    this.intervalMs = intervalSeconds * 1000;
    this.initialDelayMs = initialDelaySeconds * 1000;
  }

  /**
   * Start the heartbeat worker.
   */
  start(): void {
    if (this.running) return;
    this.running = true;

    // Initial delay before first heartbeat
    const startTimer = setTimeout(() => {
      if (!this.running) return;

      // Send first heartbeat
      this.tick();

      // Then schedule recurring
      this.timer = setInterval(() => {
        this.tick();
      }, this.intervalMs);

      if (this.timer.unref) {
        this.timer.unref();
      }
    }, this.initialDelayMs);

    if (startTimer.unref) {
      startTimer.unref();
    }
  }

  /**
   * Stop the heartbeat worker.
   */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Whether the worker is currently running.
   */
  get isRunning(): boolean {
    return this.running;
  }

  private tick(): void {
    this.heartbeatFn().catch(() => {
      // Swallow all errors — heartbeat should never crash the host
    });
  }
}
