// ============================================================================
// x402 Spend Alert Dispatcher
// Multi-channel alert delivery: Telegram, Slack, Teams, WhatsApp, SIEM
// ============================================================================

import { logger } from '../index';
import { sendMessage as sendTelegram } from './telegramService';
import { sendMessage as sendSlack } from './slackService';
import { sendMessage as sendTeams } from './teamsService';
import { sendMessage as sendWhatsapp } from './whatsappService';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';
const SIEM_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Alert Formatting
// ============================================================================

function formatAlertMessage(
  orgDid: string,
  agentDid: string | null,
  alertType: string,
  currentSpend: number,
  limit: number,
): string {
  const orgShort = orgDid.length > 24 ? `${orgDid.slice(0, 16)}...${orgDid.slice(-4)}` : orgDid;
  const agentShort = agentDid
    ? agentDid.length > 24
      ? `${agentDid.slice(0, 16)}...${agentDid.slice(-4)}`
      : agentDid
    : null;

  const alertLabels: Record<string, string> = {
    agent_daily: '🔴 AGENT DAILY SPEND ALERT',
    org_daily: '🟠 ORG DAILY SPEND ALERT',
    org_monthly: '🟡 ORG MONTHLY SPEND ALERT',
  };

  const periodLabels: Record<string, string> = {
    agent_daily: 'Today',
    org_daily: 'Today',
    org_monthly: 'This Month',
  };

  const lines = [
    `⚠️ ${alertLabels[alertType] || 'SPEND ALERT'}`,
    `Org: ${orgShort}`,
  ];

  if (agentShort) {
    lines.push(`Agent: ${agentShort}`);
  }

  lines.push(
    `Current: $${currentSpend.toFixed(4)} | Limit: $${limit.toFixed(4)}`,
    `Period: ${periodLabels[alertType] || alertType}`,
    `Time: ${new Date().toISOString()}`,
  );

  return lines.join('\n');
}

// ============================================================================
// Telegram Channel
// ============================================================================

async function alertViaTelegram(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid) return false;

  let redis;
  try {
    redis = new Redis(REDIS_URL);

    // Resolve chatId via reverse mapping chain:
    // dat:telegram:reverse:{agentDid} → telegramId → dat:telegram:mapping:{telegramId} → chatId
    const telegramId = await redis.get(`dat:telegram:reverse:${agentDid}`);
    if (!telegramId) {
      logger.debug('x402 alert: no Telegram mapping for agent', { agentDid });
      return false;
    }

    const mappingRaw = await redis.get(`dat:telegram:mapping:${telegramId}`);
    if (!mappingRaw) {
      logger.debug('x402 alert: Telegram mapping expired', { telegramId });
      return false;
    }

    const mapping = JSON.parse(mappingRaw);
    const chatId = mapping.chatId;
    if (!chatId) return false;

    await sendTelegram(chatId, message);
    logger.debug('x402 spend alert sent via Telegram', { agentDid, chatId });
    return true;
  } catch (err) {
    logger.debug('x402 Telegram alert failed', { error: (err as Error).message });
    return false;
  } finally {
    if (redis) {
      try { await redis.quit(); } catch (_) { /* ignore */ }
    }
  }
}

// ============================================================================
// Slack Channel
// ============================================================================

async function alertViaSlack(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid) return false;

  let redis;
  try {
    redis = new Redis(REDIS_URL);

    // Resolve channelId via reverse mapping chain:
    // dat:slack:reverse:{agentDid} → slackUserId → dat:slack:mapping:{slackUserId} → channelId
    const slackUserId = await redis.get(`dat:slack:reverse:${agentDid}`);
    if (!slackUserId) {
      logger.debug('x402 alert: no Slack mapping for agent', { agentDid });
      return false;
    }

    const mappingRaw = await redis.get(`dat:slack:mapping:${slackUserId}`);
    if (!mappingRaw) {
      logger.debug('x402 alert: Slack mapping expired', { slackUserId });
      return false;
    }

    const mapping = JSON.parse(mappingRaw);
    const channelId = mapping.channelId;
    if (!channelId) return false;

    await sendSlack(channelId, message);
    logger.debug('x402 spend alert sent via Slack', { agentDid, channelId });
    return true;
  } catch (err) {
    logger.debug('x402 Slack alert failed', { error: (err as Error).message });
    return false;
  } finally {
    if (redis) {
      try { await redis.quit(); } catch (_) { /* ignore */ }
    }
  }
}

// ============================================================================
// Teams Channel
// ============================================================================

