// ============================================================================
// Slack Service
// Redis identity mappings, Slack Web API calls, result delivery
// Buffered step streaming via threads, Block Kit HITL approval buttons
// ============================================================================

import { logger } from '../index';
import { WebClient } from '@slack/web-api';
import { formatForSlack, safeFormat } from './messageFormatter';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://dat-agent-service:3018';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// Initialize Slack Web API client (handles rate limiting + retries)
const slackClient = SLACK_BOT_TOKEN ? new WebClient(SLACK_BOT_TOKEN) : null;

const RESULT_TIMEOUT_MS = 5 * 60 * 1000;       // 5 minutes
const SLACK_MAX_TEXT_LENGTH = 3000;              // Slack section block text limit
const STREAM_FLUSH_INTERVAL_MS = 2500;          // 2.5s buffer between updates
const APPROVAL_REDIS_TTL = 1200;                // 20 minutes
const MAX_VISIBLE_STEPS = 10;
const THOUGHT_MAX_LENGTH = 80;
const CLEAR_DELETE_DELAY_MS = 200;              // Delay between chat.delete calls (rate limit safety)
const CLEAR_HISTORY_LIMIT = 200;                // Max messages to fetch for clearing

// Cached bot user ID (populated on first clear request)
let cachedBotUserId: string | null = null;

// ============================================================================
// Types
// ============================================================================

interface SlackMapping {
  agentDid: string;
  organizationDid: string;
  channelId: string;    // Channel where user last interacted
  teamId: string;       // Slack workspace ID
}

interface SlackApprovalMapping {
  taskId: string;
  approvalId: string;
  channelId: string;
  threadTs: string;     // Thread parent timestamp
  messageTs: string;    // Approval message timestamp (for updating)
  tool?: string;
  requiredApprovals?: number;
}

interface StepInfo {
  iteration: number;
  thought?: string;
  tool?: string;
  isComplete: boolean;
}

interface SendMessageOptions {
  threadTs?: string;
  blocks?: any[];
  mrkdwn?: boolean;
}

interface UpdateMessageOptions {
  blocks?: any[];
}

// ============================================================================
// Slack API Helpers
// ============================================================================

/**
 * Send a message to a Slack channel or thread.
 * Returns the message timestamp (ts) on success, or null on failure.
 */
export async function sendMessage(
  channelId: string,
  text: string,
  options?: SendMessageOptions,
): Promise<string | null> {
  if (!slackClient) {
    logger.warn('Slack client not configured — cannot send message');
    return null;
  }

  try {
    // Truncate text to Slack's section block limit
    const truncatedText = text.length > SLACK_MAX_TEXT_LENGTH
      ? text.slice(0, SLACK_MAX_TEXT_LENGTH - 20) + '\n\n_(Result truncated)_'
      : text;

    const result = await slackClient.chat.postMessage({
      channel: channelId,
      text: truncatedText,
      blocks: options?.blocks,
      thread_ts: options?.threadTs,
      mrkdwn: options?.mrkdwn !== false, // Default to true
    });

    return result.ts || null;
  } catch (err) {
    logger.error('Failed to send Slack message', {
      channelId,
      error: (err as Error).message,
    });
    return null;
  }
}

/**
 * Update an existing Slack message (edit in place).
 * Non-fatal — returns boolean. Used for streaming step updates.
 */
async function updateMessage(
  channelId: string,
  messageTs: string,
  text: string,
  options?: UpdateMessageOptions,
): Promise<boolean> {
  if (!slackClient) return false;

  try {
    await slackClient.chat.update({
      channel: channelId,
      ts: messageTs,
      text,
      blocks: options?.blocks,
    });
    return true;
  } catch (err) {
    const errMsg = (err as Error).message || '';
    // Ignore "message_not_found" (deleted) and "cant_update_message" (too old)
    if (!errMsg.includes('message_not_found') && !errMsg.includes('cant_update_message')) {
      logger.debug('Failed to update Slack message', { channelId, messageTs, error: errMsg });
    }
    return false;
  }
}

