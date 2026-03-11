/**
 * DatOps Agent SDK — Generic adapter
 *
 * Framework-agnostic wrapper for trust-gated tool execution.
 *
 * Usage:
 *   import { DatOps } from '@datplatform/agent-sdk';
 *   const datops = new DatOps({ apiKey: 'dat_xxx' });
 *
 *   const wrappedFn = datops.wrapTool(myFunction, 'my_tool', 'medium');
 */

import { TrustGate } from "../trust-gate.js";
import { parseRiskLevel, RiskLevel, ToolBlockedError } from "../types.js";

/**
 * Wrap a single function with trust gate enforcement.
 *
 * Returns an async function that checks trust before executing.
 */
export function wrapGenericTool<T extends (...args: any[]) => any>(
  fn: T,
  toolName: string,
  trustGate: TrustGate,
  riskLevel: RiskLevel | string = RiskLevel.MEDIUM,
): (...args: Parameters<T>) => Promise<ReturnType<T>> {
  return trustGate.wrapTool(fn, toolName, riskLevel);
}

/**
 * Wrap a map of named functions with trust gate enforcement.
 */
export function wrapGenericTools(
  tools: Record<string, (...args: any[]) => any>,
  trustGate: TrustGate,
  toolRiskLevels?: Record<string, RiskLevel | string>,
  defaultRisk: RiskLevel | string = RiskLevel.MEDIUM,
): Record<string, (...args: any[]) => Promise<any>> {
  return trustGate.wrapTools(tools, toolRiskLevels, defaultRisk);
}
