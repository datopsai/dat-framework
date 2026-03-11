// ============================================================================
// Risk Assessment Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import * as anomalyService from '../services/anomalyService.js';

const router = Router();

// GET /api/v1/risk/:agentDid - Get risk assessment
router.get('/:agentDid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const assessment = await anomalyService.assessRisk(req.params.agentDid);
    res.json({ success: true, data: assessment });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/risk/:agentDid/kill - Activate kill switch
router.post('/:agentDid/kill', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { reason } = req.body;
    await anomalyService.activateKillSwitch(req.params.agentDid, reason);
    res.json({ success: true, data: { killed: true } });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/risk/:agentDid/kill - Deactivate kill switch
router.delete('/:agentDid/kill', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await anomalyService.deactivateKillSwitch(req.params.agentDid);
    res.json({ success: true, data: { killed: false } });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/risk/:agentDid/kill/status - Check kill switch status
router.get('/:agentDid/kill/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const active = await anomalyService.isKillSwitchActive(req.params.agentDid);
    res.json({ success: true, data: { active } });
  } catch (error) {
    next(error);
  }
});

export { router as riskRoutes };
