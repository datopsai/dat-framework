// ============================================================================
// DAT Reputation Service - Trust Signals Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma, redis, logger } from '../index.js';
import { ReputationService } from '../services/reputationService.js';
import { requireAdmin } from '../middleware/admin.js';

export const signalsRouter = Router();

// Lazy initialization to ensure redis is connected
let _reputationService: ReputationService | null = null;
function getReputationService(): ReputationService {
  if (!_reputationService) {
    _reputationService = new ReputationService(prisma, redis);
  }
  return _reputationService;
}

// ============================================================================
// Validation Schemas
// ============================================================================

const AddSignalSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  type: z.enum(['positive', 'negative', 'neutral']),
  category: z.enum(['verification', 'performance', 'compliance', 'security', 'fraud', 'delegation']),
  source: z.enum(['system', 'user_report', 'third_party', 'automated']),
  signal: z.string().min(1),
  description: z.string().optional(),
  weight: z.number().min(-1).max(1),
  metadata: z.record(z.unknown()).optional(),
  evidence: z.string().url().optional(),
  expiresAt: z.string().datetime().optional(),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/signals/:agentDid
 * Get trust signals for an agent
 */
signalsRouter.get('/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const { type, category, limit } = req.query;

    const signals = await getReputationService().getTrustSignals(agentDid, {
      type: type as string | undefined,
      category: category as string | undefined,
      limit: limit ? parseInt(limit as string) : undefined,
    });

    res.json({ signals });
  } catch (error) {
    logger.error('Error getting trust signals', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get trust signals',
    });
  }
});

/**
 * POST /api/v1/signals
 * Add a new trust signal
 */
signalsRouter.post('/', async (req: Request, res: Response) => {
  try {
    // Validate request body
    const parsed = AddSignalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    await getReputationService().addTrustSignal({
      ...parsed.data,
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : undefined,
    } as any);

    // Track API usage - send to monitoring service
    try {
      const monitoringUrl = process.env.MONITORING_SERVICE_URL || 'http://monitoring-service:3005';
      fetch(`${monitoringUrl}/api/v1/usage/increment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'api_requests', count: 1 }),
      }).catch(() => {}); // Fire and forget
    } catch (e) {
      // Ignore tracking errors
    }

    res.status(201).json({
      success: true,
      message: 'Trust signal added successfully',
    });
  } catch (error) {
    logger.error('Error adding trust signal', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to add trust signal',
    });
  }
});

/**
 * DELETE /api/v1/signals/:signalId
 * Delete a trust signal (admin only)
 */
signalsRouter.delete('/:signalId', async (req: Request, res: Response) => {
  try {
    const { signalId } = req.params;

    if (!(await requireAdmin(req, res))) return;

    const signal = await prisma.trustSignal.findUnique({
      where: { id: signalId },
    });

    if (!signal) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Trust signal not found',
      });
    }

    await prisma.trustSignal.delete({
      where: { id: signalId },
    });

    // Invalidate cache
    await redis.del(`dat:reputation:${signal.agentDid}`);

    res.json({
      success: true,
      message: 'Trust signal deleted',
    });
  } catch (error) {
    logger.error('Error deleting trust signal', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to delete trust signal',
    });
  }
});

/**
 * PATCH /api/v1/signals/:signalId/neutralize
 * Neutralize a trust signal by setting its weight to 0 (admin only).
 * The signal is preserved for audit trail but no longer affects scoring.
 */
signalsRouter.patch('/:signalId/neutralize', async (req: Request, res: Response) => {
  try {
    const { signalId } = req.params;

    if (!(await requireAdmin(req, res))) return;

    const signal = await prisma.trustSignal.findUnique({
      where: { id: signalId },
    });

    if (!signal) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Trust signal not found',
      });
    }

    await prisma.trustSignal.update({
      where: { id: signalId },
      data: { weight: 0 },
    });

    // Refresh decay cache and invalidate reputation cache
    const service = getReputationService();
    await service.refreshSignalAdjustment(signal.agentDid);
    await redis.del(`dat:reputation:${signal.agentDid}`);

    res.json({
      success: true,
      message: 'Trust signal neutralized (weight set to 0)',
      signalId,
      previousWeight: Number(signal.weight),
    });
  } catch (error) {
    logger.error('Error neutralizing trust signal', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to neutralize trust signal',
    });
  }
});

/**
 * GET /api/v1/signals/types
 * Get available signal types and categories
 */
signalsRouter.get('/meta/types', async (req: Request, res: Response) => {
  res.json({
    types: ['positive', 'negative', 'neutral'],
    categories: ['verification', 'performance', 'compliance', 'security', 'fraud'],
    sources: ['system', 'user_report', 'third_party', 'automated'],
  });
});

/**
 * GET /api/v1/signals/meta/signing-key
 * Get the reputation service's Ed25519 public key for audit signature verification.
 * Public endpoint — enables external SOC2 auditors to verify signal integrity.
 */
signalsRouter.get('/meta/signing-key', async (_req: Request, res: Response) => {
  try {
    const { getAuditSignerPublicKey, getAuditSignerDid } = await import('../lib/auditSigner.js');
    const publicKeyHex = getAuditSignerPublicKey();

    if (!publicKeyHex) {
      res.status(503).json({
        success: false,
        error: 'Audit signer not initialized',
      });
      return;
    }

    res.json({
      success: true,
      data: {
        publicKeyHex,
        signerDid: getAuditSignerDid(),
        algorithm: 'Ed25519',
        usage: 'Verify TrustSignal audit signatures. Decompose signature field as "hex_sig:timestamp_ms:nonce", reconstruct SignedMessage { payload: signedPayload, signature: hex_sig, signerDid, timestamp, nonce }, verify with Ed25519.',
      },
    });
  } catch (error: any) {
    logger.error('Error getting signing key', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to get signing key' });
  }
});

/**
 * POST /api/v1/signals/meta/verify
 * Verify an audit signature from a TrustSignal record.
 * Public endpoint — enables external auditors to verify signal integrity.
 */
signalsRouter.post('/meta/verify', async (req: Request, res: Response) => {
  try {
    const { signature, signedPayload } = req.body;

    if (!signature || !signedPayload) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields: signature, signedPayload',
      });
      return;
    }

    const { verifyAuditSignature } = await import('../lib/auditSigner.js');
    const valid = await verifyAuditSignature(signature, signedPayload);

    res.json({
      success: true,
      data: { valid },
    });
  } catch (error: any) {
    logger.error('Error verifying audit signature', { error: error.message });
    res.status(500).json({ success: false, error: 'Failed to verify signature' });
  }
});
