// ============================================================================
// Policy Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { logger } from '../index.js';

const router = Router();
const OPA_URL = process.env.OPA_URL || 'http://localhost:8181';

// GET /api/v1/policies - List policies
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const response = await axios.get(`${OPA_URL}/v1/policies`);
    res.json({ success: true, data: response.data.result });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/policies/:id - Get policy
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const response = await axios.get(`${OPA_URL}/v1/policies/${req.params.id}`);
    res.json({ success: true, data: response.data.result });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/policies/:id - Create/Update policy
router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { policy } = req.body;
    await axios.put(`${OPA_URL}/v1/policies/${req.params.id}`, policy, {
      headers: { 'Content-Type': 'text/plain' },
    });
    logger.info('Policy updated', { id: req.params.id });
    res.json({ success: true, data: { id: req.params.id, updated: true } });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/policies/:id - Delete policy
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await axios.delete(`${OPA_URL}/v1/policies/${req.params.id}`);
    logger.info('Policy deleted', { id: req.params.id });
    res.json({ success: true, data: { id: req.params.id, deleted: true } });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/policies/test - Test policy evaluation
router.post('/test', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { query, input } = req.body;
    const response = await axios.post(`${OPA_URL}/v1/data/${query}`, { input });
    res.json({ success: true, data: response.data });
  } catch (error) {
    next(error);
  }
});

export { router as policyRoutes };