// ============================================================================
// SlackStreamBuffer — Buffered step streaming via thread message updates
// ============================================================================

/**
 * Accumulates ReAct step events and flushes to Slack every 2.5s
 * via chat.update on the status message. Final result is sent
 * as a new thread reply with full mrkdwn formatting.
 */
class SlackStreamBuffer {
  private channelId: string;
  private statusMessageTs: string;        // "Working on it..." message (to update)
  private threadTs: string | undefined;   // Thread parent timestamp (undefined for DMs)
  private steps: StepInfo[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private lastText: string = '';
  private completed: boolean = false;

  constructor(channelId: string, statusMessageTs: string, threadTs: string) {
    this.channelId = channelId;
    this.statusMessageTs = statusMessageTs;
    this.threadTs = threadTs || undefined;  // Empty string → undefined (no threading for DMs)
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
    await updateMessage(this.channelId, this.statusMessageTs, text);
  }

  /**
   * Format steps into compact streaming display (plain text for reliability).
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
   * Task completed. Update status message and send result as thread reply.
   */
  async complete(result: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;
    this.cancelTimer();

    if (this.threadTs) {
      // Channel: update status message + send result as thread reply
      const totalSteps = this.steps.length;
      const completionText = totalSteps > 0
        ? `✅ Completed in ${totalSteps} step${totalSteps > 1 ? 's' : ''}.`
        : '✅ Completed.';
      await updateMessage(this.channelId, this.statusMessageTs, completionText);
      await sendMessage(this.channelId, safeFormat(result, formatForSlack), { threadTs: this.threadTs, mrkdwn: true });
    } else {
      // DM: replace "Working on it..." with the result directly
      await updateMessage(this.channelId, this.statusMessageTs, safeFormat(result, formatForSlack));
    }
  }

  /**
   * Task failed/cancelled. Update status message and send error as thread reply.
   */
  async fail(error: string, status: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;
    this.cancelTimer();

    const errorMsg = `Sorry, the task ${status}.\n\n${error}`;

    if (this.threadTs) {
      // Channel: update status + send error in thread
      const totalSteps = this.steps.length;
      const failText = totalSteps > 0
        ? `❌ Task ${status} after ${totalSteps} step${totalSteps > 1 ? 's' : ''}.`
        : `❌ Task ${status}.`;
      await updateMessage(this.channelId, this.statusMessageTs, failText);
      await sendMessage(this.channelId, safeFormat(errorMsg, formatForSlack), { threadTs: this.threadTs, mrkdwn: true });
    } else {
      // DM: replace "Working on it..." with the error directly
      await updateMessage(this.channelId, this.statusMessageTs, safeFormat(errorMsg, formatForSlack));
    }
  }

  cancelTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

// ============================================================================
// HITL Approval — Block Kit Interactive Buttons
// ============================================================================

// ============================================================================
// Tool-Aware Block Kit Approval Rendering
// ============================================================================

/**
 * Build Block Kit blocks for an approval request.
 * Dispatches to tool-specific renderers for richer display.
 */
function buildApprovalBlocks(
  tool: string,
  args: any,
  riskLevel: string,
  riskEmoji: string,
  reason: string,
  trustScore: number | undefined,
  sandboxLevel: string | undefined,
  shortId: string,
  requiredApprovals: number = 1,
  requiredRoles: string[] = [],
): any[] {
  // Trust/sandbox metadata line (if available from enriched event)
  let trustLine = (trustScore !== undefined && sandboxLevel)
    ? `*Trust:* ${trustScore.toFixed(1)} · *Sandbox:* ${sandboxLevel}`
    : '';
  // Append multi-sig info
  if (requiredApprovals > 1) {
    trustLine += (trustLine ? '\n' : '') + `*Approvals needed:* ${requiredApprovals}`;
  }
  // Append required roles
  if (requiredRoles.length > 0) {
    trustLine += (trustLine ? '\n' : '') + `*Required roles:* ${requiredRoles.map(r => `\`${r}\``).join(', ')}`;
  }

  // Dispatch to tool-specific renderer
  const toolName = tool.split('/').pop() || tool;
  let contentBlocks: any[];

  switch (toolName) {
    case 'build_skill':
      contentBlocks = renderBuildSkillApproval(args, riskEmoji, riskLevel, trustLine);
      break;
    case 'send_email':
    case 'send_message':
    case 'send_formatted_email':
      contentBlocks = renderEmailApproval(tool, args, riskEmoji, riskLevel, trustLine);
      break;
    case 'delegate_task':
    case 'delegate_with_agreement':
      contentBlocks = renderDelegationApproval(tool, args, riskEmoji, riskLevel, trustLine);
      break;
    default:
      contentBlocks = renderGenericApproval(tool, args, riskEmoji, riskLevel, reason, trustLine);
      break;
  }

  // Append approve/deny buttons
  contentBlocks.push({
    type: 'actions',
    block_id: `approval_${shortId}`,
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: '✅ Approve', emoji: true },
        action_id: 'dat_approve',
        value: shortId,
        style: 'primary',
      },
      {
        type: 'button',
        text: { type: 'plain_text', text: '❌ Deny', emoji: true },
        action_id: 'dat_deny',
        value: shortId,
        style: 'danger',
      },
    ],
  });

  return contentBlocks;
}

/**
 * Render approval blocks for build_skill — shows full pipeline with code blocks.
 */
function renderBuildSkillApproval(args: any, riskEmoji: string, riskLevel: string, trustLine: string): any[] {
  const blocks: any[] = [];
  // build_skill nests skill metadata under args.definition — fallback to args for backward compat
  const def = args?.definition || args;
  const name = def?.name || def?.displayName || 'unnamed_skill';
  const description = def?.description || 'No description';
  const steps = def?.steps || [];

  // Header
  blocks.push({
    type: 'header',
    text: { type: 'plain_text', text: '🔧 Skill Builder — Approval Required', emoji: true },
  });

  // Skill summary
  const summaryLines = [
    `*Skill:* \`${name}\``,
    `*Description:* ${description.slice(0, 200)}`,
    `*Pipeline:* ${steps.length} step${steps.length !== 1 ? 's' : ''}`,
    `*Risk:* ${riskEmoji} ${riskLevel}`,
    trustLine,
  ].filter(Boolean);

  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: summaryLines.join('\n') },
  });

  blocks.push({ type: 'divider' });

  // Render each pipeline step (max 8 steps to stay within Block Kit limits)
  const visibleSteps = steps.slice(0, 8);
  for (let i = 0; i < visibleSteps.length; i++) {
    const step = visibleSteps[i];
    const stepType = step.type || 'unknown';
    const stepEmoji = getStepEmoji(stepType);

    let stepDetail = `${stepEmoji} *Step ${i + 1}:* \`${stepType}\``;

    // Add type-specific details
    if (stepType === 'web_search' && step.query) {
      stepDetail += `\n_Query:_ "${step.query.slice(0, 100)}"`;
    } else if (stepType === 'fetch_url' && step.url) {
      stepDetail += `\n_URL:_ \`${step.url.slice(0, 150)}\``;
    } else if (stepType === 'extract' && step.pattern) {
      stepDetail += `\n_Regex:_ \`${step.pattern.slice(0, 100)}\``;
    } else if ((stepType === 'transform' || stepType === 'filter') && step.code) {
      // Show the actual code (critical for review)
      const code = step.code.slice(0, 300);
      stepDetail += `\n\`\`\`${code}\`\`\``;
    } else if (stepType === 'format' && step.template) {
      stepDetail += `\n_Template:_ \`${step.template.slice(0, 100)}\``;
    } else if (stepType === 'email') {
      const to = step.to || 'not specified';
      stepDetail += `\n_To:_ ${to}`;
      if (step.subject) stepDetail += ` · _Subject:_ ${step.subject.slice(0, 80)}`;
    }

    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: stepDetail },
    });
  }

  if (steps.length > 8) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `_... and ${steps.length - 8} more step(s)_` }],
    });
  }

  blocks.push({ type: 'divider' });

  // Security context
  blocks.push({
    type: 'context',
    elements: [{
      type: 'mrkdwn',
      text: '🛡️ Skill runs in QuickJS WASM sandbox (no filesystem/network access) · Validated against 49 reserved names + SSRF blocklist',
    }],
  });

  return blocks;
}

