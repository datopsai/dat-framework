// ============================================================================
// WhatsApp Service
// WhatsApp Business Cloud API (Meta Graph API v21.0), Redis identity mappings,
// result delivery. No message editing → WhatsAppStreamBuffer collects steps
// silently and sends summary + result on completion.
// ============================================================================

import { logger } from '../index';
import { formatForWhatsapp, safeFormat } from './messageFormatter';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;
const WHATSAPP_VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;

const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://dat-agent-service:3018';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

const WHATSAPP_API = `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
const RESULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const WHATSAPP_MAX_TEXT_LENGTH = 4096;
const WHATSAPP_MAX_INTERACTIVE_BODY = 1024;
const APPROVAL_REDIS_TTL = 1200; // 20 minutes — longer than 15-min approval timeout
const MAX_VISIBLE_STEPS = 10;
const THOUGHT_MAX_LENGTH = 80;

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';

// ============================================================================
// Types
// ============================================================================

interface WhatsAppMapping {
  agentDid: string;
  organizationDid: string;
  conversationId: string; // whatsappUserId used as conversationId for memory
}

interface ApprovalMapping {
  taskId: string;
  approvalId: string;
  whatsappUserId: string;
  tool?: string;
  requiredApprovals?: number;
}

interface StepInfo {
  iteration: number;
  thought?: string;
  tool?: string;
  isComplete: boolean;
}

// ============================================================================
// WhatsApp Cloud API — Send Message
// ============================================================================

/**
 * Send a text message via WhatsApp Cloud API.
 * Returns the message wamid on success, or null on failure.
 */
export async function sendMessage(
  to: string,
  text: string,
): Promise<string | null> {
  if (!WHATSAPP_PHONE_NUMBER_ID || !WHATSAPP_ACCESS_TOKEN) {
    logger.warn('WhatsApp not configured — cannot send message');
    return null;
  }

  try {
    let messageText = text;
    if (messageText.length > WHATSAPP_MAX_TEXT_LENGTH) {
      messageText = messageText.slice(0, WHATSAPP_MAX_TEXT_LENGTH - 60)
        + '\n\n_(Result truncated. View full details on the dashboard.)_';
    }

    const response = await fetch(WHATSAPP_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: messageText },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      logger.warn('Failed to send WhatsApp message', {
        to,
        status: response.status,
        error: errorBody,
      });
      return null;
    }

    const result = await response.json() as {
      messages?: Array<{ id: string }>;
    };
    const wamid = result.messages?.[0]?.id || null;
    return wamid;
  } catch (err) {
    logger.warn('Failed to send WhatsApp message', {
      to,
      error: (err as Error).message,
    });
    return null;
  }
}

// ============================================================================
// WhatsApp Cloud API — Send Interactive Buttons
// ============================================================================

/**
 * Send an interactive button message via WhatsApp Cloud API.
 * Max 3 buttons, 20-char button titles.
 */
async function sendInteractiveButtons(
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>,
): Promise<string | null> {
  if (!WHATSAPP_PHONE_NUMBER_ID || !WHATSAPP_ACCESS_TOKEN) {
    logger.warn('WhatsApp not configured — cannot send interactive message');
    return null;
  }

  try {
    // Enforce WhatsApp limits
    let body = bodyText;
    if (body.length > WHATSAPP_MAX_INTERACTIVE_BODY) {
      body = body.slice(0, WHATSAPP_MAX_INTERACTIVE_BODY - 20) + '\n\n...';
    }
    const limitedButtons = buttons.slice(0, 3).map((b) => ({
      type: 'reply' as const,
      reply: {
        id: b.id.slice(0, 256),         // callback data limit
        title: b.title.slice(0, 20),     // button title limit
      },
    }));

    const response = await fetch(WHATSAPP_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: body },
          action: { buttons: limitedButtons },
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      logger.warn('Failed to send WhatsApp interactive message', {
        to,
        status: response.status,
        error: errorBody,
      });
      return null;
    }

    const result = await response.json() as {
      messages?: Array<{ id: string }>;
    };
    return result.messages?.[0]?.id || null;
  } catch (err) {
    logger.warn('Failed to send WhatsApp interactive message', {
      to,
      error: (err as Error).message,
    });
    return null;
  }
}

// ============================================================================
// WhatsApp Cloud API — Media Download
// ============================================================================

/**
 * Download media from WhatsApp Cloud API.
 * Step 1: GET mediaId → { url }
 * Step 2: GET url with Bearer auth → binary data
 */
async function downloadMedia(mediaId: string): Promise<Buffer | null> {
  if (!WHATSAPP_ACCESS_TOKEN) return null;

  try {
    // Step 1: Get media URL
    const metaResponse = await fetch(
      `https://graph.facebook.com/v21.0/${mediaId}`,
      {
        headers: { 'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}` },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!metaResponse.ok) {
      logger.error('Failed to get WhatsApp media URL', { mediaId, status: metaResponse.status });
      return null;
    }

    const meta = await metaResponse.json() as { url?: string };
    if (!meta.url) {
      logger.error('No URL in WhatsApp media response', { mediaId });
      return null;
    }

    // Step 2: Download the binary data
    const mediaResponse = await fetch(meta.url, {
      headers: { 'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!mediaResponse.ok) {
      logger.error('Failed to download WhatsApp media', { mediaId, status: mediaResponse.status });
      return null;
    }

    const arrayBuffer = await mediaResponse.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (err) {
    logger.error('WhatsApp media download failed', { mediaId, error: (err as Error).message });
    return null;
  }
}

// ============================================================================
// Voice Transcription — Whisper API
// ============================================================================

/**
 * Download a WhatsApp voice message and transcribe via OpenAI Whisper.
 * Returns the transcribed text, or null on failure.
 */
export async function transcribeVoiceMessage(mediaId: string): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    logger.warn('Voice transcription not configured — missing OPENAI_API_KEY');
    return null;
  }

  try {
    const audioBuffer = await downloadMedia(mediaId);
    if (!audioBuffer) {
      logger.error('Failed to download WhatsApp voice file for transcription', { mediaId });
      return null;
    }

    // Send to Whisper API
    const formData = new FormData();
    formData.append('file', new Blob([new Uint8Array(audioBuffer)]), 'audio.ogg');
    formData.append('model', 'whisper-1');

    const whisperResponse = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${OPENAI_API_KEY}` },
      body: formData,
      signal: AbortSignal.timeout(30000),
    });

    if (!whisperResponse.ok) {
      const errorText = await whisperResponse.text().catch(() => '');
      logger.error('Whisper API error', { status: whisperResponse.status, error: errorText });
      return null;
    }

    const whisperResult = await whisperResponse.json() as { text: string };
    logger.info('WhatsApp voice message transcribed', { textLength: whisperResult.text.length });
    return whisperResult.text.trim();
  } catch (err: any) {
    logger.error('WhatsApp voice transcription failed', { error: err.message });
    return null;
  }
}

// ============================================================================
// WhatsAppStreamBuffer — Silent step accumulation
// ============================================================================

/**
 * Accumulates ReAct step events silently (no message editing).
 * On completion, sends a summary of steps + the final result as a single
 * message. On failure, sends error summary.
 *
 * Key difference from Telegram/Slack/Teams: WhatsApp Cloud API has no
 * text message editing endpoint, so we can't update a "Working on it..."
 * message live. Instead we collect steps and include a summary header
 * with the final result.
 */
class WhatsAppStreamBuffer {
  private whatsappUserId: string;
  private steps: StepInfo[] = [];
  private completed: boolean = false;

  constructor(whatsappUserId: string) {
    this.whatsappUserId = whatsappUserId;
  }

  addStep(step: any): void {
    if (this.completed) return;

    const info: StepInfo = {
      iteration: step.iteration || this.steps.length + 1,
      thought: step.thought,
      tool: step.action?.tool,
      isComplete: step.isComplete || false,
    };
    this.steps.push(info);
  }

  /**
   * Task completed. Send a combined summary + result message.
   */
  async complete(result: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;

    const summary = this.formatSummary();
    const fullMessage = summary
      ? `${summary}\n\n${safeFormat(result, formatForWhatsapp)}`
      : safeFormat(result, formatForWhatsapp);

    await sendMessage(this.whatsappUserId, fullMessage);
  }

  /**
   * Task failed/cancelled. Send error with step summary.
   */
  async fail(error: string, status: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;

    const summary = this.formatSummary();
    const errorMsg = `Sorry, the task ${status}.\n\n${error}`;
    const fullMessage = summary
      ? `${summary}\n\n${safeFormat(errorMsg, formatForWhatsapp)}`
      : safeFormat(errorMsg, formatForWhatsapp);

    await sendMessage(this.whatsappUserId, fullMessage);
  }

  /**
   * Build a compact step summary header.
   */
  private formatSummary(): string {
    if (this.steps.length === 0) return '';

    const totalSteps = this.steps.length;
    const lines: string[] = [
      `_Completed in ${totalSteps} step${totalSteps > 1 ? 's' : ''}_`,
    ];

    // Show last few steps with tool names
    const visibleSteps = this.steps.slice(-MAX_VISIBLE_STEPS);
    const hiddenCount = totalSteps - visibleSteps.length;

    if (hiddenCount > 0) {
      lines.push(`_... ${hiddenCount} earlier step${hiddenCount > 1 ? 's' : ''}_`);
    }

    for (const step of visibleSteps) {
      if (step.tool) {
        let thought = step.thought || '';
        if (thought.length > THOUGHT_MAX_LENGTH) {
          thought = thought.slice(0, THOUGHT_MAX_LENGTH) + '...';
        }
        const toolName = step.tool.split('/').pop() || step.tool;
        lines.push(`› ${toolName}${thought ? ': ' + thought : ''}`);
      }
    }

    return lines.join('\n');
  }

  // No timer to cancel (unlike other adapters)
  cancelTimer(): void { /* no-op */ }
}

// ============================================================================
// Approval Messages — Interactive Buttons
// ============================================================================

/**
 * Send an approval request message with interactive reply buttons.
 * Stores a Redis mapping for button reply resolution (short ID → full IDs).
 */
async function sendApprovalMessage(whatsappUserId: string, event: any): Promise<void> {
  const { approvalId, taskId, tool, riskLevel, reason, args } = event;
  const requiredApprovals = event.requiredApprovals || 1;
  const requiredRoles: string[] = event.requiredRoles || [];
  const shortId = approvalId.slice(0, 8);

  const riskEmoji = riskLevel === 'critical' ? '🔴' : riskLevel === 'high' ? '🟠' : '🟡';

  // Tool-specific display for build_skill
  const toolName = tool.split('/').pop() || tool;
  let argsDisplay = '';
  if (toolName === 'build_skill' && args?.definition) {
    const def = args.definition;
    const steps = def.steps || [];
    const stepLines: string[] = [];
    for (let i = 0; i < Math.min(steps.length, 5); i++) {
      const s = steps[i];
      let detail = `${i + 1}. ${s.type || 'unknown'}`;
      if (s.query) detail += ` — "${s.query.slice(0, 50)}"`;
      else if (s.url) detail += ` — ${s.url.slice(0, 60)}`;
      stepLines.push(detail);
    }
    if (steps.length > 5) stepLines.push(`... and ${steps.length - 5} more`);

    argsDisplay = [
      `Skill: ${def.name || def.displayName || 'unnamed'}`,
      def.description ? `${def.description.slice(0, 120)}` : '',
      `Pipeline: ${steps.length} step${steps.length !== 1 ? 's' : ''}`,
      ...stepLines,
    ].filter(Boolean).join('\n');
  } else if (args && Object.keys(args).length > 0) {
    const argsStr = JSON.stringify(args);
    argsDisplay = argsStr.length > 150
      ? argsStr.slice(0, 150) + '...'
      : argsStr;
  }

  // Build body text — within 1024 char limit
  const multiSigLine = requiredApprovals > 1
    ? `Approvals needed: ${requiredApprovals}`
    : '';
  const rolesLine = requiredRoles.length > 0
    ? `Required roles: ${requiredRoles.join(', ')}`
    : '';

  const isBuildSkill = toolName === 'build_skill' && args?.definition;
  const bodyLines = [
    isBuildSkill ? '🔧 *Skill Builder — Approval Required*' : '⚠️ *Approval Required*',
    '',
    isBuildSkill ? '' : `Tool: ${tool}`,
    `Risk: ${riskEmoji} ${riskLevel}`,
    multiSigLine,
    rolesLine,
    '',
    `_${reason}_`,
    argsDisplay ? `\n${argsDisplay}` : '',
  ].filter(Boolean).join('\n');

  const buttons = [
    { id: `approve:${shortId}`, title: '✅ Approve' },
    { id: `reject:${shortId}`, title: '❌ Deny' },
  ];

  await sendInteractiveButtons(whatsappUserId, bodyLines, buttons);

  // Store mapping for button reply resolution
  const redis = new Redis(REDIS_URL);
  try {
    const mapping: ApprovalMapping = { taskId, approvalId, whatsappUserId, tool, requiredApprovals };
    await redis.set(
      `dat:whatsapp:approval:${shortId}`,
      JSON.stringify(mapping),
      'EX', APPROVAL_REDIS_TTL,
    );
  } finally {
    await redis.quit();
  }
}

/**
 * Handle a WhatsApp interactive button reply.
 * Resolves short ID → full IDs, calls dat-agent approval endpoint,
 * then sends confirmation message.
 */
export async function handleButtonReply(
  whatsappUserId: string,
  buttonId: string,
): Promise<void> {
  // Parse button ID: "approve:shortId" or "reject:shortId"
  const parts = buttonId.split(':');
  if (parts.length !== 2 || !['approve', 'reject'].includes(parts[0])) {
    await sendMessage(whatsappUserId, 'Invalid action.');
    return;
  }

  const action = parts[0];
  const shortId = parts[1];
  const status = action === 'approve' ? 'approved' : 'rejected';

  // Look up full IDs from Redis
  const redis = new Redis(REDIS_URL);
  try {
    const raw = await redis.get(`dat:whatsapp:approval:${shortId}`);
    if (!raw) {
      await sendMessage(whatsappUserId, '⚠️ Approval expired or already resolved.');
      return;
    }

    const mapping = JSON.parse(raw) as ApprovalMapping;

    // Call dat-agent approval endpoint with admin auth
    try {
      const response = await fetch(
        `${DAT_AGENT_URL}/api/v1/agent/tasks/${mapping.taskId}/approvals/${mapping.approvalId}/respond`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
          },
          body: JSON.stringify({ status }),
          signal: AbortSignal.timeout(10000),
        },
      );

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({ error: 'unknown' })) as any;
        logger.warn('WhatsApp approval response failed', {
          status: response.status,
          error: errorBody?.error,
          shortId,
        });

        if (response.status === 400) {
          const errMsg = errorBody?.error || '';
          if (errMsg.toLowerCase().includes('already voted')) {
            await sendMessage(whatsappUserId, 'You already voted on this approval.');
          } else {
            await sendMessage(whatsappUserId, '⚠️ Approval already resolved.');
          }
        }
        return;
      }

      // Parse multi-sig response
      const respBody = await response.json().catch(() => ({ success: true })) as any;
      const respData = respBody?.data || {};
      const resolved = respData.resolved !== undefined ? respData.resolved : true;
      const approvalCount = respData.approvalCount || 0;
      const requiredApprovals = respData.requiredApprovals || mapping.requiredApprovals || 1;
      const finalStatus = respData.status || status;

      if (resolved) {
        const resultText = finalStatus === 'approved'
          ? `✅ *Approved* (${approvalCount}/${requiredApprovals}) — executing tool...`
          : `❌ *Denied* — agent will try a different approach`;
        await sendMessage(whatsappUserId, resultText);
        await redis.del(`dat:whatsapp:approval:${shortId}`);
      } else {
        // Partial vote — send progress update
        const progressDots = '●'.repeat(approvalCount) + '○'.repeat(requiredApprovals - approvalCount);
        const progressText = `Vote recorded. Progress: ${progressDots} (${approvalCount}/${requiredApprovals})\nWaiting for more approvals...`;
        await sendMessage(whatsappUserId, progressText);
      }

      logger.info('WhatsApp approval processed', {
        shortId, status, resolved, approvalCount, requiredApprovals, taskId: mapping.taskId,
      });
    } catch (err) {
      logger.error('Failed to call approval endpoint from WhatsApp', { error: (err as Error).message, shortId });
    }
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Identity Mapping (Redis)
// ============================================================================

/**
 * Register a WhatsApp user → DAT agent mapping.
 * Stores bidirectional mapping for reverse lookups.
 */
export async function registerMapping(
  whatsappUserId: string,
  agentDid: string,
  organizationDid: string,
): Promise<void> {
  const redis = new Redis(REDIS_URL);
  try {
    const mapping: WhatsAppMapping = { agentDid, organizationDid, conversationId: whatsappUserId };
    await redis.set(`dat:whatsapp:mapping:${whatsappUserId}`, JSON.stringify(mapping));
    await redis.set(`dat:whatsapp:reverse:${agentDid}`, whatsappUserId);
    logger.info('Registered WhatsApp mapping', { whatsappUserId, agentDid });
  } finally {
    await redis.quit();
  }
}

/**
 * Resolve a WhatsApp user ID to a DAT agent mapping.
 */
export async function resolveMapping(whatsappUserId: string): Promise<WhatsAppMapping | null> {
  let redis;
  try {
    redis = new Redis(REDIS_URL);
    const raw = await redis.get(`dat:whatsapp:mapping:${whatsappUserId}`);
    if (!raw) return null;
    return JSON.parse(raw) as WhatsAppMapping;
  } catch (error) {
    logger.debug('Redis lookup failed for WhatsApp user', {
      whatsappUserId,
      error: (error as Error).message,
    });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Remove a WhatsApp user → DAT agent mapping.
 */
export async function removeMapping(whatsappUserId: string): Promise<boolean> {
  const redis = new Redis(REDIS_URL);
  try {
    const raw = await redis.get(`dat:whatsapp:mapping:${whatsappUserId}`);
    if (!raw) return false;

    const mapping = JSON.parse(raw) as WhatsAppMapping;
    await redis.del(`dat:whatsapp:mapping:${whatsappUserId}`);
    await redis.del(`dat:whatsapp:reverse:${mapping.agentDid}`);
    logger.info('Removed WhatsApp mapping', { whatsappUserId });
    return true;
  } finally {
    await redis.quit();
  }
}

/**
 * List all WhatsApp → DAT agent mappings.
 */
export async function listMappings(): Promise<Array<{ whatsappUserId: string; mapping: WhatsAppMapping }>> {
  const redis = new Redis(REDIS_URL);
  try {
    const mappings: Array<{ whatsappUserId: string; mapping: WhatsAppMapping }> = [];
    let cursor = '0';

    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'dat:whatsapp:mapping:*', 'COUNT', 100);
      cursor = nextCursor;

      for (const key of keys) {
        const whatsappUserId = key.replace('dat:whatsapp:mapping:', '');
        const raw = await redis.get(key);
        if (raw) {
          mappings.push({ whatsappUserId, mapping: JSON.parse(raw) });
        }
      }
    } while (cursor !== '0');

    return mappings;
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Email Alert Context — "Read it" Goal Rewriting
// ============================================================================

/**
 * Detect "Read it" (or similar) replies after a 📧 email alert and
 * rewrite the bare text into an actionable goal for the agent.
 */
export async function resolveEmailAlertGoal(
  text: string,
  whatsappUserId: string,
): Promise<string | null> {
  const readPattern = /^(read\s*(it|them|my\s*(emails?|inbox|messages?))?|check\s*(my\s*)?(emails?|inbox|messages?))[\s.!?]*$/i;
  if (!readPattern.test(text.trim())) {
    return null;
  }

  let redis;
  try {
    redis = new Redis(REDIS_URL);
    const raw = await redis.get(`dat:whatsapp:email_alert:${whatsappUserId}`);
    if (!raw) return null;

    const context = JSON.parse(raw) as { provider: string; preview: string; timestamp: number };
    return `Read my latest unread emails from my ${context.provider} inbox using the email tools (list_messages or read_message). Summarize each email briefly — include sender, subject, and a 1-2 sentence summary of the content. Provider: ${context.provider}.`;
  } catch (err) {
    logger.debug('Failed to resolve WhatsApp email alert goal', { whatsappUserId, error: (err as Error).message });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Task Creation + Result Delivery
// ============================================================================

/**
 * Create a DAT agent task and deliver the result back to WhatsApp.
 * Since WhatsApp cannot edit messages, the StreamBuffer collects steps
 * silently and sends a combined summary + result at completion.
 */
export async function createTaskAndDeliver(
  whatsappUserId: string,
  goal: string,
  organizationDid: string,
): Promise<{ taskId: string } | null> {
  const MAX_GOAL_LENGTH = 500;
  const trimmedGoal = goal.length > MAX_GOAL_LENGTH
    ? goal.substring(0, MAX_GOAL_LENGTH) + '...'
    : goal;

  let taskId: string;
  try {
    const response = await fetch(`${DAT_AGENT_URL}/api/v1/agent/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': REPUTATION_ADMIN_SECRET,
      },
      body: JSON.stringify({
        goal: trimmedGoal,
        createdBy: '__whatsapp__',
        metadata: {
          organizationDid,
          source: 'whatsapp',
          conversationId: whatsappUserId,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'unknown error');
      logger.error('Failed to create agent task from WhatsApp', { status: response.status, error: errorBody });
      await sendMessage(whatsappUserId, 'Sorry, the agent service is unavailable right now. Please try again later.');
      return null;
    }

    const result = await response.json() as { success: boolean; data: { id: string } };
    taskId = result.data.id;
  } catch (err) {
    logger.error('Failed to create agent task from WhatsApp', { error: (err as Error).message });
    await sendMessage(whatsappUserId, 'Sorry, the agent service is unavailable right now. Please try again later.');
    return null;
  }

  // Subscribe to task stream for result delivery
  subscribeToTaskResult(taskId, whatsappUserId);

  return { taskId };
}

