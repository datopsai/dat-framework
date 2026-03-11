/**
 * DatOps Agent SDK — Core engine
 *
 * Handles agent registration, trust score management, signal reporting,
 * and heartbeat. Pure HTTP client — no Redis, no Docker.
 * Mirrors the Python SDK's core.py
 */

import * as fs from "fs";
import * as path from "path";
import { TrustCache } from "./cache.js";
import { HeartbeatWorker } from "./heartbeat.js";
import {
  AgentIdentity,
  DatOpsConfig,
  DEFAULT_CONFIG,
  getSandboxLevel,
  RegistrationError,
  SandboxLevel,
  SignalEvent,
} from "./types.js";

const TRUST_CACHE_KEY = "agent_trust_score";
const MAX_RETRIES = 5;
const BASE_RETRY_DELAY_MS = 3000;

export class DatOpsCore {
  readonly config: DatOpsConfig;
  private identity: AgentIdentity | null = null;
  private cache: TrustCache;
  private heartbeat: HeartbeatWorker | null = null;
  private initialized = false;

  constructor(config: Partial<DatOpsConfig> & { apiKey: string }) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.cache = new TrustCache(this.config.trustCacheTtl);

    if (this.config.debug) {
      console.debug("[datops] Core initialized", {
        baseUrl: this.config.baseUrl,
        network: this.config.network,
      });
    }
  }

  // ─── Properties ─────────────────────────────────────────────────────────

  get did(): string {
    return this.identity?.did ?? "";
  }

  get trustScore(): number {
    return this.identity?.trustScore ?? 0;
  }

  get sandboxLevel(): SandboxLevel {
    return this.identity?.sandboxLevel ?? SandboxLevel.STRICT;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  get agentIdentity(): AgentIdentity | null {
    return this.identity;
  }

  // ─── Initialization ────────────────────────────────────────────────────

  /**
   * Initialize the agent: register, verify, start heartbeat.
   *
   * Flow:
   *   1. Check persisted identity
   *   2. POST /api/v1/agents (register, get DID)
   *   3. POST /api/v1/reputation/{did}/initialize (init trust at 50)
   *   4. POST /api/v1/verification/agents/{did}/verify-direct (self-verify)
   *   5. POST /api/v1/reputation/{did}/update (report verification)
   *   6. GET trust score
   *   7. Start heartbeat
   */
  async initialize(): Promise<AgentIdentity> {
    if (this.initialized && this.identity) {
      return this.identity;
    }

    // Try loading persisted identity
    if (this.config.persistIdentity) {
      const loaded = this.loadIdentity(this.config.persistIdentity);
      if (loaded) {
        this.identity = loaded;

        // Refresh trust score
        try {
          const score = await this.getTrustScore(true);
          this.identity.trustScore = score;
          this.identity.sandboxLevel = getSandboxLevel(score);
        } catch {
          // Use cached score
        }

        this.startHeartbeat();
        this.initialized = true;

        if (this.config.debug) {
          console.debug("[datops] Loaded persisted identity", this.identity.did);
        }

        return this.identity;
      }
    }

    // Register new agent
    if (!this.config.autoRegister) {
      throw new RegistrationError(
        "No persisted identity and auto_register is disabled"
      );
    }

    await this.registerAgent();
    this.startHeartbeat();
    this.initialized = true;

    return this.identity!;
  }

  private async registerAgent(): Promise<void> {
    const baseUrl = this.config.baseUrl;
    const headers = this.authHeaders();

    // Step 1: Register agent
    const registerBody = {
      name: this.config.agentName,
      type: "autonomous",
      status: "active",
      network: this.config.network,
      capabilities: {
        actions: [{ name: "tool_execution", type: "execute" }],
        dataAccess: ["external_api"],
        protocols: ["datops-sdk"],
      },
    };

    if (this.config.orgDid) {
      (registerBody as any).organizationDid = this.config.orgDid;
    }

    const registerRes = await this.fetchWithRetry(
      `${baseUrl}${this.config.sdkPathPrefix}/agents`,
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(registerBody),
      }
    );

    if (!registerRes.ok) {
      const text = await registerRes.text();
      throw new RegistrationError(
        `Agent registration failed: ${registerRes.status} ${text}`
      );
    }

    const registerData = await registerRes.json() as any;
    const agentData = registerData.data || registerData;
    const agentDid = agentData.did;

    if (!agentDid) {
      throw new RegistrationError("No DID returned from registration");
    }

    // Step 2: Initialize reputation
    try {
      await this.fetchSafe(`${baseUrl}${this.config.sdkPathPrefix}/reputation/${agentDid}/initialize`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          agentDid,
          initialScore: 50,
        }),
      });
    } catch {
      // Non-fatal
    }

    // Step 3: Self-verify
    try {
      await this.fetchSafe(
        `${baseUrl}${this.config.sdkPathPrefix}/verification/agents/${agentDid}/verify-direct`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ verificationType: "self" }),
        }
      );
    } catch {
      // Non-fatal
    }

    // Step 4: Report verification signal
    try {
      await this.fetchSafe(`${baseUrl}${this.config.sdkPathPrefix}/reputation/${agentDid}/update`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          event: SignalEvent.VERIFICATION,
          action: "self_verification_complete",
          details: "SDK auto-verification",
          responseTime: 100,
        }),
      });
    } catch {
      // Non-fatal
    }

    // Step 5: Get trust score
    let trustScore = 50.0;
    try {
      const scoreRes = await this.fetchSafe(
        `${baseUrl}${this.config.sdkPathPrefix}/reputation/${agentDid}`,
        { method: "GET", headers }
      );
      if (scoreRes && scoreRes.ok) {
        const scoreData = await scoreRes.json() as any;
        const inner = scoreData.data || scoreData;
        trustScore = inner.trustScore ?? inner.trust_score ?? 50.0;
      }
    } catch {
      // Use default
    }

    this.identity = {
      did: agentDid,
      apiKey: this.config.apiKey,
      orgDid: this.config.orgDid,
      trustScore,
      sandboxLevel: getSandboxLevel(trustScore),
      registeredAt: new Date().toISOString(),
    };

    // Persist identity
    if (this.config.persistIdentity) {
      this.persistIdentity(this.config.persistIdentity);
    }

    if (this.config.debug) {
      console.debug("[datops] Agent registered", {
        did: this.identity.did,
        trust: this.identity.trustScore,
        sandbox: this.identity.sandboxLevel,
      });
    }
  }

  // ─── Trust score ───────────────────────────────────────────────────────

  /**
   * Get the agent's current trust score.
   * Uses cached value unless forceRefresh is true.
   */
  async getTrustScore(forceRefresh = false): Promise<number> {
    if (!this.identity) return 0;

    if (!forceRefresh) {
      const cached = this.cache.get<number>(TRUST_CACHE_KEY);
      if (cached !== undefined) return cached;
    }

    try {
      const res = await this.fetchSafe(
        `${this.config.baseUrl}${this.config.sdkPathPrefix}/reputation/${this.identity.did}`,
        { method: "GET", headers: this.authHeaders() }
      );

      if (res && res.ok) {
        const data = await res.json() as any;
        const inner = data.data || data;
        const score: number = inner.trustScore ?? inner.trust_score ?? this.identity.trustScore;

        this.cache.set(TRUST_CACHE_KEY, score);
        this.identity.trustScore = score;
        this.identity.sandboxLevel = getSandboxLevel(score);

        return score;
      }
    } catch {
      // Return cached value
    }

    return this.identity.trustScore;
  }

  // ─── Signal reporting ──────────────────────────────────────────────────

  /**
   * Report a trust signal (fire-and-forget).
   * Never throws — swallows all errors.
   */
  reportSignal(
    event: SignalEvent | string,
    action: string,
    responseTimeMs?: number,
    details?: string,
    metadata?: Record<string, unknown>,
  ): void {
    if (!this.identity) return;

    const body: Record<string, unknown> = {
      event,
      action,
      details: details ?? `SDK signal: ${action}`,
    };

    if (responseTimeMs !== undefined) {
      body.responseTime = Math.max(1, Math.min(60000, Math.round(responseTimeMs)));
    }

    if (metadata) {
      body.metadata = metadata;
    }

    // Fire and forget with 3s timeout
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    if (timeout.unref) timeout.unref();

    fetch(
      `${this.config.baseUrl}${this.config.sdkPathPrefix}/reputation/${this.identity.did}/update`,
      {
        method: "POST",
        headers: { ...this.authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    )
      .catch(() => {
        // Silent drop
      })
      .finally(() => {
        clearTimeout(timeout);
      });
  }

  // ─── Heartbeat ─────────────────────────────────────────────────────────

  private startHeartbeat(): void {
    if (this.heartbeat) return;

    this.heartbeat = new HeartbeatWorker(
      async () => {
        if (!this.identity) return;

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        if (timeout.unref) timeout.unref();

        try {
          await fetch(
            `${this.config.baseUrl}${this.config.sdkPathPrefix}/reputation/${this.identity.did}/heartbeat`,
            {
              method: "POST",
              headers: this.authHeaders(),
              signal: controller.signal,
            }
          );
        } finally {
          clearTimeout(timeout);
        }
      },
      this.config.heartbeatInterval,
      30,
    );

    this.heartbeat.start();
  }

  // ─── Shutdown ──────────────────────────────────────────────────────────

  /**
   * Stop the heartbeat and clean up.
   */
  shutdown(): void {
    if (this.heartbeat) {
      this.heartbeat.stop();
      this.heartbeat = null;
    }
    this.cache.clear();
  }

  // ─── Identity persistence ─────────────────────────────────────────────

  private persistIdentity(filePath: string): void {
    try {
      const resolved = path.resolve(filePath.replace(/^~/, process.env.HOME || ""));
      const dir = path.dirname(resolved);

      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }

      fs.writeFileSync(resolved, JSON.stringify(this.identity, null, 2), {
        mode: 0o600,
      });

      if (this.config.debug) {
        console.debug("[datops] Identity persisted to", resolved);
      }
    } catch (err) {
      if (this.config.debug) {
        console.warn("[datops] Failed to persist identity:", err);
      }
    }
  }

  private loadIdentity(filePath: string): AgentIdentity | null {
    try {
      const resolved = path.resolve(filePath.replace(/^~/, process.env.HOME || ""));

      if (!fs.existsSync(resolved)) return null;

      const data = fs.readFileSync(resolved, "utf-8");
      const parsed = JSON.parse(data) as AgentIdentity;

      if (!parsed.did || !parsed.apiKey) return null;

      return parsed;
    } catch {
      return null;
    }
  }

  // ─── HTTP helpers ─────────────────────────────────────────────────────

  private authHeaders(): Record<string, string> {
    return {
      "X-API-Key": this.config.apiKey,
    };
  }

  /**
   * Fetch with retry and exponential backoff.
   */
  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    retries = MAX_RETRIES,
  ): Promise<Response> {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        if (timeout.unref) timeout.unref();

        try {
          const res = await fetch(url, { ...init, signal: controller.signal });
          clearTimeout(timeout);
          return res;
        } finally {
          clearTimeout(timeout);
        }
      } catch (err) {
        if (attempt === retries) throw err;

        const delay = BASE_RETRY_DELAY_MS * attempt;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new Error("Exhausted retries");
  }

  /**
   * Fetch that never throws.
   */
  private async fetchSafe(
    url: string,
    init: RequestInit,
  ): Promise<Response | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      if (timeout.unref) timeout.unref();

      try {
        return await fetch(url, { ...init, signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      return null;
    }
  }
}