/**
 * Render approval blocks for email tools — shows recipient, subject, body preview.
 */
function renderEmailApproval(tool: string, args: any, riskEmoji: string, riskLevel: string, trustLine: string): any[] {
  const blocks: any[] = [];
  const to = args?.to || args?.recipient || 'not specified';
  const subject = args?.subject || 'No subject';
  const body = args?.body || args?.message || args?.content || '';

  blocks.push({
    type: 'header',
    text: { type: 'plain_text', text: '📧 Email — Approval Required', emoji: true },
  });

  const emailLines = [
    `*To:* ${Array.isArray(to) ? to.join(', ') : to}`,
    `*Subject:* ${subject.slice(0, 150)}`,
    `*Risk:* ${riskEmoji} ${riskLevel}`,
    trustLine,
  ].filter(Boolean);

  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: emailLines.join('\n') },
  });

  if (body) {
    const preview = body.slice(0, 500);
    blocks.push({ type: 'divider' });
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Body preview:*\n${preview}${body.length > 500 ? '\n_... (truncated)_' : ''}` },
    });
  }

  return blocks;
}

/**
 * Render approval blocks for delegation tools — shows delegatee, task, effective trust.
 */
function renderDelegationApproval(tool: string, args: any, riskEmoji: string, riskLevel: string, trustLine: string): any[] {
  const blocks: any[] = [];
  const delegateeDid = args?.agentDid || args?.delegateeDid || 'unknown';
  const goal = args?.goal || args?.task || 'No description';

  blocks.push({
    type: 'header',
    text: { type: 'plain_text', text: '🤝 Delegation — Approval Required', emoji: true },
  });

  const delegationLines = [
    `*Delegating to:* \`${delegateeDid.slice(0, 60)}\``,
    `*Task:* ${goal.slice(0, 200)}`,
    `*Risk:* ${riskEmoji} ${riskLevel}`,
    trustLine,
  ].filter(Boolean);

  blocks.push({
    type: 'section',
    text: { type: 'mrkdwn', text: delegationLines.join('\n') },
  });

  return blocks;
}

