/**
 * DatOps Agent SDK for TypeScript
 *
 * Drop-in trust enforcement for AI agent frameworks.
 *
 * Usage:
 *   import { DatOps } from '@datplatform/agent-sdk';
 *
 *   // Vercel AI SDK
 *   const tools = DatOps.wrapTools(myTools, { apiKey: 'dat_xxx' });
 *
 *   // Generic function wrapping
 *   const datops = new DatOps({ apiKey: 'dat_xxx' });
 *   const wrapped = datops.wrapTool(myFn, 'my_tool', 'medium');
 */

import { DatOpsCore } from "./core.js";
import { TrustGate } from "./trust-gate.js";
import { wrapVercelTools } from "./adapters/vercel-ai.js";
import {
  AgentIdentity,
  DatOpsConfig,
  GateDecision,
  getSandboxLevel,
  parseRiskLevel,
  RiskLevel,
  SandboxLevel,
  SignalEvent,
  ToolBlockedError,
  RegistrationError,
} from "./types.js";

// ─── Main facade ────────────────────────────────────────────────────────────

export class DatOps {
  private core: DatOpsCore;
  private gate: TrustGate;
  private initPromise: Promise<AgentIdentity> | null = null;

  constructor(config: Partial<DatOpsConfig> & { apiKey: string }) {
    this.core = new DatOpsCore(config);
    this.gate = new TrustGate(this.core);

    if (config.autoInitialize !== false) {
      this.initPromise = this.core.initialize();
    }
  }

  // ─── Properties ──────────────────────────────────────────────────────

  /** Agent DID */
  get did(): string {
    return this.core.did;
  }

  /** Current trust score */
  get trustScore(): number {
    return this.core.trustScore;
  }

  /** Current sandbox level */
  get sandboxLevel(): SandboxLevel {
    return this.core.sandboxLevel;
  }

  /** Whether the SDK is initialized */
  get isReady(): boolean {
    return this.core.isInitialized;
  }

  /** Agent identity details */
  get identity(): AgentIdentity | null {
    return this.core.agentIdentity;
  }

  // ─── Initialization ──────────────────────────────────────────────────

  /**
   * Ensure initialization is complete. Call this before using the SDK
   * if you need to guarantee the agent is registered.
   */
  async ready(): Promise<DatOps> {
    if (this.initPromise) {
      await this.initPromise;
    }
    return this;
  }

  /**
   * Manually initialize (if autoInitialize was false).
   */
  async initialize(): Promise<AgentIdentity> {
    return this.core.initialize();
  }

  // ─── Trust info ──────────────────────────────────────────────────────

  /**
   * Get the current trust score.
   */
  async getTrustScore(forceRefresh = false): Promise<number> {
    return this.core.getTrustScore(forceRefresh);
  }

  /**
   * Get current sandbox information.
   */
  async getSandboxInfo(): Promise<{
    trustScore: number;
    sandboxLevel: SandboxLevel;
    allowedRiskLevels: RiskLevel[];
  }> {
    return this.gate.getCurrentSandbox();
  }

  // ─── Signal reporting ────────────────────────────────────────────────

  /**
   * Report a trust signal (fire-and-forget).
   */
  reportSignal(
    event: SignalEvent | string,
    action: string,
    responseTimeMs?: number,
    details?: string,
  ): void {
    this.core.reportSignal(event, action, responseTimeMs, details);
  }

  // ─── Tool wrapping ───────────────────────────────────────────────────

  /**
   * Wrap a single function with trust gate enforcement.
   */
  wrapTool<T extends (...args: any[]) => any>(
    fn: T,
    toolName?: string,
    riskLevel: RiskLevel | string = RiskLevel.MEDIUM,
  ): (...args: Parameters<T>) => Promise<ReturnType<T>> {
    return this.gate.wrapTool(fn, toolName, riskLevel);
  }

  /**
   * Wrap multiple tools at once.
   */
  wrapTools(
    tools: Record<string, (...args: any[]) => any>,
    riskLevels?: Record<string, RiskLevel | string>,
    defaultRisk?: RiskLevel | string,
  ): Record<string, (...args: any[]) => Promise<any>> {
    return this.gate.wrapTools(tools, riskLevels, defaultRisk);
  }

  // ─── Static framework wrappers ───────────────────────────────────────

  /**
   * Wrap Vercel AI SDK tools with DatOps trust enforcement.
   *
   * Usage:
   *   const tools = DatOps.wrapVercelTools(myTools, {
   *     apiKey: 'dat_xxx',
   *     toolRiskLevels: { search: 'medium', email: 'high' },
   *   });
   */
  static wrapVercelTools(
    tools: Record<string, any>,
    opts: Partial<DatOpsConfig> & {
      apiKey: string;
      toolRiskLevels?: Record<string, RiskLevel | string>;
      defaultRisk?: RiskLevel | string;
    },
  ): Record<string, any> {
    const { toolRiskLevels, defaultRisk, ...config } = opts;
    const datops = new DatOps(config);
    return wrapVercelTools(
      tools,
      datops.gate,
      toolRiskLevels,
      defaultRisk,
    );
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────

  /**
   * Shut down the SDK: stop heartbeat, clear caches.
   */
  shutdown(): void {
    this.core.shutdown();
  }
}

// ─── Re-exports ─────────────────────────────────────────────────────────────

export {
  // Enums & classes
  SandboxLevel,
  RiskLevel,
  SignalEvent,
  ToolBlockedError,
  RegistrationError,
  // Helpers
  getSandboxLevel,
  parseRiskLevel,
} from "./types.js";

export type {
  GateDecision,
  AgentIdentity,
  DatOpsConfig,
} from "./types.js";

// Internal (for advanced usage)
export { TrustCache } from "./cache.js";
export { DatOpsCore } from "./core.js";
export { TrustGate } from "./trust-gate.js";
