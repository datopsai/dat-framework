// ============================================================================
// Telegram Service
// Redis identity mappings, Telegram Bot API calls, result delivery
// Phase 2: Buffered step streaming + inline HITL approval keyboards
// ============================================================================

import { logger } from '../index';
import { formatForTelegram, safeFormat } from './messageFormatter';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://dat-agent-service:3018';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

const TELEGRAM_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
const RESULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const STREAM_FLUSH_INTERVAL_MS = 2500; // 2.5s buffer between edits
const APPROVAL_REDIS_TTL = 1200; // 20 minutes — longer than 15-min approval timeout
const MAX_VISIBLE_STEPS = 10;
const THOUGHT_MAX_LENGTH = 80;

// ============================================================================
// Types
// ============================================================================

interface TelegramMapping {
  agentDid: string;
  organizationDid: string;
  chatId: number;
}

interface ApprovalMapping {
  taskId: string;
  approvalId: string;
  chatId: number;
  messageId: number;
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
// Voice Transcription — Whisper API
// ============================================================================

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';

/**
 * Download a voice message from Telegram and transcribe it using OpenAI Whisper.
 * Returns the transcribed text, or null on failure.
 */
export async function transcribeVoiceMessage(fileId: string): Promise<string | null> {
  if (!TELEGRAM_BOT_TOKEN || !OPENAI_API_KEY) {
    logger.warn('Voice transcription not configured — missing TELEGRAM_BOT_TOKEN or OPENAI_API_KEY');
    return null;
  }

  try {
    // Step 1: Get file path from Telegram
    const fileResponse = await fetch(`${TELEGRAM_API}/getFile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
      signal: AbortSignal.timeout(5000),
    });
    const fileResult = await fileResponse.json() as { ok: boolean; result?: { file_path: string } };
    if (!fileResult.ok || !fileResult.result?.file_path) {
      logger.error('Failed to get Telegram voice file path', { fileId });
      return null;
    }

    // Step 2: Download the voice file
    const downloadUrl = `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${fileResult.result.file_path}`;
    const audioResponse = await fetch(downloadUrl, { signal: AbortSignal.timeout(15000) });
    if (!audioResponse.ok) {
      logger.error('Failed to download Telegram voice file', { status: audioResponse.status });
      return null;
    }
    const audioBuffer = await audioResponse.arrayBuffer();

    // Step 3: Send to OpenAI Whisper API
    const formData = new FormData();
    const fileName = fileResult.result.file_path.endsWith('.oga') ? 'audio.ogg' : 'audio.mp3';
    formData.append('file', new Blob([audioBuffer]), fileName);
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
    logger.info('Voice message transcribed', { textLength: whisperResult.text.length });
    return whisperResult.text.trim();
  } catch (err: any) {
    logger.error('Voice transcription failed', { error: err.message });
    return null;
  }
}

// ============================================================================
// Telegram Bot API
// ============================================================================

/**
 * Send a message to a Telegram chat.
 * Returns the message_id on success (needed for editMessageText).
 */
export async function sendMessage(
  chatId: number,
  text: string,
  options?: { parse_mode?: string; reply_markup?: any },
): Promise<number | null> {
  if (!TELEGRAM_BOT_TOKEN) {
    logger.warn('TELEGRAM_BOT_TOKEN not configured — cannot send message');
    return null;
  }

  try {
    let messageText = text;
    if (messageText.length > TELEGRAM_MAX_MESSAGE_LENGTH) {
      messageText = messageText.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH - 60)
        + '\n\n_(Result truncated. View full details on the dashboard.)_';
    }

    const body: any = {
      chat_id: chatId,
      text: messageText,
    };
    if (options?.parse_mode) body.parse_mode = options.parse_mode;
    if (options?.reply_markup) body.reply_markup = options.reply_markup;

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
      logger.warn('Telegram Markdown parse failed, retrying as plain text', {
        chatId,
        description: result.description,
      });
      const retryBody: any = {
        chat_id: chatId,
        text: messageText,
      };
      if (options?.reply_markup) retryBody.reply_markup = options.reply_markup;

      const retryResponse = await fetch(`${TELEGRAM_API}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(retryBody),
        signal: AbortSignal.timeout(5000),
      });
      const retryResult = await retryResponse.json() as { ok: boolean; result?: { message_id: number } };
      if (retryResult.ok && retryResult.result?.message_id) {
        return retryResult.result.message_id;
      }
    }