/**
 * Subscribe to a task's Redis Pub/Sub stream and deliver updates to WhatsApp.
 * Steps are buffered silently (no message editing). Results, approvals,
 * and errors are sent as new messages.
 */
function subscribeToTaskResult(
  taskId: string,
  whatsappUserId: string,
): void {
  const subscriber = new Redis(REDIS_URL);
  const channel = `dat:agent:stream:${taskId}`;
  let cleaned = false;

  // Create stream buffer for step accumulation
  const buffer = new WhatsAppStreamBuffer(whatsappUserId);

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timeoutHandle);
    buffer.cancelTimer();
    try { subscriber.unsubscribe(channel); } catch { /* ignore */ }
    try { subscriber.disconnect(); } catch { /* ignore */ }
  };

  // Timeout: send message and clean up after 5 minutes
  const timeoutHandle = setTimeout(async () => {
    if (cleaned) return;
    logger.warn('WhatsApp task delivery timed out', { taskId, whatsappUserId });
    await sendMessage(
      whatsappUserId,
      `Your task is taking longer than expected. You can check the status on the dashboard.\n\nTask ID: ${taskId}`,
    );
    cleanup();
  }, RESULT_TIMEOUT_MS);

  subscriber.on('error', (err: Error) => {
    logger.warn('WhatsApp task subscriber error', { taskId, error: err.message });
  });

  subscriber.subscribe(channel, (err: Error | null) => {
    if (err) {
      logger.error('Failed to subscribe to task stream for WhatsApp', { taskId, error: err.message });
      cleanup();
    }
  });

  subscriber.on('message', async (ch: string, message: string) => {
    if (ch !== channel || cleaned) return;

    try {
      const event = JSON.parse(message);

      // Step event — silently accumulate in buffer
      if (event.type === 'step') {
        buffer.addStep(event.step);
        return;
      }

      // Task completed successfully
      if (event.type === 'complete' && event.status === 'completed' && event.result) {
        await buffer.complete(event.result);
        cleanup();
        return;
      }

      // Task failed or cancelled
      if (event.type === 'complete' && (event.status === 'failed' || event.status === 'cancelled')) {
        const errorMsg = event.error || `Task ${event.status}.`;
        await buffer.fail(errorMsg, event.status);
        cleanup();
        return;
      }

      // Approval requested — send interactive buttons
      if (event.type === 'approval_requested') {
        await sendApprovalMessage(whatsappUserId, event);
        return;
      }

      // Approval resolved — send status update
      if (event.type === 'approval_resolved') {
        const shortId = event.approvalId?.slice(0, 8);
        if (shortId) {
          const lookupRedis = new Redis(REDIS_URL);
          try {
            const raw = await lookupRedis.get(`dat:whatsapp:approval:${shortId}`);
            if (raw) {
              const statusText = event.status === 'approved'
                ? '✅ *Approved* — executing tool...'
                : event.respondedBy === '__timeout__'
                  ? '⏱ *Timed out* — approval window expired'
                  : '❌ *Denied* — agent will try a different approach';
              await sendMessage(whatsappUserId, statusText);
              await lookupRedis.del(`dat:whatsapp:approval:${shortId}`);
            }
          } finally {
            await lookupRedis.quit();
          }
        }
        return;
      }
    } catch {
      // Ignore parse errors
    }
  });
}

// ============================================================================
// Conversation Memory — Clear
// ============================================================================

/**
 * Clear conversation memory for a WhatsApp user.
 */
export async function clearWhatsappConversationMemory(whatsappUserId: string): Promise<boolean> {
  const redis = new Redis(REDIS_URL);
  try {
    const deleted = await redis.del(`dat:agent:memory:whatsapp:${whatsappUserId}`);
    logger.info('Cleared WhatsApp conversation memory', { whatsappUserId, deleted });
    return deleted > 0;
  } catch (err) {
    logger.error('Failed to clear WhatsApp conversation memory', { error: (err as Error).message });
    return false;
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Exports for alerter integration
// ============================================================================

export { WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN };
