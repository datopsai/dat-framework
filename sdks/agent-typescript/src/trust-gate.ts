/**
 * DatOps Agent SDK — Trust Gate middleware
 *
 * Pre/post tool call enforcement.
 * Mirrors the Python SDK's trust_gate.py
 */

import { DatOpsCore } from "./core.js";
import {
  GateDecision,
  getSandboxLevel,
  parseRiskLevel,
  RiskLevel,
  SANDBOX_ALLOWED_RISKS,
  SandboxLevel,
  SignalEvent,
  ToolBlockedError,
} from "./types.js";

export class TrustGate {
  private core: DatOpsCore;

  constructor(core: DatOpsCore) {
    this.core = core;
  }

  // ─── Pre-tool call ────────────────────────────────────────────────────

  /**
   * Check if a tool call should be allowed.
   *
   * @param toolName Name of the tool being called
   * @param args Tool call arguments (for logging)
   * @param riskLevel Risk level of this tool
   * @returns GateDecision
   */
  async preToolCall(
    toolName: string,
    args: Record<string, unknown>,
    riskLevel: RiskLevel | string,
  ): Promise<GateDecision> {
    const risk = parseRiskLevel(riskLevel);

    // Fetch trust score (cached)
    const trustScore = await this.core.getTrustScore();
    const sandboxLevel = getSandboxLevel(trustScore);

    // Check minimum trust threshold
    if (trustScore < this.core.config.minTrustForTool) {
      return {
        allowed: false,
        reason: `Trust score ${trustScore.toFixed(1)} below minimum ${this.core.config.minTrustForTool}`,
        sandboxLevel,
        trustScore,
      };
    }

    // Check high-risk threshold
    if (
      risk === RiskLevel.HIGH &&
      trustScore < this.core.config.trustThresholdHighRisk
    ) {
      return {
        allowed: false,
        reason: `High-risk tool requires trust >= ${this.core.config.trustThresholdHighRisk}, current: ${trustScore.toFixed(1)}`,
        sandboxLevel,
        trustScore,
      };
    }

    // Check sandbox level allows this risk
    const allowedRisks = SANDBOX_ALLOWED_RISKS[sandboxLevel];
    if (!allowedRisks.includes(risk)) {
      return {
        allowed: false,
        reason: `${sandboxLevel} sandbox does not allow ${risk} risk tools`,
        sandboxLevel,
        trustScore,
      };
    }

    return {
      allowed: true,
      reason: "Authorized",
      sandboxLevel,
      trustScore,
    };
  }

  // ─── Post-tool call ───────────────────────────────────────────────────

  /**
   * Report the outcome of a tool call (fire-and-forget).
   */
  postToolCall(
    toolName: string,
    success: boolean,
    responseTimeMs: number,
    error?: string,
  ): void {
    const event = success
      ? SignalEvent.ACTION_SUCCESS
      : SignalEvent.ACTION_FAILURE;

    // Anti-farming: tool-specific action names
    const action = success ? `${toolName}_ok` : `${toolName}_fail`;

    this.core.reportSignal(
      event,
      action,
      responseTimeMs,
      error ? `Tool error: ${error.slice(0, 200)}` : `Tool ${toolName} completed`,
    );
  }

  // ─── Wrap tool ────────────────────────────────────────────────────────

  /**
   * Wrap a function with trust gate enforcement.
   *
   * @param fn The function to wrap
   * @param toolName Name for trust gate (defaults to fn.name)
   * @param riskLevel Risk level
   * @returns Wrapped function
   */
  wrapTool<T extends (...args: any[]) => any>(
    fn: T,
    toolName?: string,
    riskLevel: RiskLevel | string = RiskLevel.MEDIUM,
  ): (...args: Parameters<T>) => Promise<ReturnType<T>> {
    const name = toolName || fn.name || "unnamed_tool";
    const risk = parseRiskLevel(riskLevel);
    const gate = this;

    const wrapped = async function (
      this: unknown,
      ...args: Parameters<T>
    ): Promise<ReturnType<T>> {
      // Pre-check
      const decision = await gate.preToolCall(name, {}, risk);
      if (!decision.allowed) {
        throw new ToolBlockedError({
          reason: decision.reason,
          trustScore: decision.trustScore,
          sandboxLevel: decision.sandboxLevel,
        });
      }

      const start = performance.now();
      try {
        const result = await fn.apply(this, args);
        const elapsed = performance.now() - start;

        gate.postToolCall(name, true, elapsed);
        return result;
      } catch (err) {
        if (err instanceof ToolBlockedError) throw err;

        const elapsed = performance.now() - start;
        gate.postToolCall(
          name,
          false,
          elapsed,
          err instanceof Error ? err.message : String(err),
        );
        throw err;
      }
    };

    // Preserve function name
    Object.defineProperty(wrapped, "name", { value: name });

    return wrapped;
  }

  /**
   * Wrap multiple tools at once.
   */
  wrapTools(
    tools: Record<string, (...args: any[]) => any>,
    riskLevels?: Record<string, RiskLevel | string>,
    defaultRisk: RiskLevel | string = RiskLevel.MEDIUM,
  ): Record<string, (...args: any[]) => Promise<any>> {
    const levels = riskLevels ?? {};
    const wrapped: Record<string, (...args: any[]) => Promise<any>> = {};

    for (const [name, fn] of Object.entries(tools)) {
      const risk = levels[name] ?? defaultRisk;
      wrapped[name] = this.wrapTool(fn, name, risk);
    }

    return wrapped;
  }

  // ─── Sandbox info ─────────────────────────────────────────────────────

  /**
   * Get current sandbox information.
   */
  async getCurrentSandbox(): Promise<{
    trustScore: number;
    sandboxLevel: SandboxLevel;
    allowedRiskLevels: RiskLevel[];
  }> {
    const trustScore = await this.core.getTrustScore();
    const sandboxLevel = getSandboxLevel(trustScore);
    const allowedRiskLevels = SANDBOX_ALLOWED_RISKS[sandboxLevel];

    return { trustScore, sandboxLevel, allowedRiskLevels };
  }
}