    logger.warn('Failed to send Telegram message', {
      chatId,
      ok: result.ok,
      description: result.description,
    });
    return null;
  } catch (err) {
    logger.warn('Failed to send Telegram message', {
      chatId,
      error: (err as Error).message,
    });
    return null;
  }
}

/**
 * Edit a previously sent message (for streaming step updates).
 * Returns true on success, false on failure (non-fatal).
 */
async function editMessage(
  chatId: number,
  messageId: number,
  text: string,
  options?: { parse_mode?: string; reply_markup?: any },
): Promise<boolean> {
  if (!TELEGRAM_BOT_TOKEN) return false;

  try {
    let messageText = text;
    if (messageText.length > TELEGRAM_MAX_MESSAGE_LENGTH) {
      messageText = messageText.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH - 20) + '\n\n...';
    }

    const body: any = {
      chat_id: chatId,
      message_id: messageId,
      text: messageText,
    };
    if (options?.parse_mode) body.parse_mode = options.parse_mode;
    if (options?.reply_markup) body.reply_markup = options.reply_markup;

    const response = await fetch(`${TELEGRAM_API}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });

    const result = await response.json() as { ok: boolean; description?: string };
    if (!result.ok) {
      // "message is not modified" is expected when text hasn't changed — not an error
      if (result.description?.includes('message is not modified')) return true;
      logger.debug('editMessage failed', { description: result.description });
      return false;
    }
    return true;
  } catch (err) {
    logger.debug('editMessage error', { error: (err as Error).message });
    return false;
  }
}

/**
 * Answer a callback query (acknowledge inline keyboard button press).
 * Must be called within 10s or Telegram shows loading spinner forever.
 */
export async function answerCallbackQuery(
  callbackQueryId: string,
  text?: string,
): Promise<void> {
  if (!TELEGRAM_BOT_TOKEN) return;

  try {
    const body: any = { callback_query_id: callbackQueryId };
    if (text) body.text = text;

    await fetch(`${TELEGRAM_API}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    logger.debug('answerCallbackQuery error', { error: (err as Error).message });
  }
}

// ============================================================================
// StreamBuffer — Buffered step streaming to Telegram
// ============================================================================

/**
 * Accumulates ReAct step events and flushes to Telegram every 2.5s
 * via editMessageText. Uses plain text (no Markdown) during streaming
 * to avoid validation errors on partial content.
 */
class StreamBuffer {
  private chatId: number;
  private messageId: number;
  private steps: StepInfo[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private lastText: string = '';
  private completed: boolean = false;

  constructor(chatId: number, messageId: number) {
    this.chatId = chatId;
    this.messageId = messageId;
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
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.completed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, STREAM_FLUSH_INTERVAL_MS);
  }

  private async flush(): Promise<void> {
    if (this.completed) return;

    const text = this.formatSteps();
    if (text === this.lastText) return;

    this.lastText = text;
    await editMessage(this.chatId, this.messageId, text);
  }

  /**
   * Format steps into compact streaming display (plain text, no Markdown).
   */
  private formatSteps(): string {
    const lines: string[] = ['Working on your task...\n'];

    const totalSteps = this.steps.length;
    const visibleSteps = this.steps.slice(-MAX_VISIBLE_STEPS);
    const hiddenCount = totalSteps - visibleSteps.length;

    if (hiddenCount > 0) {
      lines.push(`... ${hiddenCount} earlier step${hiddenCount > 1 ? 's' : ''}\n`);
    }

    for (const step of visibleSteps) {
      let thought = step.thought || 'Thinking...';
      if (thought.length > THOUGHT_MAX_LENGTH) {
        thought = thought.slice(0, THOUGHT_MAX_LENGTH) + '...';
      }
      lines.push(`Step ${step.iteration}: ${thought}`);

      if (step.tool) {
        lines.push(`  > ${step.tool}`);
      }
      lines.push('');
    }

    const lastStep = this.steps[this.steps.length - 1];
    if (lastStep && !lastStep.isComplete) {
      lines.push(`Step ${lastStep.iteration + 1} in progress...`);
    }

    return lines.join('\n').trim();
  }