/**
 * Render generic approval blocks (fallback for unrecognized tools).
 */
function renderGenericApproval(tool: string, args: any, riskEmoji: string, riskLevel: string, reason: string, trustLine: string): any[] {
  // Format arguments (compact, max 300 chars)
  let argsDisplay = '';
  if (args && Object.keys(args).length > 0) {
    const argsStr = JSON.stringify(args, null, 2);
    argsDisplay = argsStr.length > 300
      ? argsStr.slice(0, 300) + '...'
      : argsStr;
  }

  const descriptionText = [
    `*🔐 Approval Required*`,
    ``,
    `*Tool:* \`${tool}\``,
    `*Risk:* ${riskEmoji} ${riskLevel}`,
    trustLine,
    ``,
    `_${reason}_`,
    argsDisplay ? `\n*Arguments:*\n\`\`\`${argsDisplay}\`\`\`` : '',
  ].filter(Boolean).join('\n');

  return [{
    type: 'section',
    text: { type: 'mrkdwn', text: descriptionText },
  }];
}

/**
 * Get an emoji for a skill pipeline step type.
 */
function getStepEmoji(stepType: string): string {
  switch (stepType) {
    case 'web_search': return '🔍';
    case 'fetch_url': return '🌐';
    case 'extract': return '📋';
    case 'transform': return '⚙️';
    case 'filter': return '🔽';
    case 'format': return '📝';
    case 'email': return '📧';
    default: return '▫️';
  }
}

