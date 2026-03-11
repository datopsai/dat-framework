// ============================================================================
// Token Budget Alert Dispatcher
// Multi-channel alert delivery for LLM cost threshold breaches: Telegram, Slack, Teams, WhatsApp, SIEM
// Mirrors gateway's x402Alerter.ts — uses direct API calls (no gateway imports)
// ============================================================================

import { redis } from '../lib/redis';
import { logger } from '../index';

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;

const TEAMS_APP_ID = process.env.TEAMS_APP_ID || '';
const TEAMS_APP_SECRET = process.env.TEAMS_APP_SECRET || '';
const TEAMS_TENANT_ID = process.env.TEAMS_TENANT_ID || '';
const TEAMS_TOKEN_CACHE_KEY = 'dat:teams:bot:token';
const TEAMS_TOKEN_BUFFER_SECONDS = 120;

// OAuth2 token endpoint — single-tenant uses tenant-specific URL
const TEAMS_OAUTH_TOKEN_URL = TEAMS_TENANT_ID
  ? `https://login.microsoftonline.com/${TEAMS_TENANT_ID}/oauth2/v2.0/token`
  : 'https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token';

const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const WHATSAPP_API = WHATSAPP_PHONE_NUMBER_ID
  ? `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`
  : '';

const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';
const SIEM_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Alert Formatting
// ============================================================================

function formatAlertMessage(
  orgDid: string,
  agentDid: string | null,
  alertType: string,
  currentCost: number,
  limit: number,
): string {
  const orgShort = orgDid.length > 24 ? `${orgDid.slice(0, 16)}...${orgDid.slice(-4)}` : orgDid;
  const agentShort = agentDid
    ? agentDid.length > 24
      ? `${agentDid.slice(0, 16)}...${agentDid.slice(-4)}`
      : agentDid
    : null;

  const alertLabels: Record<string, string> = {
    llm_agent_daily: '🔴 AGENT LLM DAILY COST ALERT',
    llm_org_daily: '🟠 ORG LLM DAILY COST ALERT',
    llm_org_monthly: '🟡 ORG LLM MONTHLY COST ALERT',
  };

  const periodLabels: Record<string, string> = {
    llm_agent_daily: 'Today',
    llm_org_daily: 'Today',
    llm_org_monthly: 'This Month',
  };

  const lines = [
    `⚠️ ${alertLabels[alertType] || 'LLM COST ALERT'}`,
    `Org: ${orgShort}`,
  ];

  if (agentShort) {
    lines.push(`Agent: ${agentShort}`);
  }

  lines.push(
    `Current: $${currentCost.toFixed(4)} | Limit: $${limit.toFixed(4)}`,
    `Period: ${periodLabels[alertType] || alertType}`,
    `Time: ${new Date().toISOString()}`,
  );

  return lines.join('\n');
}

// ============================================================================
// Telegram Channel — direct Bot API (same as telegramNotifier.ts)
// ============================================================================

async function alertViaTelegram(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid || !TELEGRAM_BOT_TOKEN) return false;

  try {
    // Resolve chatId via reverse mapping chain
    const telegramId = await redis.get(`dat:telegram:reverse:${agentDid}`);
    if (!telegramId) return false;

    const mappingRaw = await redis.get(`dat:telegram:mapping:${telegramId}`);
    if (!mappingRaw) return false;

    const mapping = JSON.parse(mappingRaw);
    const chatId = mapping.chatId;
    if (!chatId) return false;

    const response = await fetch(`${TELEGRAM_API}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      logger.debug('LLM cost alert Telegram send failed', { status: response.status });
      return false;
    }

    logger.debug('LLM cost alert sent via Telegram', { agentDid, chatId });
    return true;
  } catch (err) {
    logger.debug('LLM cost alert Telegram failed', { error: (err as Error).message });
    return false;
  }
}

// ============================================================================
// Slack Channel — direct Web API
// ============================================================================

async function alertViaSlack(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid) return false;

  const slackBotToken = process.env.SLACK_BOT_TOKEN;
  if (!slackBotToken) return false;

  try {
    const slackUserId = await redis.get(`dat:slack:reverse:${agentDid}`);
    if (!slackUserId) return false;

    const mappingRaw = await redis.get(`dat:slack:mapping:${slackUserId}`);
    if (!mappingRaw) return false;

    const mapping = JSON.parse(mappingRaw);
    const channelId = mapping.channelId;
    if (!channelId) return false;

    const response = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${slackBotToken}`,
      },
      body: JSON.stringify({
        channel: channelId,
        text: message,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) return false;

    logger.debug('LLM cost alert sent via Slack', { agentDid, channelId });
    return true;
  } catch (err) {
    logger.debug('LLM cost alert Slack failed', { error: (err as Error).message });
    return false;
  }
}

// ============================================================================
// Teams Channel — direct OAuth2 + Bot Connector REST API
// (dat-agent can't import gateway modules, so we do it inline)
// ============================================================================