  /**
   * Task completed. Update streaming message and send result as new message.
   */
  async complete(result: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;
    this.cancelTimer();

    const totalSteps = this.steps.length;
    const completionText = totalSteps > 0
      ? `Completed in ${totalSteps} step${totalSteps > 1 ? 's' : ''}.`
      : 'Completed.';
    await editMessage(this.chatId, this.messageId, completionText);

    await sendMessage(this.chatId, safeFormat(result, formatForTelegram), { parse_mode: 'HTML' });
  }

  /**
   * Task failed/cancelled. Update streaming message and send error.
   */
  async fail(error: string, status: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;
    this.cancelTimer();

    const totalSteps = this.steps.length;
    const failText = totalSteps > 0
      ? `Task ${status} after ${totalSteps} step${totalSteps > 1 ? 's' : ''}.`
      : `Task ${status}.`;
    await editMessage(this.chatId, this.messageId, failText);

    await sendMessage(this.chatId, safeFormat(`Sorry, the task ${status}.\n\n${error}`, formatForTelegram), { parse_mode: 'HTML' });
  }

  cancelTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

// ============================================================================
// Approval Inline Keyboards
// ============================================================================

/**
 * Send an approval request message with inline keyboard buttons.
 * Stores a Redis mapping for callback resolution (short ID → full IDs).
 */
async function sendApprovalMessage(chatId: number, event: any): Promise<void> {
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
    const lines = [
      `Skill: \`${def.name || def.displayName || 'unnamed'}\``,
      def.description ? `_${def.description.slice(0, 150)}_` : '',
      `Pipeline: ${steps.length} step${steps.length !== 1 ? 's' : ''}`,
    ];
    for (let i = 0; i < Math.min(steps.length, 6); i++) {
      const s = steps[i];
      let detail = `  ${i + 1}. \`${s.type || 'unknown'}\``;
      if (s.query) detail += ` — "${s.query.slice(0, 60)}"`;
      else if (s.url) detail += ` — \`${s.url.slice(0, 80)}\``;
      else if (s.code) detail += ` — \`${s.code.slice(0, 80)}\``;
      lines.push(detail);
    }
    if (steps.length > 6) lines.push(`  ... and ${steps.length - 6} more`);
    argsDisplay = lines.filter(Boolean).join('\n');
  } else if (args && Object.keys(args).length > 0) {
    // Generic: compact JSON (max 200 chars)
    const argsStr = JSON.stringify(args);
    argsDisplay = argsStr.length > 200
      ? argsStr.slice(0, 200) + '...'
      : argsStr;
  }

  // Multi-sig info line
  const multiSigLine = requiredApprovals > 1
    ? `Approvals needed: *${requiredApprovals}*`
    : '';

  // Required roles info line
  const rolesLine = requiredRoles.length > 0
    ? `Required roles: ${requiredRoles.map((r: string) => `\`${r}\``).join(', ')}`
    : '';

  const isBuildSkill = toolName === 'build_skill' && args?.definition;
  const text = [
    isBuildSkill ? `🔧 *Skill Builder — Approval Required*` : `⚠️ *Approval Required*`,
    ``,
    isBuildSkill ? '' : `Tool: \`${tool}\``,
    `Risk: ${riskEmoji} ${riskLevel}`,
    multiSigLine,
    rolesLine,
    ``,
    `_${reason}_`,
    argsDisplay ? (isBuildSkill ? `\n${argsDisplay}` : `\nArguments:\n\`${argsDisplay}\``) : '',
  ].filter(Boolean).join('\n');

  const replyMarkup = {
    inline_keyboard: [[
      { text: '✅ Approve', callback_data: `approve:${shortId}` },
      { text: '❌ Deny', callback_data: `reject:${shortId}` },
    ]],
  };

  const messageId = await sendMessage(chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: replyMarkup,
  });

  // Store mapping for callback resolution (includes tool + requiredApprovals for progress updates)
  if (messageId) {
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    try {
      const mapping: ApprovalMapping = { taskId, approvalId, chatId, messageId, tool, requiredApprovals };
      await redis.set(
        `dat:telegram:approval:${shortId}`,
        JSON.stringify(mapping),
        'EX', APPROVAL_REDIS_TTL,
      );
    } finally {
      await redis.quit();
    }
  }
}

