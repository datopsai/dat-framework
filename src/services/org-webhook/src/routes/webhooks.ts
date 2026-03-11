// ============================================================================
// DAT Org Webhook Service - Webhooks Routes
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import {
  createWebhookSchema,
  updateWebhookSchema,
  WebhookEventType,
  ALL_WEBHOOK_EVENTS,
  DeliveryStatus,
  MAX_CONSECUTIVE_FAILURES,
  WebhookResponse,
  WebhookDeliveryResponse,
} from '../types/webhooks.js';
import { authenticateAPIKey } from '../lib/auth.js';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';
import { requireScopes, SCOPES } from '@dat/identity-common';

const router = Router();

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Generate a webhook secret
 */
function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(32).toString('hex')}`;
}

/**
 * Hash a webhook secret for storage
 */
function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

/**
 * Format webhook for response
 */
function formatWebhookResponse(webhook: any, includeSecret = false): WebhookResponse {
  const response: WebhookResponse = {
    id: webhook.id,
    url: webhook.url,
    events: webhook.events,
    active: webhook.active,
    description: webhook.description,
    customHeaders: webhook.customHeaders,
    lastTriggeredAt: webhook.lastTriggeredAt?.toISOString(),
    lastSuccessAt: webhook.lastSuccessAt?.toISOString(),
    lastFailureAt: webhook.lastFailureAt?.toISOString(),
    consecutiveFailures: webhook.consecutiveFailures,
    createdAt: webhook.createdAt.toISOString(),
  };

  return response;
}

/**
 * Format delivery for response
 */
function formatDeliveryResponse(delivery: any): WebhookDeliveryResponse {
  return {
    id: delivery.id,
    eventType: delivery.eventType,
    eventId: delivery.eventId,
    status: delivery.status,
    attemptCount: delivery.attemptCount,
    responseStatus: delivery.responseStatus,
    responseTimeMs: delivery.responseTimeMs,
    error: delivery.error,
    createdAt: delivery.createdAt.toISOString(),
    attemptedAt: delivery.attemptedAt?.toISOString(),
    completedAt: delivery.completedAt?.toISOString(),
  };
}

/**
 * Validate event types
 */
function validateEventTypes(events: string[]): { valid: boolean; invalid: string[] } {
  const invalid = events.filter((e) => !ALL_WEBHOOK_EVENTS.includes(e as any));
  return { valid: invalid.length === 0, invalid };
}

// ============================================================================
// Middleware
// ============================================================================

/**
 * Validate agent DID and ensure it belongs to the authenticated organization
 */
async function validateAgentAccess(req: Request, res: Response, next: NextFunction) {
  const { agentDid } = req.params;
  const organizationDid = (req as any).organizationDid;

  if (!agentDid) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_REQUEST', message: 'Agent DID is required' },
    });
  }

  // Verify agent exists and belongs to organization
  const agent = await prisma.agent.findUnique({
    where: { did: agentDid },
  });

  if (!agent) {
    return res.status(404).json({
      success: false,
      error: { code: 'AGENT_NOT_FOUND', message: 'Agent not found' },
    });
  }

  if (agent.providerOrgDid !== organizationDid) {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Agent does not belong to your organization' },
    });
  }

  (req as any).agent = agent;
  next();
}

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/v1/webhooks/events
 * List all available webhook event types
 */
router.get('/events', (req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      events: ALL_WEBHOOK_EVENTS,
      categories: {
        agent: ALL_WEBHOOK_EVENTS.filter((e) => e.startsWith('agent.')),
        credential: ALL_WEBHOOK_EVENTS.filter((e) => e.startsWith('credential.')),
        binding: ALL_WEBHOOK_EVENTS.filter((e) => e.startsWith('binding.')),
        reputation: ALL_WEBHOOK_EVENTS.filter((e) => e.startsWith('reputation.') || e.startsWith('badge.')),
        security: ALL_WEBHOOK_EVENTS.filter((e) => e.startsWith('security.')),
      },
    },
  });
});

/**
 * POST /api/v1/agents/:agentDid/webhooks
 * Register a new webhook
 */
router.post(
  '/:agentDid/webhooks',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const organizationDid = (req as any).organizationDid;

      // Validate request body
      const validation = createWebhookSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: (validation as any).error?.errors,
          },
        });
      }

      const input = validation.data;

      // Validate event types
      const eventValidation = validateEventTypes(input.events);
      if (!eventValidation.valid) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_EVENT_TYPES',
            message: 'Invalid event types',
            details: { invalidEvents: eventValidation.invalid, validEvents: ALL_WEBHOOK_EVENTS },
          },
        });
      }

      // Check for duplicate URL
      const existing = await prisma.webhook.findFirst({
        where: { agentDid, url: input.url },
      });

      if (existing) {
        return res.status(409).json({
          success: false,
          error: { code: 'WEBHOOK_EXISTS', message: 'A webhook with this URL already exists for this agent' },
        });
      }

      // Generate webhook secret
      const secret = generateWebhookSecret();
      const secretHash = hashSecret(secret);

      // Create webhook
      const webhook = await prisma.webhook.create({
        data: {
          agentDid,
          organizationDid,
          url: input.url,
          events: input.events,
          secretHash,
          description: input.description,
          customHeaders: input.customHeaders,
          metadata: input.metadata,
          active: true,
        },
      });

      logger.info(`Webhook created: ${webhook.id} for agent ${agentDid}`);

      // Return response with secret (only shown once!)
      const response = formatWebhookResponse(webhook);
      response.secret = secret;

      res.status(201).json({
        success: true,
        data: response,
        message: 'Webhook registered successfully. Save the secret - it will not be shown again.',
      });
    } catch (error) {
      logger.error('Error creating webhook:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to create webhook' },
      });
    }
  }
);

/**
 * GET /api/v1/agents/:agentDid/webhooks
 * List all webhooks for an agent
 */
router.get(
  '/:agentDid/webhooks',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_READ),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const { page = '1', limit = '20', active } = req.query;

      const pageNum = parseInt(page as string, 10);
      const limitNum = Math.min(parseInt(limit as string, 10), 100);
      const skip = (pageNum - 1) * limitNum;

      // Build filter
      const where: any = { agentDid };
      if (active !== undefined) where.active = active === 'true';

      // Get webhooks
      const [webhooks, total] = await Promise.all([
        prisma.webhook.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limitNum,
        }),
        prisma.webhook.count({ where }),
      ]);

      res.json({
        success: true,
        data: {
          webhooks: webhooks.map((w) => formatWebhookResponse(w)),
          total,
          page: pageNum,
          limit: limitNum,
        },
      });
    } catch (error) {
      logger.error('Error listing webhooks:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to list webhooks' },
      });
    }
  }
);

/**
 * GET /api/v1/agents/:agentDid/webhooks/:webhookId
 * Get a specific webhook
 */
router.get(
  '/:agentDid/webhooks/:webhookId',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_READ),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId } = req.params;

      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, agentDid },
      });

      if (!webhook) {
        return res.status(404).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found' },
        });
      }

      res.json({
        success: true,
        data: formatWebhookResponse(webhook),
      });
    } catch (error) {
      logger.error('Error getting webhook:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get webhook' },
      });
    }
  }
);

/**
 * PUT /api/v1/agents/:agentDid/webhooks/:webhookId
 * Update a webhook
 */
router.put(
  '/:agentDid/webhooks/:webhookId',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId } = req.params;

      // Validate request body
      const validation = updateWebhookSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request body',
            details: (validation as any).error?.errors,
          },
        });
      }

      const input = validation.data;

      // Find webhook
      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, agentDid },
      });

      if (!webhook) {
        return res.status(404).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found' },
        });
      }

      // Validate event types if provided
      if (input.events) {
        const eventValidation = validateEventTypes(input.events);
        if (!eventValidation.valid) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_EVENT_TYPES',
              message: 'Invalid event types',
              details: { invalidEvents: eventValidation.invalid },
            },
          });
        }
      }

      // Update webhook
      const updated = await prisma.webhook.update({
        where: { id: webhookId },
        data: {
          url: input.url,
          events: input.events,
          description: input.description,
          customHeaders: input.customHeaders,
          active: input.active,
          metadata: input.metadata,
          // Reset failure count if re-enabling
          ...(input.active === true && webhook.autoDisabled
            ? { consecutiveFailures: 0, autoDisabled: false, disabledAt: null, disabledReason: null }
            : {}),
        },
      });

      logger.info(`Webhook updated: ${webhookId}`);

      res.json({
        success: true,
        data: formatWebhookResponse(updated),
      });
    } catch (error) {
      logger.error('Error updating webhook:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to update webhook' },
      });
    }
  }
);

/**
 * DELETE /api/v1/agents/:agentDid/webhooks/:webhookId
 * Delete a webhook
 */
router.delete(
  '/:agentDid/webhooks/:webhookId',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId } = req.params;

      // Find webhook
      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, agentDid },
      });

      if (!webhook) {
        return res.status(404).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found' },
        });
      }

      // Delete webhook (cascade deletes deliveries)
      await prisma.webhook.delete({
        where: { id: webhookId },
      });

      logger.info(`Webhook deleted: ${webhookId}`);

      res.json({
        success: true,
        message: 'Webhook deleted successfully',
      });
    } catch (error) {
      logger.error('Error deleting webhook:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to delete webhook' },
      });
    }
  }
);

/**
 * POST /api/v1/agents/:agentDid/webhooks/:webhookId/rotate-secret
 * Rotate the webhook secret
 */
router.post(
  '/:agentDid/webhooks/:webhookId/rotate-secret',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_WRITE),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId } = req.params;

      // Find webhook
      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, agentDid },
      });

      if (!webhook) {
        return res.status(404).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found' },
        });
      }

      // Generate new secret
      const newSecret = generateWebhookSecret();
      const newSecretHash = hashSecret(newSecret);

      // Update webhook
      await prisma.webhook.update({
        where: { id: webhookId },
        data: { secretHash: newSecretHash },
      });

      logger.info(`Webhook secret rotated: ${webhookId}`);

      res.json({
        success: true,
        data: { secret: newSecret },
        message: 'Webhook secret rotated successfully. Save the new secret - it will not be shown again.',
      });
    } catch (error) {
      logger.error('Error rotating webhook secret:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to rotate webhook secret' },
      });
    }
  }
);

/**
 * GET /api/v1/agents/:agentDid/webhooks/:webhookId/deliveries
 * Get webhook delivery history
 */
router.get(
  '/:agentDid/webhooks/:webhookId/deliveries',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_READ),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId } = req.params;
      const { page = '1', limit = '20', status, eventType } = req.query;

      // Verify webhook belongs to agent
      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, agentDid },
      });

      if (!webhook) {
        return res.status(404).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found' },
        });
      }

      const pageNum = parseInt(page as string, 10);
      const limitNum = Math.min(parseInt(limit as string, 10), 100);
      const skip = (pageNum - 1) * limitNum;

      // Build filter
      const where: any = { webhookId };
      if (status) where.status = status;
      if (eventType) where.eventType = eventType;

      // Get deliveries
      const [deliveries, total] = await Promise.all([
        prisma.webhookDelivery.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limitNum,
        }),
        prisma.webhookDelivery.count({ where }),
      ]);

      res.json({
        success: true,
        data: {
          deliveries: deliveries.map((d) => formatDeliveryResponse(d)),
          total,
          page: pageNum,
          limit: limitNum,
        },
      });
    } catch (error) {
      logger.error('Error listing webhook deliveries:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to list webhook deliveries' },
      });
    }
  }
);

/**
 * POST /api/v1/agents/:agentDid/webhooks/:webhookId/deliveries/:deliveryId/retry
 * Retry a failed webhook delivery
 */
router.post(
  '/:agentDid/webhooks/:webhookId/deliveries/:deliveryId/retry',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_TEST),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId, deliveryId } = req.params;

      // Verify webhook and delivery
      const delivery = await prisma.webhookDelivery.findFirst({
        where: { id: deliveryId, webhookId },
        include: { webhook: true },
      });

      if (!delivery || delivery.webhook.agentDid !== agentDid) {
        return res.status(404).json({
          success: false,
          error: { code: 'DELIVERY_NOT_FOUND', message: 'Delivery not found' },
        });
      }

      if (delivery.status === DeliveryStatus.SUCCESS) {
        return res.status(400).json({
          success: false,
          error: { code: 'DELIVERY_ALREADY_SUCCEEDED', message: 'Delivery already succeeded' },
        });
      }

      // Reset delivery for retry
      await prisma.webhookDelivery.update({
        where: { id: deliveryId },
        data: {
          status: DeliveryStatus.PENDING,
          attemptCount: 0,
          error: null,
          nextRetryAt: null,
        },
      });

      logger.info(`Webhook delivery retry queued: ${deliveryId}`);

      res.json({
        success: true,
        message: 'Delivery queued for retry',
      });
    } catch (error) {
      logger.error('Error retrying webhook delivery:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to retry delivery' },
      });
    }
  }
);

/**
 * POST /api/v1/agents/:agentDid/webhooks/:webhookId/test
 * Send a test event to the webhook
 */
router.post(
  '/:agentDid/webhooks/:webhookId/test',
  authenticateAPIKey,
  requireScopes(SCOPES.WEBHOOKS_TEST),
  validateAgentAccess,
  async (req: Request, res: Response) => {
    try {
      const { agentDid, webhookId } = req.params;

      // Find webhook
      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, agentDid },
      });

      if (!webhook) {
        return res.status(404).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_FOUND', message: 'Webhook not found' },
        });
      }

      if (!webhook.active) {
        return res.status(400).json({
          success: false,
          error: { code: 'WEBHOOK_INACTIVE', message: 'Webhook is not active' },
        });
      }

      // Create test delivery
      const testPayload = {
        id: `evt_test_${Date.now()}`,
        type: WebhookEventType.TEST,
        timestamp: new Date().toISOString(),
        data: {
          message: 'This is a test webhook event',
          agentDid,
          webhookId,
        },
      };

      const delivery = await prisma.webhookDelivery.create({
        data: {
          webhookId,
          eventType: WebhookEventType.TEST,
          eventId: testPayload.id,
          payload: testPayload,
          status: DeliveryStatus.PENDING,
        },
      });

      logger.info(`Test webhook delivery created: ${delivery.id}`);

      res.json({
        success: true,
        data: {
          deliveryId: delivery.id,
          payload: testPayload,
        },
        message: 'Test event queued for delivery',
      });
    } catch (error) {
      logger.error('Error creating test webhook:', error);
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to create test event' },
      });
    }
  }
);

export { router as webhookRoutes };