/**
 * Send an approval request message with Block Kit buttons in a thread.
 * Tool-aware rendering: build_skill shows pipeline code, send_email shows preview, etc.
 * Stores a Redis mapping for callback resolution (short ID → full IDs).
 */
async function sendApprovalMessage(
  channelId: string,
  threadTs: string | undefined,
  event: any,
): Promise<void> {
  const { approvalId, taskId, tool, riskLevel, reason, args, trustScore, sandboxLevel } = event;
  const requiredApprovals = event.requiredApprovals || 1;
  const requiredRoles: string[] = event.requiredRoles || [];
  const shortId = approvalId.slice(0, 8);

  const riskEmoji = riskLevel === 'critical' ? '🔴' : riskLevel === 'high' ? '🟠' : '🟡';

  // Build tool-aware Block Kit blocks (with multi-sig info + required roles)
  const blocks: any[] = buildApprovalBlocks(tool, args, riskLevel, riskEmoji, reason, trustScore, sandboxLevel, shortId, requiredApprovals, requiredRoles);

  const messageTs = await sendMessage(channelId, 'Approval required', {
    threadTs,
    blocks,
  });

  // Store mapping for callback resolution (includes tool + requiredApprovals for progress updates)
  if (messageTs) {
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    try {
      const mapping: SlackApprovalMapping = { taskId, approvalId, channelId, threadTs, messageTs, tool, requiredApprovals };
      await redis.set(
        `dat:slack:approval:${shortId}`,
        JSON.stringify(mapping),
        'EX', APPROVAL_REDIS_TTL,
      );
    } finally {
      await redis.quit();
    }
  }
}

/**
 * Handle a Slack block action (interactive button press).
 * Resolves short ID → full IDs, calls dat-agent approval endpoint,
 * then updates the approval message to remove buttons and show status.
 */