/**
 * Handle a Telegram callback query (inline keyboard button press).
 * Resolves short ID → full IDs, calls dat-agent approval endpoint,
 * then updates the approval message.
 */
export async function handleCallbackQuery(callbackQuery: any): Promise<void> {
  const callbackQueryId = callbackQuery.id;
  const data = callbackQuery.data as string;
  const chatId = callbackQuery.message?.chat?.id;
  const approvalMessageId = callbackQuery.message?.message_id;

  if (!data || !chatId) {
    await answerCallbackQuery(callbackQueryId, 'Invalid callback');
    return;
  }

  // Parse callback data: "approve:shortId" or "reject:shortId"
  const parts = data.split(':');
  if (parts.length !== 2 || !['approve', 'reject'].includes(parts[0])) {
    await answerCallbackQuery(callbackQueryId, 'Invalid action');
    return;
  }

  const action = parts[0];
  const shortId = parts[1];
  const status = action === 'approve' ? 'approved' : 'rejected';

  // Answer callback immediately to remove loading spinner
  await answerCallbackQuery(callbackQueryId);

  // Look up full IDs from Redis
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const raw = await redis.get(`dat:telegram:approval:${shortId}`);
    if (!raw) {
      // Expired or already processed — edit message if possible
      if (approvalMessageId) {
        await editMessage(chatId, approvalMessageId, '⚠️ Approval expired or already resolved');
      }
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
        logger.warn('Approval response failed', {
          status: response.status,
          error: errorBody?.error,
          shortId,
        });

        // 400 = already voted or already resolved
        if (response.status === 400 && approvalMessageId) {
          const errMsg = errorBody?.error || '';
          if (errMsg.toLowerCase().includes('already voted')) {
            await answerCallbackQuery(callbackQueryId, 'You already voted');
          } else {
            await editMessage(chatId, approvalMessageId, '⚠️ Approval already resolved');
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

      if (approvalMessageId) {
        if (resolved) {
          // Fully resolved — remove buttons, show final status
          const resultText = finalStatus === 'approved'
            ? `✅ *Approved* (${approvalCount}/${requiredApprovals}) — executing tool...`
            : `❌ *Denied* — agent will try a different approach`;
          await editMessage(chatId, approvalMessageId, resultText, { parse_mode: 'Markdown' });
          // Clean up Redis mapping on resolution
          await redis.del(`dat:telegram:approval:${shortId}`);
        } else {
          // Partial vote — update text with progress, keep buttons for other voters
          const progressDots = '●'.repeat(approvalCount) + '○'.repeat(requiredApprovals - approvalCount);
          const toolName = mapping.tool || 'tool';
          const progressText = [
            `⚠️ *Approval In Progress*`,
            ``,
            `Tool: \`${toolName}\``,
            `Progress: ${progressDots} (${approvalCount}/${requiredApprovals})`,
            ``,
            `_Vote recorded. Waiting for more approvals..._`,
          ].join('\n');

          const replyMarkup = {
            inline_keyboard: [[
              { text: '✅ Approve', callback_data: `approve:${shortId}` },
              { text: '❌ Deny', callback_data: `reject:${shortId}` },
            ]],
          };
          await editMessage(chatId, approvalMessageId, progressText, {
            parse_mode: 'Markdown',
            reply_markup: replyMarkup,
          });
        }
      }

      logger.info('Telegram approval processed', { shortId, status, resolved, approvalCount, requiredApprovals, taskId: mapping.taskId });
    } catch (err) {
      logger.error('Failed to call approval endpoint', { error: (err as Error).message, shortId });
    }
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Identity Mapping (Redis)
// ============================================================================

/**
 * Register a Telegram user → DAT agent mapping.
 * Stores bidirectional mapping for reverse lookups.
 */
export async function registerMapping(
  telegramId: string,
  agentDid: string,
  organizationDid: string,
  chatId: number,
): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const mapping: TelegramMapping = { agentDid, organizationDid, chatId };
    await redis.set(`dat:telegram:mapping:${telegramId}`, JSON.stringify(mapping));
    await redis.set(`dat:telegram:reverse:${agentDid}`, telegramId);
    logger.info('Registered Telegram mapping', { telegramId, agentDid });
  } finally {
    await redis.quit();
  }
}

/**
 * Resolve a Telegram user ID to a DAT agent mapping.
 */
export async function resolveMapping(telegramId: string): Promise<TelegramMapping | null> {
  let redis;
  try {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    const raw = await redis.get(`dat:telegram:mapping:${telegramId}`);
    if (!raw) return null;
    return JSON.parse(raw) as TelegramMapping;
  } catch (error) {
    logger.debug('Redis lookup failed for Telegram user', {
      telegramId,
      error: (error as Error).message,
    });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Remove a Telegram user → DAT agent mapping.
 */
export async function removeMapping(telegramId: string): Promise<boolean> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const raw = await redis.get(`dat:telegram:mapping:${telegramId}`);
    if (!raw) return false;

    const mapping = JSON.parse(raw) as TelegramMapping;
    await redis.del(`dat:telegram:mapping:${telegramId}`);
    await redis.del(`dat:telegram:reverse:${mapping.agentDid}`);
    logger.info('Removed Telegram mapping', { telegramId });
    return true;
  } finally {
    await redis.quit();
  }
}

/**
 * List all Telegram → DAT agent mappings.
 */
export async function listMappings(): Promise<Array<{ telegramId: string; mapping: TelegramMapping }>> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const mappings: Array<{ telegramId: string; mapping: TelegramMapping }> = [];
    let cursor = '0';

    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'dat:telegram:mapping:*', 'COUNT', 100);
      cursor = nextCursor;

      for (const key of keys) {
        const telegramId = key.replace('dat:telegram:mapping:', '');
        const raw = await redis.get(key);
        if (raw) {
          mappings.push({ telegramId, mapping: JSON.parse(raw) });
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
 * Returns the rewritten goal, or null if not an email-alert reply.
 */
export async function resolveEmailAlertGoal(
  text: string,
  chatId: number,
): Promise<string | null> {
  // Match "read it", "read them", "read my email", "read emails", "check email" etc.
  const readPattern = /^(read\s*(it|them|my\s*(emails?|inbox|messages?))?|check\s*(my\s*)?(emails?|inbox|messages?))[\s.!?]*$/i;
  if (!readPattern.test(text.trim())) {
    return null;
  }

  // Look up stored email alert context
  let redis;
  try {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    const raw = await redis.get(`dat:telegram:email_alert:${chatId}`);
    if (!raw) {
      // No recent email alert — let the original text pass through
      return null;
    }

    const context = JSON.parse(raw) as { provider: string; preview: string; timestamp: number };

    // Build a specific goal the agent can act on
    return `Read my latest unread emails from my ${context.provider} inbox using the email tools (list_messages or read_message). Summarize each email briefly — include sender, subject, and a 1-2 sentence summary of the content. Provider: ${context.provider}.`;
  } catch (err) {
    logger.debug('Failed to resolve email alert goal', { chatId, error: (err as Error).message });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Task Creation + Result Delivery
// ============================================================================

/**
 * Create a DAT agent task and deliver the result back to Telegram.
 * Phase 2: Streams step updates via editMessageText, renders HITL approval
 * keyboards inline.
 */
export async function createTaskAndDeliver(
  chatId: number,
  goal: string,
  organizationDid: string,
  statusMessageId: number | null,
): Promise<{ taskId: string } | null> {
  // Trim goal text to prevent previous task outputs from leaking as the new goal.
  // Conversation memory handles follow-up context — goal should be the user's actual message.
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
        createdBy: '__telegram__',
        metadata: {
          organizationDid,
          source: 'telegram',
          chatId,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'unknown error');
      logger.error('Failed to create agent task', { status: response.status, error: errorBody });
      await sendMessage(chatId, 'Sorry, the agent service is unavailable right now. Please try again later.');
      return null;
    }

    const result = await response.json() as { success: boolean; data: { id: string } };
    taskId = result.data.id;
  } catch (err) {
    logger.error('Failed to create agent task', { error: (err as Error).message });
    await sendMessage(chatId, 'Sorry, the agent service is unavailable right now. Please try again later.');
    return null;
  }

  // Subscribe to task stream for result delivery + streaming
  subscribeToTaskResult(taskId, chatId, statusMessageId);

  return { taskId };
}

/**
 * Subscribe to a task's Redis Pub/Sub stream and deliver updates to Telegram.
 * Phase 2: Streams step updates, renders approval keyboards, delivers results.
 */
function subscribeToTaskResult(
  taskId: string,
  chatId: number,
  statusMessageId: number | null,
): void {
  const subscriber = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  const channel = `dat:agent:stream:${taskId}`;
  let cleaned = false;

  // Create stream buffer if we have a message to edit
  const buffer = statusMessageId ? new StreamBuffer(chatId, statusMessageId) : null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timeoutHandle);
    if (buffer) buffer.cancelTimer();
    try { subscriber.unsubscribe(channel); } catch { /* ignore */ }
    try { subscriber.disconnect(); } catch { /* ignore */ }
  };

  // Timeout: send message and clean up after 5 minutes
  const timeoutHandle = setTimeout(async () => {
    if (cleaned) return;
    logger.warn(`Telegram task delivery timed out`, { taskId, chatId });
    await sendMessage(
      chatId,
      `Your task is taking longer than expected. You can check the status on the dashboard.\n\nTask ID: \`${taskId}\``,
      { parse_mode: 'Markdown' },
    );
    cleanup();
  }, RESULT_TIMEOUT_MS);

  subscriber.on('error', (err: Error) => {
    logger.warn('Telegram task subscriber error', { taskId, error: err.message });
  });

  subscriber.subscribe(channel, (err: Error | null) => {
    if (err) {
      logger.error('Failed to subscribe to task stream', { taskId, error: err.message });
      cleanup();
    }
  });

  subscriber.on('message', async (ch: string, message: string) => {
    if (ch !== channel || cleaned) return;

    try {
      const event = JSON.parse(message);

      // Step event — stream to Telegram via buffer
      if (event.type === 'step' && buffer) {
        buffer.addStep(event.step);
        return;
      }

      // Task completed successfully
      if (event.type === 'complete' && event.status === 'completed' && event.result) {
        if (buffer) {
          await buffer.complete(event.result);
        } else {
          await sendMessage(chatId, safeFormat(event.result, formatForTelegram), { parse_mode: 'HTML' });
        }
        cleanup();
        return;
      }

      // Task failed or cancelled
      if (event.type === 'complete' && (event.status === 'failed' || event.status === 'cancelled')) {
        const errorMsg = event.error || `Task ${event.status}.`;
        if (buffer) {
          await buffer.fail(errorMsg, event.status);
        } else {
          await sendMessage(chatId, safeFormat(`Sorry, the task ${event.status}.\n\n${errorMsg}`, formatForTelegram), { parse_mode: 'HTML' });
        }
        cleanup();
        return;
      }

      // Approval requested — send inline keyboard
      if (event.type === 'approval_requested') {
        await sendApprovalMessage(chatId, event);
        return;
      }

      // Approval resolved — update approval message (for timeout/dashboard approvals)
      if (event.type === 'approval_resolved') {
        const shortId = event.approvalId?.slice(0, 8);
        if (shortId) {
          const lookupRedis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
          try {
            const raw = await lookupRedis.get(`dat:telegram:approval:${shortId}`);
            if (raw) {
              const mapping = JSON.parse(raw) as ApprovalMapping;
              const statusText = event.status === 'approved'
                ? '✅ *Approved* — executing tool...'
                : event.respondedBy === '__timeout__'
                  ? '⏱ *Timed out* — approval window expired'
                  : '❌ *Denied* — agent will try a different approach';
              await editMessage(mapping.chatId, mapping.messageId, statusText, { parse_mode: 'Markdown' });
              await lookupRedis.del(`dat:telegram:approval:${shortId}`);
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
 * Clear conversation memory for a Telegram chatId.
 */
export async function clearTelegramConversationMemory(chatId: number): Promise<boolean> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const deleted = await redis.del(`dat:agent:memory:telegram:${chatId}`);
    logger.info('Cleared Telegram conversation memory', { chatId, deleted });
    return deleted > 0;
  } catch (err) {
    logger.error('Failed to clear Telegram conversation memory', { error: (err as Error).message });
    return false;
  } finally {
    await redis.quit();
  }
}
