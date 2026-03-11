// ============================================================================
// DAT Org Webhook Service - Webhook Delivery Service
// ============================================================================

import crypto from 'crypto';
import {
  WebhookEventType,
  DeliveryStatus,
  RETRY_DELAYS,
  MAX_RETRY_ATTEMPTS,
  MAX_CONSECUTIVE_FAILURES,
  WebhookPayload,
} from '../types/webhooks.js';
import { logger } from '../index.js';
import { prisma } from '../lib/prisma.js';

// ============================================================================
// Types
// ============================================================================

interface EmitEventOptions {
  agentDid: string;
  eventType: WebhookEventType;
  resourceType: string;
  resourceId: string;
  data: Record<string, any>;
}

// ============================================================================
// Webhook Delivery Service
// ============================================================================

class WebhookDeliveryService {
  private isProcessing = false;
  private processInterval: NodeJS.Timeout | null = null;

  /**
   * Start the webhook delivery processor
   */
  start(intervalMs = 5000) {
    if (this.processInterval) {
      return;
    }

    logger.info('Starting webhook delivery service');
    this.processInterval = setInterval(() => this.processPendingDeliveries(), intervalMs);

    // Process immediately on start
    this.processPendingDeliveries();
  }

  /**
   * Stop the webhook delivery processor
   */
  stop() {
    if (this.processInterval) {
      clearInterval(this.processInterval);
      this.processInterval = null;
      logger.info('Stopped webhook delivery service');
    }
  }

