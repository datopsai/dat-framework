// ============================================================================
// DAT Org Webhook Service - SIEM Routes
// ============================================================================

import { Router } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import { authenticateAPIKey, requireOrganizationAdmin, requirePermission } from '../lib/auth.js';
import { siemForwarder, encryptToken, getSiemSigningPublicKey } from '../services/siemForwarder.js';
import {
  createSiemConfigSchema,
  updateSiemConfigSchema,
  siemEventIntakeSchema,
  mapSeverity,
  SiemEventCategory,
} from '../types/siem.js';

const router = Router();

// ============================================================================
// Internal admin secret middleware (for service-to-service intake)
// ============================================================================

const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

function requireAdminSecret(req: any, res: any, next: any): void {
  const secret = req.headers['x-admin-secret'];
  if (!secret || !ADMIN_SECRET || secret !== ADMIN_SECRET) {
    res.status(403).json({ success: false, error: 'Forbidden' });
    return;
  }
  next();
}

// ============================================================================
// POST /events — Internal intake (X-Admin-Secret auth)
// Source services (reputation, identity, dat-agent) call this fire-and-forget
// ============================================================================

router.post('/events', requireAdminSecret, async (req: any, res: any) => {
  try {
    const parsed = siemEventIntakeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid event data',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { orgDid: providedOrgDid, eventCategory, eventType, agentDid, data } = parsed.data;

    // Resolve orgDid: use provided value, or look up from agentDid
    let orgDid = providedOrgDid;
    if (!orgDid && agentDid) {
      try {
        const agent = await prisma.agent.findUnique({
          where: { did: agentDid },
          select: { providerOrgDid: true },
        });
        orgDid = agent?.providerOrgDid;
      } catch (err: any) {
        logger.warn('SIEM: failed to resolve org from agentDid', { agentDid, error: err.message });
      }
    }

    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Could not resolve organization' });
      return;
    }

    // Fire-and-forget forwarding
    siemForwarder.forwardEvent(orgDid, eventCategory as SiemEventCategory, eventType, agentDid, data)
      .catch((err: any) => logger.error('SIEM intake forwarding failed', { error: err.message }));

    res.json({ success: true });
  } catch (err: any) {
    logger.error('SIEM intake error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// GET /config — Get org's SIEM config (session auth, admin only)
// ============================================================================

router.get('/config', authenticateAPIKey, requirePermission('siem:read'), async (req: any, res: any) => {
  try {
    const orgDid = req.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const config = await prisma.siemConfig.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!config) {
      res.json({ success: true, data: null });
      return;
    }

    res.json({
      success: true,
      data: {
        id: config.id,
        endpointUrl: config.endpointUrl,
        authType: config.authType,
        authHeaderName: config.authHeaderName,
        hasAuthToken: !!config.authToken,
        enabled: config.enabled,
        eventTypes: config.eventTypes,
        consecutiveFailures: config.consecutiveFailures,
        lastDeliveryAt: config.lastDeliveryAt?.toISOString() || null,
        lastDeliveryStatus: config.lastDeliveryStatus,
        createdAt: config.createdAt.toISOString(),
        updatedAt: config.updatedAt.toISOString(),
      },
    });
  } catch (err: any) {
    logger.error('SIEM get config error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// PUT /config — Upsert SIEM config (session auth, admin only)
// ============================================================================

router.put('/config', authenticateAPIKey, requirePermission('siem:write'), async (req: any, res: any) => {
  try {
    const orgDid = req.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const parsed = createSiemConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: 'Invalid configuration',
        details: (parsed as any).error?.issues,
      });
      return;
    }

    const { endpointUrl, authType, authToken, authHeaderName, eventTypes, enabled } = parsed.data;

    // Validate auth type / token combos
    if (authType === 'bearer' && !authToken) {
      res.status(400).json({ success: false, error: 'Bearer auth requires a token' });
      return;
    }
    if (authType === 'header' && (!authToken || !authHeaderName)) {
      res.status(400).json({ success: false, error: 'Header auth requires both header name and token value' });
      return;
    }

    // Encrypt auth token if provided
    let encryptedToken: string | null = null;
    if (authToken) {
      try {
        encryptedToken = encryptToken(authToken);
      } catch (err: any) {
        logger.error('SIEM token encryption failed', { error: err.message });
        res.status(500).json({ success: false, error: 'Failed to encrypt auth token. Check CREDENTIAL_ENCRYPTION_KEY.' });
        return;
      }
    }

    const config = await prisma.siemConfig.upsert({
      where: { organizationDid: orgDid },
      update: {
        endpointUrl,
        authType,
        authToken: encryptedToken,
        authHeaderName: authType === 'header' ? authHeaderName : null,
        eventTypes,
        enabled,
        consecutiveFailures: 0, // Reset on reconfigure
      },
      create: {
        organizationDid: orgDid,
        endpointUrl,
        authType,
        authToken: encryptedToken,
        authHeaderName: authType === 'header' ? authHeaderName : null,
        eventTypes,
        enabled,
      },
    });

    // Clear cache
    await siemForwarder.clearCache(orgDid);

    res.json({
      success: true,
      data: {
        id: config.id,
        endpointUrl: config.endpointUrl,
        authType: config.authType,
        authHeaderName: config.authHeaderName,
        hasAuthToken: !!config.authToken,
        enabled: config.enabled,
        eventTypes: config.eventTypes,
        consecutiveFailures: config.consecutiveFailures,
        createdAt: config.createdAt.toISOString(),
        updatedAt: config.updatedAt.toISOString(),
      },
    });
  } catch (err: any) {
    logger.error('SIEM upsert config error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// DELETE /config — Remove SIEM config (session auth, admin only)
// ============================================================================

router.delete('/config', authenticateAPIKey, requirePermission('siem:write'), async (req: any, res: any) => {
  try {
    const orgDid = req.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const existing = await prisma.siemConfig.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!existing) {
      res.status(404).json({ success: false, error: 'No SIEM configuration found' });
      return;
    }

    await prisma.siemConfig.delete({
      where: { organizationDid: orgDid },
    });

    // Clear cache
    await siemForwarder.clearCache(orgDid);

    res.json({ success: true, message: 'SIEM configuration removed' });
  } catch (err: any) {
    logger.error('SIEM delete config error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// GET /signing-key — Get the Ed25519 public key for SIEM signature verification
// Public endpoint (no auth) — SIEM consumers need this to verify envelope signatures
// ============================================================================

router.get('/signing-key', async (req: any, res: any) => {
  try {
    const publicKey = await getSiemSigningPublicKey();
    if (!publicKey) {
      res.status(503).json({
        success: false,
        error: 'Signing key not yet initialized. Send a test event first.',
      });
      return;
    }

    res.json({
      success: true,
      data: {
        algorithm: 'Ed25519',
        format: 'DER/SPKI (hex-encoded)',
        publicKey,
        verificationInstructions: [
          '1. Extract the "signature", "signedAt", and "signerPublicKey" fields from the envelope',
          '2. Remove those three fields to reconstruct the original unsigned payload',
          '3. JSON.stringify the unsigned payload (keys in original order)',
          '4. Verify the signature (hex) against the payload using Ed25519 with the public key (hex DER/SPKI)',
          '5. The X-DAT-SIEM-Signature HTTP header also contains the signature for HTTP-level checks',
        ],
      },
    });
  } catch (err: any) {
    logger.error('SIEM signing key endpoint error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================================================
// POST /test — Send test event to configured SIEM endpoint (session auth, admin only)
// ============================================================================

router.post('/test', authenticateAPIKey, requirePermission('siem:write'), async (req: any, res: any) => {
  try {
    const orgDid = req.organizationDid;
    if (!orgDid) {
      res.status(400).json({ success: false, error: 'Organization context required' });
      return;
    }

    const config = await prisma.siemConfig.findUnique({
      where: { organizationDid: orgDid },
    });

    if (!config) {
      res.status(404).json({ success: false, error: 'No SIEM configuration found. Save a configuration first.' });
      return;
    }

    // Send a test event
    await siemForwarder.forwardEvent(
      orgDid,
      'trust_signal' as SiemEventCategory,
      'test',
      undefined,
      {
        message: 'DAT Platform SIEM integration test event',
        timestamp: new Date().toISOString(),
        source: 'dashboard',
      }
    );

    // Re-read config to get updated delivery status
    const updated = await prisma.siemConfig.findUnique({
      where: { organizationDid: orgDid },
    });

    res.json({
      success: true,
      data: {
        lastDeliveryAt: updated?.lastDeliveryAt?.toISOString() || null,
        lastDeliveryStatus: updated?.lastDeliveryStatus || null,
        consecutiveFailures: updated?.consecutiveFailures || 0,
      },
    });
  } catch (err: any) {
    logger.error('SIEM test error', { error: err.message });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

export { router as siemRoutes };
