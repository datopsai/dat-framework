// ============================================================================
// SIEM Event Forwarder — Fire-and-forget to org-webhook
// ============================================================================

import { logger } from '../index.js';

const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || 'http://org-webhook-service:3016';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

export async function forwardToSiem(
  eventType: string,
  severity: number,
  data: Record<string, any>,
): Promise<void> {
  if (!ADMIN_SECRET) return;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);

    await fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': ADMIN_SECRET,
      },
      body: JSON.stringify({
        eventCategory: 'security_event',
        eventType,
        severity,
        data: {
          ...data,
          service: 'autotune',
          timestamp: new Date().toISOString(),
        },
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);
  } catch (err: any) {
    logger.debug(`SIEM forward failed: ${err.message}`);
  }
}