  /**
   * Emit a webhook event
   */
  async emitEvent(options: EmitEventOptions): Promise<void> {
    const { agentDid, eventType, resourceType, resourceId, data } = options;

    try {
      // Create webhook event record
      const event = await prisma.webhookEvent.create({
        data: {
          eventType,
          sourceService: 'identity',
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

  /**
   * Process pending webhook deliveries
   */
  async processPendingDeliveries(): Promise<void> {
    if (this.isProcessing) {
      return;
    }

    this.isProcessing = true;

    try {
      // Find pending deliveries or retries due
      const deliveries = await prisma.webhookDelivery.findMany({
        where: {
          OR: [
            { status: DeliveryStatus.PENDING },
            {
              status: DeliveryStatus.RETRYING,
              nextRetryAt: { lte: new Date() },
            },
          ],
        },
        include: { webhook: true },
        take: 50, // Process in batches
        orderBy: { createdAt: 'asc' },
      });

      if (deliveries.length === 0) {
        this.isProcessing = false;
        return;
      }

      logger.debug(`Processing ${deliveries.length} pending webhook deliveries`);

      // Process deliveries in parallel (with limit)
      await Promise.all(
        deliveries.map((delivery) => this.deliverWebhook(delivery))
      );
    } catch (error) {
      logger.error('Error processing webhook deliveries:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Deliver a single webhook
   */
  private async deliverWebhook(delivery: any): Promise<void> {
    const { webhook } = delivery;

    // Skip if webhook is disabled
    if (!webhook.active || webhook.autoDisabled) {
      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: DeliveryStatus.FAILED,
          error: 'Webhook is disabled',
          completedAt: new Date(),
        },
      });
      return;
    }

    const startTime = Date.now();
    const payload = delivery.payload as WebhookPayload;

    // Generate signature
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signaturePayload = `${timestamp}.${JSON.stringify(payload)}`;
    const signature = this.generateSignature(signaturePayload, webhook.secretHash);

    // Prepare headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-DAT-Webhook-ID': webhook.id,
      'X-DAT-Webhook-Timestamp': timestamp,
      'X-DAT-Webhook-Signature': `sha256=${signature}`,
      'X-DAT-Event-Type': delivery.eventType,
      'X-DAT-Delivery-ID': delivery.id,
      ...(webhook.customHeaders || {}),
    };

    try {
      // Make HTTP request
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000); // 30 second timeout

      const response = await fetch(webhook.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      const responseTime = Date.now() - startTime;
      const responseBody = await response.text().catch(() => '');

      if (response.ok) {
        // Success
        await this.handleDeliverySuccess(delivery, webhook, response.status, responseTime, responseBody);
      } else {
        // HTTP error
        await this.handleDeliveryFailure(
          delivery,
          webhook,
          `HTTP ${response.status}: ${responseBody.slice(0, 500)}`,
          response.status,
          responseTime
        );
      }
    } catch (error: any) {
      const responseTime = Date.now() - startTime;
      const errorMessage = error.name === 'AbortError' ? 'Request timeout' : error.message;

      await this.handleDeliveryFailure(delivery, webhook, errorMessage, null, responseTime);
    }
  }

  /**
   * Handle successful delivery
   */
  private async handleDeliverySuccess(
    delivery: any,
    webhook: any,
    statusCode: number,
    responseTimeMs: number,
    responseBody: string
  ): Promise<void> {
    await prisma.$transaction([
      // Update delivery
      prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: DeliveryStatus.SUCCESS,
          attemptCount: delivery.attemptCount + 1,
          responseStatus: statusCode,
          responseBody: responseBody.slice(0, 1000),
          responseTimeMs,
          attemptedAt: new Date(),
          completedAt: new Date(),
        },
      }),
      // Update webhook health
      prisma.webhook.update({
        where: { id: webhook.id },
        data: {
          lastTriggeredAt: new Date(),
          lastSuccessAt: new Date(),
          consecutiveFailures: 0,
        },
      }),
      // Mark event as processed
      prisma.webhookEvent.update({
        where: { id: delivery.eventId },
        data: { processedAt: new Date() },
      }),
    ]);

    logger.debug(`Webhook delivery success: ${delivery.id}`);
  }

  /**
   * Handle failed delivery
   */
  private async handleDeliveryFailure(
    delivery: any,
    webhook: any,
    error: string,
    statusCode: number | null,
    responseTimeMs: number
  ): Promise<void> {
    const attemptCount = delivery.attemptCount + 1;
    const shouldRetry = attemptCount < MAX_RETRY_ATTEMPTS;
    const nextRetryDelay = RETRY_DELAYS[attemptCount] || RETRY_DELAYS[RETRY_DELAYS.length - 1];

    const newConsecutiveFailures = webhook.consecutiveFailures + 1;
    const shouldAutoDisable = newConsecutiveFailures >= MAX_CONSECUTIVE_FAILURES;

    await prisma.$transaction([
      // Update delivery
      prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: shouldRetry ? DeliveryStatus.RETRYING : DeliveryStatus.FAILED,
          attemptCount,
          responseStatus: statusCode,
          responseTimeMs,
          error: error.slice(0, 1000),
          attemptedAt: new Date(),
          nextRetryAt: shouldRetry ? new Date(Date.now() + nextRetryDelay) : null,
          completedAt: shouldRetry ? null : new Date(),
        },
      }),
      // Update webhook health
      prisma.webhook.update({
        where: { id: webhook.id },
        data: {
          lastTriggeredAt: new Date(),
          lastFailureAt: new Date(),
          consecutiveFailures: newConsecutiveFailures,
          autoDisabled: shouldAutoDisable,
          disabledAt: shouldAutoDisable ? new Date() : undefined,
          disabledReason: shouldAutoDisable ? `Auto-disabled after ${MAX_CONSECUTIVE_FAILURES} consecutive failures` : undefined,
        },
      }),
    ]);

    if (shouldAutoDisable) {
      logger.warn(`Webhook auto-disabled due to consecutive failures: ${webhook.id}`);
    }

    logger.debug(`Webhook delivery failed: ${delivery.id}, attempt ${attemptCount}, retry: ${shouldRetry}`);
  }

  /**
   * Generate HMAC signature for webhook payload
   */
  private generateSignature(payload: string, secretHash: string): string {
    // Note: We use the secretHash directly as we don't store the original secret
    // In production, you might want to store an encrypted version of the secret
    return crypto.createHmac('sha256', secretHash).update(payload).digest('hex');
  }
}

// Export singleton instance
export const webhookDeliveryService = new WebhookDeliveryService();

// Export helper function to emit events
export async function emitWebhookEvent(
  agentDid: string,
  eventType: WebhookEventType,
  resourceType: string,
  resourceId: string,
  data: Record<string, any>
): Promise<void> {
  return webhookDeliveryService.emitEvent({
    agentDid,
    eventType,
    resourceType,
    resourceId,
    data,
  });
}