export async function handleBlockAction(payload: any): Promise<void> {
  const action = payload.actions?.[0];
  if (!action) return;

  const actionId = action.action_id;      // 'dat_approve' or 'dat_deny'
  const shortId = action.value;
  const channelId = payload.channel?.id;

  if (!actionId || !shortId || !channelId) {
    logger.warn('Invalid Slack block action payload');
    return;
  }

  // Map action_id to approval status
  let status: string;
  if (actionId === 'dat_approve') {
    status = 'approved';
  } else if (actionId === 'dat_deny') {
    status = 'rejected';
  } else {
    return; // Ignore unknown actions
  }

  // Look up full IDs from Redis
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const raw = await redis.get(`dat:slack:approval:${shortId}`);
    if (!raw) {
      // Expired or already processed — update message
      const msgTs = payload.message?.ts;
      if (msgTs) {
        await updateMessage(channelId, msgTs, '⚠️ Approval expired or already resolved');
      }
      return;
    }

    const mapping = JSON.parse(raw) as SlackApprovalMapping;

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
        logger.warn('Slack approval response failed', {
          status: response.status,
          error: errorBody?.error,
          shortId,
        });

        // 400 = already voted or already resolved
        if (response.status === 400) {
          const errMsg = errorBody?.error || '';
          if (errMsg.toLowerCase().includes('already voted')) {
            // Don't remove buttons — other voters may still need them
            logger.info('Slack user already voted', { shortId });
          } else {
            await updateMessage(channelId, mapping.messageTs, '⚠️ Approval already resolved');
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
        // Fully resolved — remove buttons, show final status
        const resultText = finalStatus === 'approved'
          ? `✅ *Approved* (${approvalCount}/${requiredApprovals}) — executing tool...`
          : '❌ *Denied* — agent will try a different approach';

        const updatedBlocks = [
          { type: 'section', text: { type: 'mrkdwn', text: resultText } },
        ];
        await updateMessage(channelId, mapping.messageTs, resultText, { blocks: updatedBlocks });

        // Clean up Redis mapping on resolution
        await redis.del(`dat:slack:approval:${shortId}`);
      } else {
        // Partial vote — update text with progress, keep buttons for other voters
        const progressDots = '●'.repeat(approvalCount) + '○'.repeat(requiredApprovals - approvalCount);
        const toolName = mapping.tool || 'tool';
        const progressText = `⚠️ *Approval In Progress* — \`${toolName}\`\n${progressDots} (${approvalCount}/${requiredApprovals})\n_Vote recorded. Waiting for more approvals..._`;

        const updatedBlocks = [
          { type: 'section', text: { type: 'mrkdwn', text: progressText } },
          {
            type: 'actions',
            block_id: `approval_${shortId}`,
            elements: [
              {
                type: 'button',
                text: { type: 'plain_text', text: '✅ Approve', emoji: true },
                action_id: 'dat_approve',
                value: shortId,
                style: 'primary' as const,
              },
              {
                type: 'button',
                text: { type: 'plain_text', text: '❌ Deny', emoji: true },
                action_id: 'dat_deny',
                value: shortId,
                style: 'danger' as const,
              },
            ],
          },
        ];
        await updateMessage(channelId, mapping.messageTs, progressText, { blocks: updatedBlocks });
      }

      logger.info('Slack approval processed', { shortId, status, resolved, approvalCount, requiredApprovals, taskId: mapping.taskId });
    } catch (err) {
      logger.error('Failed to call approval endpoint', { error: (err as Error).message, shortId });
    }
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Clear Bot Messages + Conversation Memory
// ============================================================================

/**
 * Get the bot's own Slack user ID (cached after first call).
 * Used to identify which messages in a channel belong to the bot.
 */
async function getBotUserId(): Promise<string | null> {
  if (cachedBotUserId) return cachedBotUserId;
  if (!slackClient) return null;

  try {
    const result = await slackClient.auth.test();
    cachedBotUserId = result.user_id || null;
    return cachedBotUserId;
  } catch (err) {
    logger.error('Failed to get bot user ID via auth.test', { error: (err as Error).message });
    return null;
  }
}

/**
 * Delete all bot messages from a channel/DM.
 * Fetches recent message history, filters for bot's own messages,
 * and deletes them with a rate-limit-safe delay between calls.
 */
export async function clearBotMessages(channelId: string): Promise<{ deleted: number; failed: number }> {
  if (!slackClient) {
    logger.warn('Slack client not configured — cannot clear messages');
    return { deleted: 0, failed: 0 };
  }

  const botUserId = await getBotUserId();
  if (!botUserId) {
    logger.error('Cannot clear messages: unable to determine bot user ID');
    return { deleted: 0, failed: 0 };
  }

  let deleted = 0;
  let failed = 0;

  try {
    // Fetch recent messages from the channel
    const history = await slackClient.conversations.history({
      channel: channelId,
      limit: CLEAR_HISTORY_LIMIT,
    });

    if (!history.messages || history.messages.length === 0) {
      return { deleted: 0, failed: 0 };
    }

    // Filter for messages sent by the bot
    const botMessages = history.messages.filter(
      (msg: any) => msg.user === botUserId && !msg.subtype,
    );

    logger.info('Clearing bot messages from Slack channel', {
      channelId,
      totalMessages: history.messages.length,
      botMessages: botMessages.length,
    });

    // Delete each bot message with a delay to respect rate limits
    for (const msg of botMessages) {
      if (!msg.ts) continue;

      try {
        await slackClient.chat.delete({
          channel: channelId,
          ts: msg.ts,
        });
        deleted++;
      } catch (err) {
        const errMsg = (err as Error).message || '';
        // Ignore already-deleted or too-old messages
        if (!errMsg.includes('message_not_found')) {
          logger.debug('Failed to delete Slack message', { channelId, ts: msg.ts, error: errMsg });
          failed++;
        }
      }

      // Rate limit safety: 200ms delay between deletes
      if (deleted + failed < botMessages.length) {
        await new Promise(resolve => setTimeout(resolve, CLEAR_DELETE_DELAY_MS));
      }
    }

    logger.info('Bot messages cleared from Slack', { channelId, deleted, failed });
  } catch (err) {
    logger.error('Failed to clear bot messages', { channelId, error: (err as Error).message });
  }

  return { deleted, failed };
}

/**
 * Clear a Slack user's conversation memory from Redis.
 * Memory key is now per-channel: 'dat:agent:memory:slack:{channelId}'.
 * Also clears legacy key 'dat:agent:memory:user:__slack__' for backward compat.
 */
export async function clearSlackConversationMemory(channelId?: string): Promise<boolean> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    let deleted = 0;
    // Clear per-channel key
    if (channelId) {
      deleted += await redis.del(`dat:agent:memory:slack:${channelId}`);
    }
    // Also clear legacy shared key
    deleted += await redis.del('dat:agent:memory:user:__slack__');
    logger.info('Cleared Slack conversation memory', { channelId, deleted });
    return deleted > 0;
  } catch (err) {
    logger.error('Failed to clear Slack conversation memory', { error: (err as Error).message });
    return false;
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Identity Mapping (Redis)
// ============================================================================

/**
 * Register a Slack user → DAT agent mapping.
 * Stores bidirectional mapping for reverse lookups.
 */
export async function registerMapping(
  slackUserId: string,
  agentDid: string,
  organizationDid: string,
  channelId: string,
  teamId: string,
): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const mapping: SlackMapping = { agentDid, organizationDid, channelId, teamId };
    await redis.set(`dat:slack:mapping:${slackUserId}`, JSON.stringify(mapping));
    await redis.set(`dat:slack:reverse:${agentDid}`, slackUserId);
    logger.info('Registered Slack mapping', { slackUserId, agentDid, teamId });
  } finally {
    await redis.quit();
  }
}

