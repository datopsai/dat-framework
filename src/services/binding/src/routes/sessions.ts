// ============================================================================
// Session Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as sessionService from '../services/sessionService.js';

const router = Router();

const CreateSessionSchema = z.object({
  bindingId: z.string().uuid(),
  ipAddress: z.string().optional(),
  userAgent: z.string().optional(),
  deviceFingerprint: z.string().optional(),
  geolocation: z.object({
    latitude: z.number(),
    longitude: z.number(),
    country: z.string().optional(),
    city: z.string().optional(),
  }).optional(),
  expiresIn: z.number().positive().optional(),
});

// POST /api/v1/sessions - Create session
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = CreateSessionSchema.parse(req.body);
    const result = await sessionService.createSession({
      bindingId: input.bindingId!,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      deviceFingerprint: input.deviceFingerprint,
      geolocation: input.geolocation as sessionService.CreateSessionInput['geolocation'],
      expiresIn: input.expiresIn,
    });
    res.status(201).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sessions/verify - Verify session token
router.post('/verify', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = req.body;
    const result = await sessionService.verifySession(token);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sessions/:sessionId - Get session
router.get('/:sessionId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await sessionService.getSession(req.params.sessionId);
    res.json({ success: true, data: session });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sessions/binding/:bindingId - List sessions for binding
router.get('/binding/:bindingId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await sessionService.listSessions(req.params.bindingId, {
      status: req.query.status as string,
      limit: parseInt(req.query.limit as string) || 50,
      offset: parseInt(req.query.offset as string) || 0,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/sessions/:sessionId - Revoke session
router.delete('/:sessionId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await sessionService.revokeSession(req.params.sessionId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/sessions/binding/:bindingId/all - Revoke all sessions
router.delete('/binding/:bindingId/all', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await sessionService.revokeAllSessions(req.params.bindingId);
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sessions/cleanup - Cleanup expired sessions
router.post('/cleanup', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await sessionService.cleanupExpiredSessions();
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

export { router as sessionRoutes };