async function alertViaTeams(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid) return false;

  let redis;
  try {
    redis = new Redis(REDIS_URL);

    // Resolve via reverse mapping chain:
    // dat:teams:reverse:{agentDid} → teamsUserId → dat:teams:mapping:{teamsUserId}
    const teamsUserId = await redis.get(`dat:teams:reverse:${agentDid}`);
    if (!teamsUserId) {
      logger.debug('x402 alert: no Teams mapping for agent', { agentDid });
      return false;
    }

    const mappingRaw = await redis.get(`dat:teams:mapping:${teamsUserId}`);
    if (!mappingRaw) {
      logger.debug('x402 alert: Teams mapping expired', { teamsUserId });
      return false;
    }

    const mapping = JSON.parse(mappingRaw);
    if (!mapping.conversationId || !mapping.serviceUrl) return false;

    await sendTeams(mapping.serviceUrl, mapping.conversationId, message);
    logger.debug('x402 spend alert sent via Teams', { agentDid });
    return true;
  } catch (err) {
    logger.debug('x402 Teams alert failed', { error: (err as Error).message });
    return false;
  } finally {
    if (redis) {
      try { await redis.quit(); } catch (_) { /* ignore */ }
    }
  }
}

// ============================================================================
// WhatsApp Channel
// ============================================================================

async function alertViaWhatsapp(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid) return false;

  let redis;
  try {
    redis = new Redis(REDIS_URL);

    // Resolve via reverse mapping chain:
    // dat:whatsapp:reverse:{agentDid} → whatsappUserId
    const whatsappUserId = await redis.get(`dat:whatsapp:reverse:${agentDid}`);
    if (!whatsappUserId) {
      logger.debug('x402 alert: no WhatsApp mapping for agent', { agentDid });
      return false;
    }

    await sendWhatsapp(whatsappUserId, message);
    logger.debug('x402 spend alert sent via WhatsApp', { agentDid, whatsappUserId });
    return true;
  } catch (err) {
    logger.debug('x402 WhatsApp alert failed', { error: (err as Error).message });
    return false;
  } finally {
    if (redis) {
      try { await redis.quit(); } catch (_) { /* ignore */ }
    }
  }
}

// ============================================================================
// SIEM Channel
// ============================================================================

async function alertViaSiem(
  orgDid: string,
  agentDid: string | null,
  alertType: string,
  currentSpend: number,
  limit: number,
): Promise<boolean> {
  if (!ORG_WEBHOOK_URL || !SIEM_ADMIN_SECRET) {
    logger.debug('x402 alert: SIEM not configured (no ORG_WEBHOOK_URL)');
    return false;
  }

  try {
    await fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': SIEM_ADMIN_SECRET,
      },
      body: JSON.stringify({
        orgDid,
        agentDid: agentDid || undefined,
        eventCategory: 'security_event',
        eventType: 'spend_threshold_breached',
        data: {
          source: 'x402_spend_alerter',
          alertType,
          currentSpend,
          limit,
          breachRatio: limit > 0 ? (currentSpend / limit).toFixed(2) : 'N/A',
          timestamp: new Date().toISOString(),
        },
      }),
      signal: AbortSignal.timeout(2000),
    });

    logger.debug('x402 spend alert sent via SIEM', { orgDid, alertType });
    return true;
  } catch (err) {
    logger.debug('x402 SIEM alert failed', { error: (err as Error).message });
    return false;
  }
}

// ============================================================================
// Main Dispatcher
// ============================================================================

/**
 * Dispatch a spend threshold alert to configured channels.
 * Fire-and-forget — all channels via Promise.allSettled, failures logged.
 */
export async function dispatchSpendAlert(
  orgDid: string,
  agentDid: string | null,
  alertType: string,
  currentSpend: number,
  limit: number,
  channels: string[],
): Promise<void> {
  const message = formatAlertMessage(orgDid, agentDid, alertType, currentSpend, limit);

  const dispatches: Promise<boolean>[] = [];

  for (const channel of channels) {
    switch (channel) {
      case 'telegram':
        dispatches.push(alertViaTelegram(agentDid, message));
        break;
      case 'slack':
        dispatches.push(alertViaSlack(agentDid, message));
        break;
      case 'teams':
        dispatches.push(alertViaTeams(agentDid, message));
        break;
      case 'whatsapp':
        dispatches.push(alertViaWhatsapp(agentDid, message));
        break;
      case 'siem':
        dispatches.push(alertViaSiem(orgDid, agentDid, alertType, currentSpend, limit));
        break;
      default:
        logger.debug('x402 alert: unknown channel', { channel });
    }
  }

  if (dispatches.length === 0) return;

  const results = await Promise.allSettled(dispatches);
  const succeeded = results.filter((r) => r.status === 'fulfilled' && r.value).length;
  const failed = results.length - succeeded;

  logger.info('x402 spend alert dispatched', {
    alertType,
    orgDid,
    channels: channels.length,
    succeeded,
    failed,
  });
}
