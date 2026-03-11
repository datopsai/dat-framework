// ============================================================================
// Webhook Event Emitter — thin DB-only event writer
// Writes to webhookEvent + webhookDelivery tables. No polling, no HTTP delivery.
// ============================================================================

import crypto from 'crypto';
import { WebhookEventType, DeliveryStatus } from '../types/webhooks.js';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Emit Webhook Event
// ============================================================================

export async function emitWebhookEvent(
  agentDid: string,
  eventType: WebhookEventType,
  resourceType: string,
  resourceId: string,
  data: Record<string, any>
): Promise<void> {
  try {
    // Create webhook event record
    const event = await prisma.webhookEvent.create({
      data: {
        eventType,
        sourceService: 'agent-registry',
        resourceType,
        resourceId,
        payload: {
          id: `evt_${crypto.randomBytes(16).toString('hex')}`,
          type: eventType,
          timestamp: new Date().toISOString(),
          data,
        },
      },
    });

    // Find all active webhooks for this agent that subscribe to this event
    const webhooks = await prisma.webhook.findMany({
      where: {
        agentDid,
        active: true,
        autoDisabled: false,
        events: { has: eventType },
      },
    });

    if (webhooks.length === 0) {
      logger.debug(`No webhooks subscribed to ${eventType} for agent ${agentDid}`);
      return;
    }

    // Create delivery records for each webhook
    const deliveries = await Promise.all(
      webhooks.map((webhook) =>
        prisma.webhookDelivery.create({
          data: {
            webhookId: webhook.id,
            eventType,
            eventId: event.id,
            payload: event.payload as any,
            status: DeliveryStatus.PENDING,
          },
        })
      )
    );

    // Update event with delivery count
    await prisma.webhookEvent.update({
      where: { id: event.id },
      data: { deliveryCount: deliveries.length },
    });

    logger.info(`Created ${deliveries.length} webhook deliveries for event ${eventType}`);
  } catch (error) {
    logger.error('Error emitting webhook event:', error);
  }
}