/**
 * Resolve a Slack user ID to a DAT agent mapping.
 */
export async function resolveMapping(slackUserId: string): Promise<SlackMapping | null> {
  let redis;
  try {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    const raw = await redis.get(`dat:slack:mapping:${slackUserId}`);
    if (!raw) return null;
    return JSON.parse(raw) as SlackMapping;
  } catch (error) {
    logger.debug('Redis lookup failed for Slack user', {
      slackUserId,
      error: (error as Error).message,
    });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Remove a Slack user → DAT agent mapping.
 */
export async function removeMapping(slackUserId: string): Promise<boolean> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const raw = await redis.get(`dat:slack:mapping:${slackUserId}`);
    if (!raw) return false;

    const mapping = JSON.parse(raw) as SlackMapping;
    await redis.del(`dat:slack:mapping:${slackUserId}`);
    await redis.del(`dat:slack:reverse:${mapping.agentDid}`);
    logger.info('Removed Slack mapping', { slackUserId });
    return true;
  } finally {
    await redis.quit();
  }
}

/**
 * List all Slack → DAT agent mappings.
 */
export async function listMappings(): Promise<Array<{ slackUserId: string; mapping: SlackMapping }>> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const mappings: Array<{ slackUserId: string; mapping: SlackMapping }> = [];
    let cursor = '0';

    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'dat:slack:mapping:*', 'COUNT', 100);
      cursor = nextCursor;

      for (const key of keys) {
        const slackUserId = key.replace('dat:slack:mapping:', '');
        const raw = await redis.get(key);
        if (raw) {
          mappings.push({ slackUserId, mapping: JSON.parse(raw) });
        }
      }
    } while (cursor !== '0');

    return mappings;
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Task Creation + Result Delivery
// ============================================================================

/**
 * Create a DAT agent task and deliver the result back to Slack thread.
 * Streams step updates via chat.update, renders HITL approval buttons.
 */
