// ============================================================================
// Telegram Push Notifier
// Sends proactive alerts to Telegram users by resolving chatId from Redis
// reverse mapping. Makes direct HTTP calls to Telegram Bot API (no gateway import).
// ============================================================================

import { redis } from '../lib/redis';
import { logger } from '../index';

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

// ============================================================================
// Chat ID Resolution
// ============================================================================

/**
 * Resolve a Telegram chatId from an agentDid via Redis reverse mapping.
 * Chain: dat:telegram:reverse:{agentDid} → telegramId → dat:telegram:mapping:{telegramId} → { chatId }
 */
export async function resolveChatId(agentDid: string): Promise<number | null> {
  try {
    // Step 1: Get telegramId from reverse mapping
    const telegramId = await redis.get(`dat:telegram:reverse:${agentDid}`);
    if (!telegramId) {
      logger.debug('No Telegram reverse mapping for agent', { agentDid });
      return null;
    }

    // Step 2: Get mapping with chatId
    const mappingRaw = await redis.get(`dat:telegram:mapping:${telegramId}`);
    if (!mappingRaw) {
      logger.debug('No Telegram mapping for telegramId', { telegramId });
      return null;
    }

    const mapping = JSON.parse(mappingRaw);
    return mapping.chatId || null;
  } catch (err: any) {
    logger.error('Failed to resolve Telegram chatId', { agentDid, error: err.message });
    return null;
  }
}

// ============================================================================
// Telegram Bot API — Send Message
// ============================================================================

/**
 * Send a message to a Telegram chat.
 * Retries without Markdown if Telegram rejects parse_mode.
 * Returns the message_id on success.
 */
async function sendTelegramMessage(
  chatId: number,
  text: string,
  options?: { parse_mode?: string },
): Promise<number | null> {
  if (!TELEGRAM_BOT_TOKEN) {
    logger.warn('TELEGRAM_BOT_TOKEN not configured — cannot send push alert');
    return null;
  }

  try {
    let messageText = text;
    if (messageText.length > TELEGRAM_MAX_MESSAGE_LENGTH) {
      messageText = messageText.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH - 60)
        + '\n\n_(Message truncated.)_';
    }

    const body: any = {
      chat_id: chatId,
      text: messageText,
    };
    if (options?.parse_mode) body.parse_mode = options.parse_mode;

    const response = await fetch(`${TELEGRAM_API}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });

    const result = await response.json() as { ok: boolean; result?: { message_id: number }; description?: string };

    if (result.ok && result.result?.message_id) {
      return result.result.message_id;
    }

    // If Markdown parsing failed, retry without parse_mode
    if (!result.ok && options?.parse_mode && result.description?.includes("can't parse")) {
      logger.warn('Telegram Markdown parse failed in notifier, retrying as plain text', { chatId });
      const retryResponse = await fetch(`${TELEGRAM_API}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: messageText }),
        signal: AbortSignal.timeout(5000),
      });
      const retryResult = await retryResponse.json() as { ok: boolean; result?: { message_id: number } };
      if (retryResult.ok && retryResult.result?.message_id) {
        return retryResult.result.message_id;
      }
    }

    logger.warn('Failed to send Telegram push message', { chatId, description: result.description });
    return null;
  } catch (err: any) {
    logger.error('Telegram push API error', { chatId, error: err.message });
    return null;
  }
}

// ============================================================================
// Public Push API
// ============================================================================

/**
 * Push a text alert to the Telegram user mapped to this agentDid.
 * Returns true if the message was sent successfully.
 */
export async function pushAlert(agentDid: string, text: string): Promise<boolean> {
  const chatId = await resolveChatId(agentDid);
  if (!chatId) {
    logger.debug('Cannot push alert — no Telegram chatId for agent', { agentDid });
    return false;
  }

  const messageId = await sendTelegramMessage(chatId, text);
  return messageId !== null;
}

/**
 * Store email alert context in Redis so the gateway can rewrite
 * "Read it" replies into actionable goals.
 * Key: dat:telegram:email_alert:{chatId} — expires in 30 minutes.
 */
export async function storeEmailAlertContext(
  agentDid: string,
  provider: string,
  preview: string,
): Promise<void> {
  const chatId = await resolveChatId(agentDid);
  if (!chatId) return;

  try {
    await redis.set(
      `dat:telegram:email_alert:${chatId}`,
      JSON.stringify({ provider, preview, timestamp: Date.now() }),
      'EX', 1800, // 30 minutes
    );
  } catch (err: any) {
    logger.debug('Failed to store email alert context', { chatId, error: err.message });
  }
}

/**
 * Push an alert and optionally create a full agent task for diagnosis.
 * The task is created via the local task API (same process), and results
 * are delivered via the existing Telegram Redis Pub/Sub subscriber in the gateway.
 */
export async function pushAlertWithAction(
  agentDid: string,
  alertText: string,
  taskGoal: string,
): Promise<void> {
  const chatId = await resolveChatId(agentDid);
  if (!chatId) return;

  // Send the alert
  await sendTelegramMessage(chatId, alertText);

  // Create a task for the agent to diagnose the issue
  // Uses the dat-agent's own internal API (same process, same port)
  const DAT_AGENT_URL = `http://localhost:${process.env.PORT || 3018}`;
  const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

  try {
    // Resolve organizationDid from the mapping
    const telegramId = await redis.get(`dat:telegram:reverse:${agentDid}`);
    let organizationDid = '';
    if (telegramId) {
      const mappingRaw = await redis.get(`dat:telegram:mapping:${telegramId}`);
      if (mappingRaw) {
        const mapping = JSON.parse(mappingRaw);
        organizationDid = mapping.organizationDid || '';
      }
    }

    const response = await fetch(`${DAT_AGENT_URL}/api/v1/agent/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': ADMIN_SECRET,
      },
      body: JSON.stringify({
        goal: taskGoal,
        createdBy: '__monitoring__',
        metadata: {
          source: 'monitoring',
          organizationDid,
          chatId,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (response.ok) {
      const result = await response.json() as { success: boolean; data?: { id: string } };
      if (result.success && result.data?.id) {
        logger.info('Monitoring task created for diagnosis', {
          agentDid,
          taskId: result.data.id,
          goal: taskGoal.slice(0, 100),
        });
      }
    }
  } catch (err: any) {
    logger.error('Failed to create monitoring diagnosis task', { agentDid, error: err.message });
    // Alert was already sent — task creation failure is non-critical
  }
}
