// ============================================================================
// Binding Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as bindingService from '../services/bindingService.js';

const router = Router();

// Validation Schemas
const CreateBindingSchema = z.object({
  humanDid: z.string().startsWith('did:dat:'),
  agentDid: z.string().startsWith('did:dat:'),
  scopes: z.array(z.string()).min(1),
  spendingLimits: z.object({
    maxAmount: z.number().positive(),
    currency: z.string().length(3),
    period: z.enum(['per_transaction', 'hourly', 'daily', 'weekly', 'monthly']),
  }).optional(),
  expiresAt: z.string().datetime(),
  verificationMethod: z.enum(['basic', 'biometric', 'device', 'biometric+device']),
  verificationLevel: z.enum(['basic', 'standard', 'enhanced', 'maximum']).optional(),
});

// POST /api/v1/bindings - Create binding
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = CreateBindingSchema.parse(req.body);
    const result = await bindingService.createBinding({
      humanDid: input.humanDid!,
      agentDid: input.agentDid!,
      scopes: input.scopes!,
      verificationMethod: input.verificationMethod!,
      verificationLevel: input.verificationLevel,
      spendingLimits: input.spendingLimits as bindingService.CreateBindingInput['spendingLimits'],
      expiresAt: new Date(input.expiresAt),
    });

    res.status(201).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/bindings/:bindingId - Get binding
router.get('/:bindingId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const binding = await bindingService.getBinding(req.params.bindingId);
    res.json({ success: true, data: binding });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/bindings/human/:humanDid - Get bindings by human
router.get('/human/:humanDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await bindingService.getBindingsByHuman(req.params.humanDid, {
      status: req.query.status as string,
      limit: parseInt(req.query.limit as string) || 50,
      offset: parseInt(req.query.offset as string) || 0,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/bindings/agent/:agentDid - Get bindings by agent
router.get('/agent/:agentDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await bindingService.getBindingsByAgent(req.params.agentDid, {
      status: req.query.status as string,
      limit: parseInt(req.query.limit as string) || 50,
      offset: parseInt(req.query.offset as string) || 0,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/bindings/:bindingId/verify - Verify binding
router.post('/:bindingId/verify', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.body;
    const result = await bindingService.verifyBinding(req.params.bindingId, agentDid);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/bindings/:bindingId - Revoke binding
router.delete('/:bindingId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { revokedBy, reason } = req.body;
    const result = await bindingService.revokeBinding(req.params.bindingId, revokedBy, reason);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/bindings/:bindingId/delegate - Delegate to sub-agent
router.post('/:bindingId/delegate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fromAgentDid, toAgentDid, scopes } = req.body;
    const result = await bindingService.delegateToSubAgent(
      req.params.bindingId,
      fromAgentDid,
      toAgentDid,
      scopes
    );
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/bindings/:bindingId/spending/check - Check spending limit
router.post('/:bindingId/spending/check', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { amount, currency } = req.body;
    const result = await bindingService.checkSpendingLimit(req.params.bindingId, amount, currency);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/bindings/:bindingId/spending/record - Record spending
router.post('/:bindingId/spending/record', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid, humanDid, amount, currency, action, transactionId } = req.body;
    const result = await bindingService.recordSpending(
      req.params.bindingId,
      agentDid,
      humanDid,
      amount,
      currency,
      action,
      transactionId
    );
    res.status(201).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

export { router as bindingRoutes };
