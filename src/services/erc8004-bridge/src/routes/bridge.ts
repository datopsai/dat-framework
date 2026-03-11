// ============================================================================
// Bridge Routes — Status, gas estimates, manual sync triggers
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { getStatus, updateScoreOnChain, fetchTrustScore, registerOnChain } from '../services/bridgeService.js';
import { getGasEstimate, getOperationCosts } from '../services/gasEstimator.js';
import { triggerManualSync } from '../services/syncWorker.js';
import { requireAdmin } from '../middleware/admin.js';
import { prisma } from '../lib/prisma.js';

const router = Router();

// ============================================================================
// Public Routes
// ============================================================================

// GET /api/v1/bridge/status — Bridge health and sync stats
router.get('/status', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const status = await getStatus();
    res.json({ success: true, data: status });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/bridge/gas — Current gas estimates
router.get('/gas', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const estimate = await getGasEstimate();
    const costs = await getOperationCosts();

    if (!estimate) {
      res.json({
        success: true,
        data: {
          configured: false,
          message: 'Ethereum not configured. Set ETHEREUM_RPC_URL to enable gas estimates.',
        },
      });
      return;
    }

    res.json({
      success: true,
      data: {
        configured: true,
        currentGas: estimate,
        estimatedCosts: costs,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Admin Routes — Manual sync triggers
// ============================================================================

// POST /api/v1/bridge/sync/batch — Manual batch sync trigger
// IMPORTANT: Must be before /sync/:agentDid to prevent "batch" matching as agentDid
router.post('/sync/batch', requireAdmin, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // Trigger async — don't wait for completion
    triggerManualSync().catch((err) => {
      console.error('[Bridge] Manual batch sync error:', err);
    });

    res.json({
      success: true,
      data: { message: 'Batch sync triggered. Check /status for progress.' },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/bridge/sync/:agentDid — Manual sync for one agent
router.post('/sync/:agentDid', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    const mapping = await prisma.bridgeMapping.findUnique({
      where: { agentDid },
    });

    if (!mapping) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'No bridge mapping found for this agent' },
      });
      return;
    }

    // Fetch current trust score
    const score = await fetchTrustScore(agentDid);
    if (!score) {
      res.status(502).json({
        success: false,
        error: { code: 'SCORE_FETCH_FAILED', message: 'Failed to fetch trust score from reputation service' },
      });
      return;
    }

    // Sync to Ethereum
    let result;
    if (mapping.lastSyncedScore === null) {
      result = await registerOnChain(mapping.id, agentDid, score.trustScore);
    } else {
      result = await updateScoreOnChain(mapping.id, agentDid, score);
    }

    if (result.success) {
      res.json({ success: true, data: result });
    } else {
      res.status(500).json({
        success: false,
        error: { code: 'SYNC_FAILED', message: result.error },
      });
    }
  } catch (err) {
    next(err);
  }
});

export { router as bridgeRouter };
