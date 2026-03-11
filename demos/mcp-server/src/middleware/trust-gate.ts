// ============================================================================
// Trust Gate Middleware
// Enforces per-tool trust score thresholds
// ============================================================================

import { Request, Response, NextFunction } from 'express';

/** Trust requirements per tool */
export const TOOL_TRUST_REQUIREMENTS: Record<string, { minTrust: number; riskLevel: string }> = {
  weather:    { minTrust: 0.0, riskLevel: 'low' },
  calculator: { minTrust: 0.0, riskLevel: 'low' },
  file_search: { minTrust: 0.5, riskLevel: 'medium' },
  transfer:   { minTrust: 0.9, riskLevel: 'critical' },
};

export function trustGate(toolName: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const datCtx = req.datContext;

    if (!datCtx) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'DAT context not available. Ensure datAuth middleware runs first.',
      });
      return;
    }

    const requirement = TOOL_TRUST_REQUIREMENTS[toolName];
    if (!requirement) {
      res.status(404).json({
        error: 'Not Found',
        message: `Unknown tool: ${toolName}`,
      });
      return;
    }

    if (datCtx.trustScore < requirement.minTrust) {
      res.status(403).json({
        error: 'Forbidden',
        message: `Trust score insufficient for ${toolName}`,
        details: {
          tool: toolName,
          riskLevel: requirement.riskLevel,
          requiredTrust: requirement.minTrust,
          actualTrust: datCtx.trustScore,
          agentDid: datCtx.agentDid,
        },
      });
      return;
    }

    next();
  };
}
