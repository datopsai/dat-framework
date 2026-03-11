// ============================================================================
// Transfer Tool — Critical Risk (trust >= 0.9)
// Simulates financial transfers. Only highly trusted agents can use this.
// ============================================================================

import { Request, Response } from 'express';

export function transferTool(req: Request, res: Response): void {
  const { amount, currency, recipient, memo } = req.body.params || req.body;

  if (!amount || !recipient) {
    res.status(400).json({
      jsonrpc: '2.0',
      id: req.body.id || 1,
      error: { code: -32602, message: 'Missing required parameters: amount, recipient' },
    });
    return;
  }

  const transferAmount = Number(amount);
  if (isNaN(transferAmount) || transferAmount <= 0) {
    res.status(400).json({
      jsonrpc: '2.0',
      id: req.body.id || 1,
      error: { code: -32602, message: 'Amount must be a positive number' },
    });
    return;
  }

  // Simulate a successful transfer
  const transferId = `txn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  res.json({
    jsonrpc: '2.0',
    id: req.body.id || 1,
    result: {
      transferId,
      status: 'completed',
      amount: transferAmount,
      currency: currency || 'USD',
      recipient,
      memo: memo || '',
      timestamp: new Date().toISOString(),
      note: 'Transfer tool requires trust >= 0.9 (critical risk). This is a simulation.',
    },
    _dat: {
      tool: 'transfer',
      riskLevel: 'critical',
      agentDid: req.datContext?.agentDid,
      trustScore: req.datContext?.trustScore,
    },
  });
}
