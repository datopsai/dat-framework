/**
 * DatOps Agent SDK — Vercel AI SDK adapter
 *
 * Wraps Vercel AI SDK tool() definitions with trust-gated execution.
 *
 * Usage:
 *   import { DatOps } from '@datplatform/agent-sdk';
 *   const wrappedTools = DatOps.wrapTools(myTools, { apiKey: 'dat_xxx' });
 */

import { TrustGate } from "../trust-gate.js";
import { parseRiskLevel, RiskLevel, ToolBlockedError } from "../types.js";

/**
 * Wrap a single Vercel AI SDK tool with trust gate enforcement.
 *
 * Vercel AI tool objects have the shape:
 *   { description, parameters, execute(args, options) }
 *
 * We intercept the `execute` method to add pre/post trust checks.
 */
export function wrapVercelTool(
  tool: any,
  toolName: string,
  trustGate: TrustGate,
  riskLevel: RiskLevel | string = RiskLevel.MEDIUM,
): any {
  const risk = parseRiskLevel(riskLevel);

  // If the tool has no execute method, skip
  if (!tool || typeof tool.execute !== "function") {
    return tool;
  }

  const originalExecute = tool.execute;

  tool.execute = async function (args: any, options?: any) {
    // Pre-execution gate
    const decision = await trustGate.preToolCall(toolName, args ?? {}, risk);

    if (!decision.allowed) {
      throw new ToolBlockedError({
        reason: decision.reason,
        trustScore: decision.trustScore,
        sandboxLevel: decision.sandboxLevel,
      });
    }

    const start = performance.now();
    try {
      const result = await originalExecute.call(this, args, options);
      const elapsed = performance.now() - start;

      trustGate.postToolCall(toolName, true, elapsed);
      return result;
    } catch (err) {
      if (err instanceof ToolBlockedError) throw err;

      const elapsed = performance.now() - start;
      trustGate.postToolCall(
        toolName,
        false,
        elapsed,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  };

  return tool;
}

/**
 * Wrap a map of Vercel AI SDK tools with trust gate enforcement.
 *
 * @param tools Object map of tool name → tool definition
 * @param trustGate TrustGate instance
 * @param toolRiskLevels Optional per-tool risk levels
 * @param defaultRisk Default risk level for unlisted tools
 * @returns The same tools map with execute methods wrapped
 */
export function wrapVercelTools(
  tools: Record<string, any>,
  trustGate: TrustGate,
  toolRiskLevels?: Record<string, RiskLevel | string>,
  defaultRisk: RiskLevel | string = RiskLevel.MEDIUM,
): Record<string, any> {
  const levels = toolRiskLevels ?? {};

  for (const [name, tool] of Object.entries(tools)) {
    const risk = levels[name] ?? defaultRisk;
    wrapVercelTool(tool, name, trustGate, risk);
  }

  return tools;
}
