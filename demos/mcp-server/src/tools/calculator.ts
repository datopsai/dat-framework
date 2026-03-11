// ============================================================================
// Calculator Tool — Low Risk (trust >= 0.0)
// Evaluates simple math expressions
// ============================================================================

import { Request, Response } from 'express';

export function calculatorTool(req: Request, res: Response): void {
  const { expression, a, b, operation } = req.body.params || req.body;

  let result: number;
  let displayExpr: string;

  if (expression) {
    // Simple safe expression evaluator (no eval!)
    displayExpr = expression;
    result = safeEvaluate(expression);
  } else if (a !== undefined && b !== undefined && operation) {
    displayExpr = `${a} ${operation} ${b}`;
    switch (operation) {
      case 'add': case '+': result = Number(a) + Number(b); break;
      case 'subtract': case '-': result = Number(a) - Number(b); break;
      case 'multiply': case '*': result = Number(a) * Number(b); break;
      case 'divide': case '/':
        if (Number(b) === 0) {
          res.status(400).json({
            jsonrpc: '2.0',
            id: req.body.id || 1,
            error: { code: -32602, message: 'Division by zero' },
          });
          return;
        }
        result = Number(a) / Number(b);
        break;
      default:
        res.status(400).json({
          jsonrpc: '2.0',
          id: req.body.id || 1,
          error: { code: -32602, message: `Unknown operation: ${operation}` },
        });
        return;
    }
  } else {
    res.status(400).json({
      jsonrpc: '2.0',
      id: req.body.id || 1,
      error: { code: -32602, message: 'Provide either {expression} or {a, b, operation}' },
    });
    return;
  }

  res.json({
    jsonrpc: '2.0',
    id: req.body.id || 1,
    result: {
      expression: displayExpr,
      value: result,
      type: typeof result,
    },
    _dat: {
      tool: 'calculator',
      riskLevel: 'low',
      agentDid: req.datContext?.agentDid,
      trustScore: req.datContext?.trustScore,
    },
  });
}

/** Safe math evaluator — only supports numbers and basic operators */
function safeEvaluate(expr: string): number {
  // Remove spaces, validate only safe characters
  const clean = expr.replace(/\s/g, '');
  if (!/^[\d.+\-*/()]+$/.test(clean)) {
    throw new Error('Invalid expression: only numbers and +, -, *, / operators allowed');
  }
  // Use Function constructor with strict validation (safe since we validated input)
  return new Function(`'use strict'; return (${clean})`)() as number;
}
