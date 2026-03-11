// ============================================================================
// Payment Routes — Phase 3C Micropayment Settlement
// Balance queries, credit seeding, transaction history, spend stats
// ============================================================================

import { Router, Request, Response } from 'express';
import { requireAuthWithUser, requireAdmin } from '../middleware/auth';
import { logger } from '../index';
import { MicropaymentService } from '../services/micropaymentService';
import { DATFrameworkAgent } from '../services/datAgentIdentity';

const router = Router();

// Singleton — set by index.ts at startup
let micropaymentService: MicropaymentService | null = null;

export function setPaymentDeps(service: MicropaymentService): void {
  micropaymentService = service;
}

function ensureService(res: Response): boolean {
  if (!micropaymentService) {
    res.status(503).json({ success: false, error: 'Micropayment service not initialized' });
    return false;
  }
  return true;
}

// ============================================================================
// GET /balance — Own agent's balance
// ============================================================================

router.get('/balance', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!ensureService(res)) return;

    const agent = DATFrameworkAgent.getInstance();
    const agentDid = agent.getDID();

    const balance = await micropaymentService!.getBalance(agentDid);

    if (!balance) {
      res.json({
        success: true,
        data: {
          agentDid,
          available: 0,
          held: 0,
          lifetimeEarned: 0,
          lifetimeSpent: 0,
          currency: 'DAT_CREDIT',
        },
      });
      return;
    }

    res.json({ success: true, data: balance });
  } catch (err: any) {
    logger.error('GET /balance error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to fetch balance' });
  }
});

// ============================================================================
// GET /balances — All agent balances (admin only)
// ============================================================================

router.get('/balances', async (req: Request, res: Response) => {
  try {
    const isAdmin = await requireAdmin(req, res);
    if (!isAdmin) return;
    if (!ensureService(res)) return;

    const balances = await micropaymentService!.listAllBalances();

    res.json({ success: true, data: balances });
  } catch (err: any) {
    logger.error('GET /balances error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to fetch balances' });
  }
});

// ============================================================================
// GET /balance/:agentDid — Specific agent balance (admin only)
// ============================================================================

router.get('/balance/:agentDid', async (req: Request, res: Response) => {
  try {
    const isAdmin = await requireAdmin(req, res);
    if (!isAdmin) return;
    if (!ensureService(res)) return;

    const { agentDid } = req.params;

    const balance = await micropaymentService!.getBalance(agentDid);

    if (!balance) {
      res.json({
        success: true,
        data: {
          agentDid,
          available: 0,
          held: 0,
          lifetimeEarned: 0,
          lifetimeSpent: 0,
          currency: 'DAT_CREDIT',
        },
      });
      return;
    }

    res.json({ success: true, data: balance });
  } catch (err: any) {
    logger.error('GET /balance/:agentDid error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to fetch balance' });
  }
});

// ============================================================================
// POST /seed — Seed credits (admin only)
// ============================================================================

router.post('/seed', async (req: Request, res: Response) => {
  try {
    const isAdmin = await requireAdmin(req, res);
    if (!isAdmin) return;
    if (!ensureService(res)) return;

    const { agentDid, amount, organizationDid, reason } = req.body;

    if (!agentDid || typeof agentDid !== 'string') {
      res.status(400).json({ success: false, error: 'agentDid is required' });
      return;
    }

    if (!amount || typeof amount !== 'number' || amount <= 0) {
      res.status(400).json({ success: false, error: 'amount must be a positive number' });
      return;
    }

    if (amount > 1000000) {
      res.status(400).json({ success: false, error: 'amount exceeds maximum seed limit (1,000,000)' });
      return;
    }

    const orgDid = organizationDid || process.env.DAT_ORG_DID || 'unknown';

    const balance = await micropaymentService!.seedBalance(agentDid, orgDid, amount);

    logger.info('Credits seeded', { agentDid, amount, reason, by: 'admin' });

    res.json({
      success: true,
      data: balance,
      message: `Seeded ${amount} DAT_CREDIT to ${agentDid}`,
    });
  } catch (err: any) {
    logger.error('POST /seed error', { error: err.message });
    res.status(500).json({ success: false, error: err.message || 'Failed to seed credits' });
  }
});

// ============================================================================
// GET /transactions — List transactions (filterable)
// ============================================================================

router.get('/transactions', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!ensureService(res)) return;

    const agent = DATFrameworkAgent.getInstance();
    const agentDid = agent.getDID();

    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

    // Admin can filter by specific agent or see all; regular users see their own
    let filterAgentDid: string | undefined;
    if (auth.isAdmin && req.query.agentDid) {
      filterAgentDid = req.query.agentDid as string;
    } else if (auth.isAdmin) {
      filterAgentDid = undefined; // Admin sees all transactions
    } else {
      filterAgentDid = agentDid;
    }

    const transactions = await micropaymentService!.listTransactions({
      agentDid: filterAgentDid,
      status: status as any,
      limit,
      offset,
    });

    res.json({
      success: true,
      data: transactions,
      pagination: { limit, offset },
    });
  } catch (err: any) {
    logger.error('GET /transactions error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to list transactions' });
  }
});

// ============================================================================
// GET /transactions/:id — Single transaction detail
// ============================================================================

router.get('/transactions/:id', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!ensureService(res)) return;

    const { id } = req.params;

    const transaction = await micropaymentService!.getTransaction(id);

    if (!transaction) {
      res.status(404).json({ success: false, error: 'Transaction not found' });
      return;
    }

    res.json({ success: true, data: transaction });
  } catch (err: any) {
    logger.error('GET /transactions/:id error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to fetch transaction' });
  }
});

// ============================================================================
// GET /stats — Daily/monthly/lifetime spend stats
// ============================================================================

router.get('/stats', async (req: Request, res: Response) => {
  try {
    const auth = await requireAuthWithUser(req, res);
    if (!auth) return;
    if (!ensureService(res)) return;

    const agent = DATFrameworkAgent.getInstance();
    const agentDid = agent.getDID();

    const stats = await micropaymentService!.getAgentSpendStats(agentDid);

    res.json({ success: true, data: stats });
  } catch (err: any) {
    logger.error('GET /stats error', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to fetch spend stats' });
  }
});

export { router as paymentRoutes };
