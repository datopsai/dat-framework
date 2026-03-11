// ============================================================================
// Okta Integration Routes
// Event Hook receiver, Trust Query API, DID Mapping management
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { verifyOktaWebhook, verifyOktaApiKey, verifyAdminSecret } from '../middleware/oktaAuth';
import {
  mapOktaEvent,
  forwardToReputation,
  registerMapping,
  removeMapping,
  listMappings,
  getTrustTier,
} from '../services/oktaEventMapper';

const router = Router();

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';
const OKTA_EVENT_HOOK_ENABLED = process.env.OKTA_EVENT_HOOK_ENABLED !== 'false';

// ============================================================================
// Root — Integration Status & Discovery
// Returns available endpoints and integration health
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'okta',
    version: '1.0.0',
    status: 'active',
    eventHookEnabled: OKTA_EVENT_HOOK_ENABLED,
    endpoints: {
      eventHook: {
        verification: 'GET /gateway/okta/hooks/events',
        receiver: 'POST /gateway/okta/hooks/events',
      },
      trustQuery: {
        single: 'GET /gateway/okta/trust/:agentDid',
        batch: 'POST /gateway/okta/trust/batch',
      },
      mappings: {
        register: 'POST /gateway/okta/mappings',
        list: 'GET /gateway/okta/mappings',
        remove: 'DELETE /gateway/okta/mappings/:oktaId',
      },
    },
    documentation: 'https://www.datops.ai/docs/integrations/okta',
  });
});

// ============================================================================
// Okta Event Hook — Verification Challenge (GET)
// Okta sends a one-time GET with x-okta-verification-challenge header
// We must respond with { "verification": "<challenge_value>" }
// ============================================================================

router.get('/hooks/events', (req: Request, res: Response) => {
  const challenge = req.headers['x-okta-verification-challenge'] as string | undefined;

  if (challenge) {
    logger.info('Okta verification challenge received');
    res.json({ verification: challenge });
    return;
  }

  // No challenge header — just a health check
  res.json({ status: 'ready', eventHookEnabled: OKTA_EVENT_HOOK_ENABLED });
});

// ============================================================================
// Okta Event Hook — Event Receiver (POST)
// Receives Okta System Log events and forwards to DAT reputation service
// Must respond within 3 seconds (Okta timeout)
// ============================================================================