export async function createTaskAndDeliver(
  channelId: string,
  threadTs: string,
  goal: string,
  organizationDid: string,
  statusMessageTs: string | null,
): Promise<{ taskId: string } | null> {
  // Trim goal text to prevent previous task outputs from leaking as the new goal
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
        createdBy: '__slack__',
        metadata: {
          organizationDid,
          source: 'slack',
          channelId,
          threadTs,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'unknown error');
      logger.error('Failed to create agent task from Slack', { status: response.status, error: errorBody });
      await sendMessage(channelId, 'Sorry, the agent service is unavailable right now. Please try again later.', {
        threadTs,
      });
      return null;
    }

    const result = await response.json() as { success: boolean; data: { id: string } };
    taskId = result.data.id;
  } catch (err) {
    logger.error('Failed to create agent task from Slack', { error: (err as Error).message });
    await sendMessage(channelId, 'Sorry, the agent service is unavailable right now. Please try again later.', {
      threadTs,
    });
    return null;
  }

  // Subscribe to task stream for result delivery + streaming
  subscribeToTaskResult(taskId, channelId, threadTs, statusMessageTs);

  return { taskId };
}

/**
 * Subscribe to a task's Redis Pub/Sub stream and deliver updates to Slack.
 * Streams step updates, renders approval buttons, delivers final results.
 */
function subscribeToTaskResult(
  taskId: string,
  channelId: string,
  threadTs: string | undefined,
  statusMessageTs: string | null,
): void {
  const subscriber = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  const channel = `dat:agent:stream:${taskId}`;
  let cleaned = false;

  // Create stream buffer if we have a status message to edit
  const buffer = statusMessageTs
    ? new SlackStreamBuffer(channelId, statusMessageTs, threadTs)
    : null;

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
    logger.warn('Slack task delivery timed out', { taskId, channelId });
    await sendMessage(
      channelId,
      `Your task is taking longer than expected. You can check the status on the dashboard.\n\nTask ID: \`${taskId}\``,
      { threadTs, mrkdwn: true },
    );
    cleanup();
  }, RESULT_TIMEOUT_MS);

  subscriber.on('error', (err: Error) => {
    logger.warn('Slack task subscriber error', { taskId, error: err.message });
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

      // Step event — stream to Slack via buffer
      if (event.type === 'step' && buffer) {
        buffer.addStep(event.step);
        return;
      }

      // Task completed successfully
      if (event.type === 'complete' && event.status === 'completed' && event.result) {
        if (buffer) {
          await buffer.complete(event.result);
        } else {
          await sendMessage(channelId, safeFormat(event.result, formatForSlack), { threadTs, mrkdwn: true });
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
          await sendMessage(channelId, safeFormat(`Sorry, the task ${event.status}.\n\n${errorMsg}`, formatForSlack), {
            threadTs,
            mrkdwn: true,
          });
        }
        cleanup();
        return;
      }

      // Approval requested — send Block Kit buttons in thread
      if (event.type === 'approval_requested') {
        await sendApprovalMessage(channelId, threadTs, event);
        return;
      }

      // Approval resolved — update approval message (for timeout/dashboard approvals)
      if (event.type === 'approval_resolved') {
        const shortId = event.approvalId?.slice(0, 8);
        if (shortId) {
          const lookupRedis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
          try {
            const raw = await lookupRedis.get(`dat:slack:approval:${shortId}`);
            if (raw) {
              const mapping = JSON.parse(raw) as SlackApprovalMapping;
              const statusText = event.status === 'approved'
                ? '✅ *Approved* — executing tool...'
                : event.respondedBy === '__timeout__'
                  ? '⏱ *Timed out* — approval window expired'
                  : '❌ *Denied* — agent will try a different approach';
              const updatedBlocks = [
                { type: 'section', text: { type: 'mrkdwn', text: statusText } },
              ];
              await updateMessage(mapping.channelId, mapping.messageTs, statusText, { blocks: updatedBlocks });
              await lookupRedis.del(`dat:slack:approval:${shortId}`);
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