async function getTeamsToken(): Promise<string | null> {
  if (!TEAMS_APP_ID || !TEAMS_APP_SECRET) return null;

  try {
    // Check Redis cache first
    const cached = await redis.get(TEAMS_TOKEN_CACHE_KEY);
    if (cached) return cached;

    // Request new token via OAuth2 client_credentials
    const response = await fetch(
      TEAMS_OAUTH_TOKEN_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: TEAMS_APP_ID,
          client_secret: TEAMS_APP_SECRET,
          scope: 'https://api.botframework.com/.default',
        }),
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) return null;

    const data = (await response.json()) as { access_token: string; expires_in: number };
    const ttl = Math.max(data.expires_in - TEAMS_TOKEN_BUFFER_SECONDS, 60);
    await redis.set(TEAMS_TOKEN_CACHE_KEY, data.access_token, 'EX', ttl);
    return data.access_token;
  } catch {
    return null;
  }
}

async function alertViaTeams(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid || !TEAMS_APP_ID) return false;

  try {
    // Resolve via reverse mapping chain:
    // dat:teams:reverse:{agentDid} → teamsUserId → dat:teams:mapping:{teamsUserId}
    const teamsUserId = await redis.get(`dat:teams:reverse:${agentDid}`);
    if (!teamsUserId) return false;

    const mappingRaw = await redis.get(`dat:teams:mapping:${teamsUserId}`);
    if (!mappingRaw) return false;

    const mapping = JSON.parse(mappingRaw);
    if (!mapping.conversationId || !mapping.serviceUrl) return false;

    const token = await getTeamsToken();
    if (!token) return false;

    const url = `${mapping.serviceUrl}/v3/conversations/${mapping.conversationId}/activities`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        type: 'message',
        text: message,
        textFormat: 'plain',
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) return false;

    logger.debug('LLM cost alert sent via Teams', { agentDid });
    return true;
  } catch (err) {
    logger.debug('LLM cost alert Teams failed', { error: (err as Error).message });
    return false;
  }
}

// ============================================================================
// WhatsApp Channel — direct Cloud API
// ============================================================================

async function alertViaWhatsapp(
  agentDid: string | null,
  message: string,
): Promise<boolean> {
  if (!agentDid || !WHATSAPP_ACCESS_TOKEN || !WHATSAPP_API) return false;

  try {
    // Resolve via reverse mapping: dat:whatsapp:reverse:{agentDid} → whatsappUserId
    const whatsappUserId = await redis.get(`dat:whatsapp:reverse:${agentDid}`);
    if (!whatsappUserId) return false;

    const response = await fetch(WHATSAPP_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: whatsappUserId,
        type: 'text',
        text: { body: message },
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      logger.debug('LLM cost alert WhatsApp send failed', { status: response.status });
      return false;
    }

    logger.debug('LLM cost alert sent via WhatsApp', { agentDid, whatsappUserId });
    return true;
  } catch (err) {
    logger.debug('LLM cost alert WhatsApp failed', { error: (err as Error).message });
    return false;
  }
}

// ============================================================================
// SIEM Channel — direct POST to org-webhook
// ============================================================================

async function alertViaSiem(
  orgDid: string,
  agentDid: string | null,
  alertType: string,
  currentCost: number,
  limit: number,
): Promise<boolean> {
  if (!ORG_WEBHOOK_URL || !SIEM_ADMIN_SECRET) return false;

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
        eventType: 'llm_budget_threshold_breached',
        data: {
          source: 'token_budget_alerter',
          alertType,
          currentCost,
          limit,
          breachRatio: limit > 0 ? (currentCost / limit).toFixed(2) : 'N/A',
          timestamp: new Date().toISOString(),
        },
      }),
      signal: AbortSignal.timeout(2000),
    });

    logger.debug('LLM cost alert sent via SIEM', { orgDid, alertType });
    return true;
  } catch (err) {
    logger.debug('LLM cost alert SIEM failed', { error: (err as Error).message });
    return false;
  }
}

// ============================================================================
// Main Dispatcher
// ============================================================================

/**
 * Dispatch an LLM cost threshold alert to configured channels.
 * Fire-and-forget — all channels via Promise.allSettled, failures logged.
 */
export async function dispatchTokenBudgetAlert(
  orgDid: string,
  agentDid: string | null,
  alertType: string,
  currentCost: number,
  limit: number,
  channels: string[],
): Promise<void> {
  const message = formatAlertMessage(orgDid, agentDid, alertType, currentCost, limit);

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
        dispatches.push(alertViaSiem(orgDid, agentDid, alertType, currentCost, limit));
        break;
      default:
        logger.debug('LLM cost alert: unknown channel', { channel });
    }
  }

  if (dispatches.length === 0) return;

  const results = await Promise.allSettled(dispatches);
  const succeeded = results.filter((r) => r.status === 'fulfilled' && r.value).length;
  const failed = results.length - succeeded;

  logger.info('LLM cost alert dispatched', {
    alertType,
    orgDid,
    channels: channels.length,
    succeeded,
    failed,
  });
}