router.post('/hooks/events', verifyOktaWebhook, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!OKTA_EVENT_HOOK_ENABLED) {
      res.status(200).json({ success: true, message: 'Event hook disabled' });
      return;
    }

    const events = req.body?.data?.events;
    if (!Array.isArray(events) || events.length === 0) {
      res.status(200).json({ success: true, processed: 0, mapped: 0, unmapped: 0 });
      return;
    }

    let mapped = 0;
    let unmapped = 0;

    // Process all events — map and forward asynchronously
    // Respond immediately to meet Okta's 3-second timeout
    const forwardPromises: Promise<void>[] = [];

    for (const oktaEvent of events) {
      const signal = await mapOktaEvent(oktaEvent);

      if (signal) {
        mapped++;
        // Fire-and-forget — don't await, follows monitoring pattern
        forwardPromises.push(forwardToReputation(signal).catch(() => {}));
      } else {
        unmapped++;
        logger.debug('Okta event not mapped', {
          eventType: oktaEvent.eventType,
          actorId: oktaEvent.actor?.id,
        });
      }
    }

    // Fire all forwards in background
    Promise.all(forwardPromises).catch(() => {});

    logger.info('Okta events processed', {
      total: events.length,
      mapped,
      unmapped,
    });

    res.status(200).json({
      success: true,
      processed: events.length,
      mapped,
      unmapped,
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Trust Query — Single Agent (GET)
// Returns trust score + tier recommendation for Okta policy decisions
// ============================================================================

router.get('/trust/:agentDid', verifyOktaApiKey, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { agentDid } = req.params;

    // Proxy to reputation service
    const response = await fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${agentDid}`, {
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      if (response.status === 404) {
        res.status(404).json({
          success: false,
          error: { code: 'AGENT_NOT_FOUND', message: 'Agent not found in DAT reputation system' },
        });
        return;
      }
      throw new Error(`Reputation service returned ${response.status}`);
    }

    const data = await response.json() as any;
    const reputation = data.data || data;

    // Enhance with tier recommendation
    const trustScore = reputation.trustScore || 0;
    const tier = getTrustTier(trustScore);

    res.json({
      success: true,
      data: {
        agentDid,
        trustScore,
        tier,
        tierDescription: getTierDescription(tier),
        pillars: {
          reliability: reputation.reliability,
          performance: reputation.performance,
          compliance: reputation.compliance,
          security: reputation.security,
        },
        investigationState: reputation.investigationState,
        totalInteractions: reputation.totalInteractions,
        lastActivity: reputation.updatedAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Trust Query — Batch (POST)
// Query up to 100 agents at once
// ============================================================================

const BatchQuerySchema = z.object({
  agentDids: z.array(z.string()).min(1).max(100),
});

router.post('/trust/batch', verifyOktaApiKey, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = BatchQuerySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request body',
          details: (parsed as any).error?.issues,
        },
      });
      return;
    }

    const { agentDids } = parsed.data;
    const results: any[] = [];

    // Fetch each agent's reputation in parallel
    const promises = agentDids.map(async (agentDid) => {
      try {
        const response = await fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${agentDid}`, {
          signal: AbortSignal.timeout(5000),
        });

        if (!response.ok) {
          return { agentDid, error: 'not_found' };
        }

        const data = await response.json() as any;
        const reputation = data.data || data;
        const trustScore = reputation.trustScore || 0;
        const tier = getTrustTier(trustScore);

        return {
          agentDid,
          trustScore,
          tier,
          investigationState: reputation.investigationState,
        };
      } catch {
        return { agentDid, error: 'fetch_failed' };
      }
    });

    const settled = await Promise.all(promises);
    for (const result of settled) {
      results.push(result);
    }

    res.json({
      success: true,
      data: {
        results,
        total: results.length,
        queried: agentDids.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DID Mapping Management — Register (POST)
// Admin registers Okta user ID → DAT agent DID mapping
// ============================================================================

const MappingSchema = z.object({
  oktaUserId: z.string().min(1),
  agentDid: z.string().min(1).startsWith('did:dat:'),
});

router.post('/mappings', verifyAdminSecret, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = MappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request body. Required: oktaUserId (string), agentDid (did:dat:...)',
          details: (parsed as any).error?.issues,
        },
      });
      return;
    }

    const { oktaUserId, agentDid } = parsed.data;

    await registerMapping(oktaUserId, agentDid);

    logger.info('Okta DID mapping registered', { oktaUserId, agentDid });

    res.status(201).json({
      success: true,
      data: { oktaUserId, agentDid },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DID Mapping Management — List (GET)
// Admin lists all Okta → DAT DID mappings
// ============================================================================

router.get('/mappings', verifyAdminSecret, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const mappings = await listMappings();

    res.json({
      success: true,
      data: {
        mappings,
        count: mappings.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DID Mapping Management — Delete (DELETE)
// Admin removes an Okta ID → DAT DID mapping
// ============================================================================

router.delete('/mappings/:oktaId', verifyAdminSecret, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { oktaId } = req.params;
    const removed = await removeMapping(oktaId);

    if (!removed) {
      res.status(404).json({
        success: false,
        error: { code: 'MAPPING_NOT_FOUND', message: 'No mapping found for this Okta ID' },
      });
      return;
    }

    logger.info('Okta DID mapping removed', { oktaId });

    res.json({
      success: true,
      data: { oktaId, removed: true },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Helper Functions
// ============================================================================

function getTierDescription(tier: string): string {
  switch (tier) {
    case 'allow': return 'Agent is highly trusted — allow full access';
    case 'allow_with_monitoring': return 'Agent is trusted — allow with enhanced monitoring';
    case 'step_up_authentication': return 'Agent has low trust — require step-up authentication';
    case 'deny': return 'Agent is untrusted — deny access';
    default: return 'Unknown tier';
  }
}

export { router as oktaRoutes };
