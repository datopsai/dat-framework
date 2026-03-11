// ============================================================================
// Teams Service
// Redis identity mappings, Bot Connector REST API, result delivery
// Buffered step streaming, Adaptive Card HITL approval buttons
// ============================================================================

import { logger } from '../index';
import { formatForTeams, safeFormat } from './messageFormatter';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const TEAMS_APP_ID = process.env.TEAMS_APP_ID || '';
const TEAMS_APP_SECRET = process.env.TEAMS_APP_SECRET || '';
const TEAMS_TENANT_ID = process.env.TEAMS_TENANT_ID || '';
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://dat-agent-service:3018';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

// OAuth2 token endpoint — single-tenant uses tenant-specific URL, multi-tenant uses botframework.com
const OAUTH_TOKEN_URL = TEAMS_TENANT_ID
  ? `https://login.microsoftonline.com/${TEAMS_TENANT_ID}/oauth2/v2.0/token`
  : 'https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token';
// Scope is always api.botframework.com for Bot Connector API (both single and multi-tenant)
const OAUTH_SCOPE = 'https://api.botframework.com/.default';

const RESULT_TIMEOUT_MS = 5 * 60 * 1000;       // 5 minutes
const STREAM_FLUSH_INTERVAL_MS = 2500;           // 2.5s buffer
const APPROVAL_REDIS_TTL = 1200;                 // 20 minutes
const MAX_VISIBLE_STEPS = 10;
const THOUGHT_MAX_LENGTH = 80;
const TOKEN_CACHE_KEY = 'dat:teams:bot:token';
const TOKEN_BUFFER_SECONDS = 120;               // Refresh 2min before expiry
const TEAMS_MAX_TEXT_LENGTH = 4000;             // Practical Teams message limit

// ============================================================================
// Types
// ============================================================================

interface TeamsMapping {
  agentDid: string;
  organizationDid: string;
  conversationId: string;   // Teams conversation reference
  serviceUrl: string;       // Dynamic per Azure region
  tenantId: string;
}

interface TeamsApprovalMapping {
  taskId: string;
  approvalId: string;
  conversationId: string;
  serviceUrl: string;
  activityId: string;       // For updating the approval card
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
// OAuth2 Token Management (outbound auth for Bot Connector API)
// ============================================================================

/**
 * Get OAuth2 bearer token for outbound Bot Connector API calls.
 * Uses client_credentials grant. Token cached in Redis with TTL.
 */
async function getOutboundToken(): Promise<string | null> {
  if (!TEAMS_APP_ID || !TEAMS_APP_SECRET) {
    logger.warn('Teams app credentials not configured');
    return null;
  }

  const redis = new Redis(REDIS_URL);
  try {
    // Check cache first
    const cached = await redis.get(TOKEN_CACHE_KEY);
    if (cached) return cached;

    // Request new token via OAuth2 client_credentials
    const response = await fetch(
      OAUTH_TOKEN_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: TEAMS_APP_ID,
          client_secret: TEAMS_APP_SECRET,
          scope: OAUTH_SCOPE,
        }),
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'unable to read body');
      logger.error('Failed to get Teams OAuth token', { status: response.status, url: OAUTH_TOKEN_URL, errorBody });
      return null;
    }

    const data = await response.json() as { access_token: string; expires_in: number };
    const ttl = Math.max(data.expires_in - TOKEN_BUFFER_SECONDS, 60);

    await redis.set(TOKEN_CACHE_KEY, data.access_token, 'EX', ttl);
    logger.info('Teams OAuth token obtained', { ttl, tokenUrl: OAUTH_TOKEN_URL });
    return data.access_token;
  } catch (err) {
    logger.error('Teams OAuth token request failed', { error: (err as Error).message });
    return null;
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Bot Connector REST API Helpers
// ============================================================================

/**
 * Send a message via Bot Connector REST API.
 * Returns the activity ID on success (for later updates), or null.
 *
 * Bot Connector endpoint:
 *   POST {serviceUrl}/v3/conversations/{conversationId}/activities
 */
export async function sendMessage(
  serviceUrl: string,
  conversationId: string,
  text: string,
  replyToId?: string,
): Promise<string | null> {
  const token = await getOutboundToken();
  if (!token) return null;

  try {
    const body: any = {
      type: 'message',
      from: { id: TEAMS_APP_ID, name: 'DAT Agent' },
      text,
      textFormat: 'markdown',
    };
    if (replyToId) {
      body.replyToId = replyToId;
    }

    const url = `${serviceUrl}/v3/conversations/${conversationId}/activities`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      const wwwAuth = response.headers.get('www-authenticate') || '';
      logger.error('Failed to send Teams message', { status: response.status, conversationId: conversationId.slice(0, 20), url, errBody, wwwAuth });
      return null;
    }

    const result = await response.json() as { id: string };
    return result.id || null;
  } catch (err) {
    logger.error('Teams send message failed', { error: (err as Error).message });
    return null;
  }
}

/**
 * Update an existing Teams message (edit in place).
 * PUT {serviceUrl}/v3/conversations/{conversationId}/activities/{activityId}
 */
async function updateMessage(
  serviceUrl: string,
  conversationId: string,
  activityId: string,
  text: string,
  attachments?: any[],
): Promise<boolean> {
  const token = await getOutboundToken();
  if (!token) return false;

  try {
    const body: any = {
      type: 'message',
      from: { id: TEAMS_APP_ID, name: 'DAT Agent' },
      text,
      textFormat: 'markdown',
    };
    if (attachments) {
      body.attachments = attachments;
      body.text = ''; // Clear text when using cards
    }

    const url = `${serviceUrl}/v3/conversations/${conversationId}/activities/${activityId}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    return response.ok;
  } catch (err) {
    logger.debug('Teams update message failed', { error: (err as Error).message });
    return false;
  }
}

/**
 * Delete a Teams message.
 * DELETE {serviceUrl}/v3/conversations/{conversationId}/activities/{activityId}
 */
async function deleteMessage(
  serviceUrl: string,
  conversationId: string,
  activityId: string,
): Promise<boolean> {
  const token = await getOutboundToken();
  if (!token) return false;

  try {
    const url = `${serviceUrl}/v3/conversations/${conversationId}/activities/${activityId}`;
    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Send an Adaptive Card via Bot Connector REST API.
 */
async function sendAdaptiveCard(
  serviceUrl: string,
  conversationId: string,
  card: any,
  replyToId?: string,
): Promise<string | null> {
  const token = await getOutboundToken();
  if (!token) return null;

  try {
    const body: any = {
      type: 'message',
      from: { id: TEAMS_APP_ID, name: 'DAT Agent' },
      // text serves as fallback for clients that can't render Adaptive Cards
      text: card.fallbackText || 'Please open this message in the Teams app to interact with the card.',
      attachments: [{
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: card,
      }],
    };
    if (replyToId) {
      body.replyToId = replyToId;
    }

    const url = `${serviceUrl}/v3/conversations/${conversationId}/activities`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      logger.error('Failed to send Teams adaptive card', { status: response.status });
      return null;
    }

    // Bot Connector may return 200/201 with empty body or non-JSON response
    const text = await response.text();
    if (text) {
      try {
        const result = JSON.parse(text) as { id: string };
        return result.id || '__no_activity_id__';
      } catch {
        // Non-JSON response — card was sent but no parseable ID
        return '__no_activity_id__';
      }
    }
    // Empty response body — card was sent successfully but no activity ID returned
    return '__no_activity_id__';
  } catch (err) {
    logger.error('Teams send adaptive card failed', { error: (err as Error).message });
    return null;
  }
}

// ============================================================================
// TeamsStreamBuffer — Buffered step streaming via message updates
// ============================================================================

/**
 * Accumulates ReAct step events and flushes to Teams every 2.5s
 * via message update on the status message. Final result is sent
 * as a new message.
 */
class TeamsStreamBuffer {
  private serviceUrl: string;
  private conversationId: string;
  private statusActivityId: string;       // "Working on it..." message ID (to update)
  private steps: StepInfo[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private lastText: string = '';
  private completed: boolean = false;

  constructor(serviceUrl: string, conversationId: string, statusActivityId: string) {
    this.serviceUrl = serviceUrl;
    this.conversationId = conversationId;
    this.statusActivityId = statusActivityId;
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
    await updateMessage(this.serviceUrl, this.conversationId, this.statusActivityId, text);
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
   * Task completed. Update status message and send result as new message.
   */
  async complete(result: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;
    this.cancelTimer();

    // Delete the "Working on it..." status message — result replaces it
    await deleteMessage(this.serviceUrl, this.conversationId, this.statusActivityId);

    // Format result for Teams markdown rendering and truncate to practical limit
    const formatted = safeFormat(result, formatForTeams);
    const truncated = formatted.length > TEAMS_MAX_TEXT_LENGTH
      ? formatted.slice(0, TEAMS_MAX_TEXT_LENGTH - 20) + '\n\n_(Result truncated)_'
      : formatted;
    await sendMessage(this.serviceUrl, this.conversationId, truncated);
  }

  /**
   * Task failed/cancelled. Update status message and send error as new message.
   */
  async fail(error: string, status: string): Promise<void> {
    if (this.completed) return;
    this.completed = true;
    this.cancelTimer();

    // Delete the "Working on it..." status message — error replaces it
    await deleteMessage(this.serviceUrl, this.conversationId, this.statusActivityId);
    await sendMessage(this.serviceUrl, this.conversationId, safeFormat(`❌ Task ${status}.\n\n${error}`, formatForTeams));
  }

  cancelTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

// ============================================================================
// HITL Approval — Adaptive Card Interactive Buttons
// ============================================================================

/**
 * Build an Adaptive Card for a HITL approval request.
 * Dispatches to tool-specific renderers (same logic as Slack Block Kit).
 */
function buildApprovalCard(
  tool: string,
  args: any,
  riskLevel: string,
  reason: string,
  trustScore: number | undefined,
  sandboxLevel: string | undefined,
  shortId: string,
  requiredApprovals: number = 1,
  requiredRoles: string[] = [],
): any {
  const riskEmoji = riskLevel === 'critical' ? '🔴' : riskLevel === 'high' ? '🟠' : '🟡';
  const toolName = tool.split('/').pop() || tool;

  // Trust/sandbox metadata
  const metaItems: any[] = [];
  if (trustScore !== undefined && sandboxLevel) {
    metaItems.push({ title: 'Trust', value: `${trustScore.toFixed(1)} · ${sandboxLevel}` });
  }
  if (requiredApprovals > 1) {
    metaItems.push({ title: 'Approvals needed', value: String(requiredApprovals) });
  }
  if (requiredRoles.length > 0) {
    metaItems.push({ title: 'Required roles', value: requiredRoles.join(', ') });
  }

  // Tool-specific content
  let headerText: string;
  let bodyElements: any[];

  switch (toolName) {
    case 'build_skill':
      headerText = '🔧 Skill Builder — Approval Required';
      bodyElements = renderBuildSkillCard(args, riskEmoji, riskLevel);
      break;
    case 'send_email':
    case 'send_message':
    case 'send_formatted_email':
      headerText = '📧 Email — Approval Required';
      bodyElements = renderEmailCard(args, riskEmoji, riskLevel);
      break;
    case 'delegate_task':
    case 'delegate_with_agreement':
      headerText = '🤝 Delegation — Approval Required';
      bodyElements = renderDelegationCard(args, riskEmoji, riskLevel);
      break;
    default:
      headerText = '🔐 Approval Required';
      bodyElements = renderGenericCard(tool, args, riskEmoji, riskLevel, reason);
      break;
  }

  // Assemble Adaptive Card — $schema required for reliable rendering in Teams
  const card: any = {
    '$schema': 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.3',
    fallbackText: `Approval required for tool "${tool}". Please open this in the Teams app to approve or deny.`,
    body: [
      { type: 'TextBlock', text: headerText, weight: 'Bolder', size: 'Medium' },
      ...bodyElements,
    ],
    actions: [
      {
        type: 'Action.Submit',
        title: 'Approve',
        data: { action: 'approve', shortId },
        style: 'positive',
      },
      {
        type: 'Action.Submit',
        title: 'Deny',
        data: { action: 'deny', shortId },
        style: 'destructive',
      },
    ],
  };

  // Add metadata FactSet if any
  if (metaItems.length > 0) {
    card.body.splice(1, 0, {
      type: 'FactSet',
      facts: metaItems,
    });
  }

  return card;
}

// ============================================================================
// Tool-Specific Adaptive Card Renderers
// ============================================================================

function renderBuildSkillCard(args: any, riskEmoji: string, riskLevel: string): any[] {
  // build_skill nests skill metadata under args.definition — fallback to args for backward compat
  const def = args?.definition || args;
  const name = def?.name || def?.displayName || 'unnamed_skill';
  const description = def?.description || 'No description';
  const steps = def?.steps || [];
  const elements: any[] = [];

  elements.push({
    type: 'FactSet',
    facts: [
      { title: 'Skill', value: name },
      { title: 'Pipeline', value: `${steps.length} step${steps.length !== 1 ? 's' : ''}` },
      { title: 'Risk', value: `${riskEmoji} ${riskLevel}` },
    ],
  });

  elements.push({ type: 'TextBlock', text: description.slice(0, 200), wrap: true, isSubtle: true });

  // Show pipeline steps (max 8)
  // Note: Adaptive Cards TextBlock does NOT support backtick code formatting — use plain text
  for (let i = 0; i < Math.min(steps.length, 8); i++) {
    const step = steps[i];
    let detail = `**Step ${i + 1}:** ${step.type || 'unknown'}`;
    if (step.code) detail += `\n${step.code.slice(0, 200)}`;
    else if (step.query) detail += ` — "${step.query.slice(0, 100)}"`;
    else if (step.url) detail += ` — ${step.url.slice(0, 150)}`;
    elements.push({ type: 'TextBlock', text: detail, wrap: true, size: 'Small' });
  }

  if (steps.length > 8) {
    elements.push({ type: 'TextBlock', text: `_... and ${steps.length - 8} more step(s)_`, isSubtle: true });
  }

  return elements;
}

function renderEmailCard(args: any, riskEmoji: string, riskLevel: string): any[] {
  const to = args?.to || args?.recipient || 'not specified';
  const subject = args?.subject || 'No subject';
  const body = args?.body || args?.message || args?.content || '';

  const elements: any[] = [{
    type: 'FactSet',
    facts: [
      { title: 'To', value: Array.isArray(to) ? to.join(', ') : to },
      { title: 'Subject', value: subject.slice(0, 150) },
      { title: 'Risk', value: `${riskEmoji} ${riskLevel}` },
    ],
  }];

  if (body) {
    elements.push({
      type: 'TextBlock',
      text: `**Body preview:**\n${body.slice(0, 500)}${body.length > 500 ? '\n_(truncated)_' : ''}`,
      wrap: true,
      size: 'Small',
    });
  }

  return elements;
}

function renderDelegationCard(args: any, riskEmoji: string, riskLevel: string): any[] {
  return [{
    type: 'FactSet',
    facts: [
      { title: 'Delegating to', value: (args?.agentDid || args?.delegateeDid || 'unknown').slice(0, 60) },
      { title: 'Task', value: (args?.goal || args?.task || 'No description').slice(0, 200) },
      { title: 'Risk', value: `${riskEmoji} ${riskLevel}` },
    ],
  }];
}

function renderGenericCard(tool: string, args: any, riskEmoji: string, riskLevel: string, reason: string): any[] {
  const elements: any[] = [{
    type: 'FactSet',
    facts: [
      { title: 'Tool', value: tool },
      { title: 'Risk', value: `${riskEmoji} ${riskLevel}` },
    ],
  }];

  elements.push({ type: 'TextBlock', text: reason, wrap: true, isSubtle: true });

  if (args && Object.keys(args).length > 0) {
    const argsStr = JSON.stringify(args, null, 2).slice(0, 300);
    elements.push({
      type: 'TextBlock',
      text: `**Arguments:**\n${argsStr}`,
      wrap: true,
      size: 'Small',
    });
  }

  return elements;
}

// ============================================================================
// Approval Message + Invoke Handler
// ============================================================================

/**
 * Send an approval request as an Adaptive Card.
 * Stores Redis mapping for invoke callback resolution.
 */
async function sendApprovalMessage(
  serviceUrl: string,
  conversationId: string,
  event: any,
): Promise<void> {
  const { approvalId, taskId, tool, riskLevel, reason, args, trustScore, sandboxLevel } = event;
  const requiredApprovals = event.requiredApprovals || 1;
  const requiredRoles: string[] = event.requiredRoles || [];
  const shortId = approvalId.slice(0, 8);

  const card = buildApprovalCard(tool, args, riskLevel, reason, trustScore, sandboxLevel, shortId, requiredApprovals, requiredRoles);
  const activityId = await sendAdaptiveCard(serviceUrl, conversationId, card);

  if (activityId) {
    const redis = new Redis(REDIS_URL);
    try {
      const mapping: TeamsApprovalMapping = {
        taskId, approvalId, conversationId, serviceUrl, activityId, tool, requiredApprovals,
      };
      await redis.set(`dat:teams:approval:${shortId}`, JSON.stringify(mapping), 'EX', APPROVAL_REDIS_TTL);
    } finally {
      await redis.quit();
    }
  }
}

/**
 * Handle an invoke activity from Teams (Adaptive Card Action.Submit button press).
 *
 * CRITICAL: Teams invoke activities MUST return a synchronous response body
 * with invokeResponse. Unlike Slack (fire-and-forget), Teams waits for the
 * response and shows a loading spinner until it gets one.
 *
 * Returns the response body to send back to Teams.
 */
export async function handleInvokeActivity(activity: any): Promise<any> {
  const actionData = activity.value?.action?.data || activity.value;
  const { action, shortId } = actionData || {};

  if (!action || !shortId) {
    return { status: 200, body: { statusCode: 200, type: 'invokeResponse', value: { status: 200 } } };
  }

  const status = action === 'approve' ? 'approved' : action === 'deny' ? 'rejected' : null;
  if (!status) {
    return { status: 200, body: { statusCode: 200, type: 'invokeResponse', value: { status: 200 } } };
  }

  const redis = new Redis(REDIS_URL);
  try {
    const raw = await redis.get(`dat:teams:approval:${shortId}`);
    if (!raw) {
      // Expired — return empty invokeResponse
      return { status: 200, body: { statusCode: 200, type: 'invokeResponse', value: { status: 200 } } };
    }

    const mapping = JSON.parse(raw) as TeamsApprovalMapping;

    // Call dat-agent approval endpoint
    try {
      const response = await fetch(
        `${DAT_AGENT_URL}/api/v1/agent/tasks/${mapping.taskId}/approvals/${mapping.approvalId}/respond`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': REPUTATION_ADMIN_SECRET },
          body: JSON.stringify({ status }),
          signal: AbortSignal.timeout(10000),
        },
      );

      if (response.ok) {
        const respBody = await response.json().catch(() => ({ success: true })) as any;
        const respData = respBody?.data || {};
        const resolved = respData.resolved !== undefined ? respData.resolved : true;
        const approvalCount = respData.approvalCount || 0;
        const requiredApprovals = respData.requiredApprovals || mapping.requiredApprovals || 1;
        const finalStatus = respData.status || status;

        if (resolved) {
          // Replace card with resolved status
          const resultText = finalStatus === 'approved'
            ? `✅ Approved (${approvalCount}/${requiredApprovals}) — executing tool...`
            : '❌ Denied — agent will try a different approach';
          const resolvedCard = {
            '$schema': 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard', version: '1.3',
            body: [{ type: 'TextBlock', text: resultText, weight: 'Bolder' }],
          };
          await updateMessage(mapping.serviceUrl, mapping.conversationId, mapping.activityId, '', [{
            contentType: 'application/vnd.microsoft.card.adaptive',
            content: resolvedCard,
          }]);
          await redis.del(`dat:teams:approval:${shortId}`);
        } else {
          // Partial vote — update card with progress, keep buttons
          const progressDots = '●'.repeat(approvalCount) + '○'.repeat(requiredApprovals - approvalCount);
          const progressCard = buildApprovalCard(
            mapping.tool || 'tool', {}, 'medium',
            `Vote recorded. ${progressDots} (${approvalCount}/${requiredApprovals}) Waiting for more approvals...`,
            undefined, undefined, shortId, requiredApprovals, [],
          );
          await updateMessage(mapping.serviceUrl, mapping.conversationId, mapping.activityId, '', [{
            contentType: 'application/vnd.microsoft.card.adaptive',
            content: progressCard,
          }]);
        }

        logger.info('Teams approval processed', { shortId, status, resolved, approvalCount });
      } else if (response.status === 400) {
        // Already voted or already resolved
        logger.info('Teams approval already processed', { shortId });
      }
    } catch (err) {
      logger.error('Failed to call approval endpoint from Teams', { error: (err as Error).message, shortId });
    }
  } finally {
    await redis.quit();
  }

  // Always return invokeResponse to stop Teams loading spinner
  return { status: 200, body: { statusCode: 200, type: 'invokeResponse', value: { status: 200 } } };
}

// ============================================================================
// Card Submit Approval Handler (Action.Submit → message activity)
// ============================================================================

/**
 * Handle an Adaptive Card Action.Submit that arrives as a 'message' activity.
 * Teams sends Action.Submit data in activity.value, not as an invoke.
 * This processes the approval and sends a confirmation message.
 */
export async function handleCardSubmitApproval(
  cardData: { action: string; shortId: string },
  serviceUrl: string,
  conversationId: string,
): Promise<void> {
  const { action, shortId } = cardData;
  const status = action === 'approve' ? 'approved' : action === 'deny' ? 'rejected' : null;

  if (!status) {
    logger.warn('Unknown card submit action', { action, shortId });
    return;
  }

  logger.info('Teams card submit approval received', { shortId, action });

  const redis = new Redis(REDIS_URL);
  try {
    const raw = await redis.get(`dat:teams:approval:${shortId}`);
    if (!raw) {
      await sendMessage(serviceUrl, conversationId, '⏱ This approval has expired. Please re-run the task.');
      return;
    }

    const mapping = JSON.parse(raw) as TeamsApprovalMapping;

    try {
      const response = await fetch(
        `${DAT_AGENT_URL}/api/v1/agent/tasks/${mapping.taskId}/approvals/${mapping.approvalId}/respond`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': REPUTATION_ADMIN_SECRET },
          body: JSON.stringify({ status }),
          signal: AbortSignal.timeout(10000),
        },
      );

      if (response.ok) {
        const respBody = await response.json().catch(() => ({ success: true })) as any;
        const respData = respBody?.data || {};
        const resolved = respData.resolved !== undefined ? respData.resolved : true;
        const approvalCount = respData.approvalCount || 0;
        const requiredApprovals = respData.requiredApprovals || mapping.requiredApprovals || 1;
        const finalStatus = respData.status || status;

        if (resolved) {
          // Update the card to show resolved status
          const resultText = finalStatus === 'approved'
            ? `✅ Approved (${approvalCount}/${requiredApprovals}) — executing tool...`
            : '❌ Denied — agent will try a different approach';
          await updateMessage(mapping.serviceUrl, mapping.conversationId, mapping.activityId, resultText);
          await redis.del(`dat:teams:approval:${shortId}`);
        } else {
          // Partial vote — update with progress
          const progressDots = '●'.repeat(approvalCount) + '○'.repeat(requiredApprovals - approvalCount);
          await updateMessage(
            mapping.serviceUrl, mapping.conversationId, mapping.activityId,
            `Vote recorded. ${progressDots} (${approvalCount}/${requiredApprovals}) Waiting for more approvals...`,
          );
        }

        logger.info('Teams card submit approval processed', { shortId, status: finalStatus, resolved, approvalCount });
      } else if (response.status === 400) {
        await sendMessage(serviceUrl, conversationId, 'This approval has already been processed.');
        logger.info('Teams card submit approval already processed', { shortId });
      } else {
        const errText = await response.text().catch(() => 'unknown');
        logger.error('Teams card submit approval endpoint error', { shortId, status: response.status, errText });
        await sendMessage(serviceUrl, conversationId, 'Sorry, there was an error processing the approval. Please try again.');
      }
    } catch (err) {
      logger.error('Failed to call approval endpoint from Teams card submit', { error: (err as Error).message, shortId });
      await sendMessage(serviceUrl, conversationId, 'Sorry, there was an error processing the approval.');
    }
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Identity Mapping (Redis)
// ============================================================================

/**
 * Register a Teams user → DAT agent mapping.
 * Stores bidirectional mapping for reverse lookups.
 */
export async function registerMapping(
  teamsUserId: string,
  agentDid: string,
  organizationDid: string,
  conversationId: string,
  serviceUrl: string,
  tenantId: string,
): Promise<void> {
  const redis = new Redis(REDIS_URL);
  try {
    const mapping: TeamsMapping = { agentDid, organizationDid, conversationId, serviceUrl, tenantId };
    await redis.set(`dat:teams:mapping:${teamsUserId}`, JSON.stringify(mapping));
    await redis.set(`dat:teams:reverse:${agentDid}`, teamsUserId);
    logger.info('Registered Teams mapping', { teamsUserId, agentDid, tenantId });
  } finally {
    await redis.quit();
  }
}

/**
 * Resolve a Teams user ID to a DAT agent mapping.
 */
export async function resolveMapping(teamsUserId: string): Promise<TeamsMapping | null> {
  let redis;
  try {
    redis = new Redis(REDIS_URL);
    const raw = await redis.get(`dat:teams:mapping:${teamsUserId}`);
    if (!raw) return null;
    return JSON.parse(raw) as TeamsMapping;
  } catch (error) {
    logger.debug('Redis lookup failed for Teams user', {
      teamsUserId,
      error: (error as Error).message,
    });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

/**
 * Remove a Teams user → DAT agent mapping.
 */
export async function removeMapping(teamsUserId: string): Promise<boolean> {
  const redis = new Redis(REDIS_URL);
  try {
    const raw = await redis.get(`dat:teams:mapping:${teamsUserId}`);
    if (!raw) return false;

    const mapping = JSON.parse(raw) as TeamsMapping;
    await redis.del(`dat:teams:mapping:${teamsUserId}`);
    await redis.del(`dat:teams:reverse:${mapping.agentDid}`);
    logger.info('Removed Teams mapping', { teamsUserId });
    return true;
  } finally {
    await redis.quit();
  }
}

/**
 * List all Teams → DAT agent mappings.
 */
export async function listMappings(): Promise<Array<{ teamsUserId: string; mapping: TeamsMapping }>> {
  const redis = new Redis(REDIS_URL);
  try {
    const mappings: Array<{ teamsUserId: string; mapping: TeamsMapping }> = [];
    let cursor = '0';

    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'dat:teams:mapping:*', 'COUNT', 100);
      cursor = nextCursor;

      for (const key of keys) {
        const teamsUserId = key.replace('dat:teams:mapping:', '');
        const raw = await redis.get(key);
        if (raw) {
          mappings.push({ teamsUserId, mapping: JSON.parse(raw) });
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
 * Create a DAT agent task and deliver the result back to Teams.
 * Streams step updates via message update, renders Adaptive Card approval buttons.
 */
export async function createTaskAndDeliver(
  serviceUrl: string,
  conversationId: string,
  goal: string,
  organizationDid: string,
  statusActivityId: string | null,
): Promise<{ taskId: string } | null> {
  // Trim goal text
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
        createdBy: '__teams__',
        metadata: {
          organizationDid,
          source: 'teams',
          conversationId,
          serviceUrl,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'unknown error');
      logger.error('Failed to create agent task from Teams', { status: response.status, error: errorBody });
      await sendMessage(serviceUrl, conversationId, 'Sorry, the agent service is unavailable right now. Please try again later.');
      return null;
    }

    const result = await response.json() as { success: boolean; data: { id: string } };
    taskId = result.data.id;
  } catch (err) {
    logger.error('Failed to create agent task from Teams', { error: (err as Error).message });
    await sendMessage(serviceUrl, conversationId, 'Sorry, the agent service is unavailable right now. Please try again later.');
    return null;
  }

  // Subscribe to task stream for result delivery + streaming
  subscribeToTaskResult(taskId, serviceUrl, conversationId, statusActivityId);

  return { taskId };
}

/**
 * Subscribe to a task's Redis Pub/Sub stream and deliver updates to Teams.
 * Streams step updates, renders Adaptive Card approval buttons, delivers final results.
 */
function subscribeToTaskResult(
  taskId: string,
  serviceUrl: string,
  conversationId: string,
  statusActivityId: string | null,
): void {
  const subscriber = new Redis(REDIS_URL);
  const channel = `dat:agent:stream:${taskId}`;
  let cleaned = false;

  // Create stream buffer if we have a status message to edit
  const buffer = statusActivityId
    ? new TeamsStreamBuffer(serviceUrl, conversationId, statusActivityId)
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
    logger.warn('Teams task delivery timed out', { taskId, conversationId });
    await sendMessage(
      serviceUrl,
      conversationId,
      `Your task is taking longer than expected. You can check the status on the dashboard.\n\nTask ID: ${taskId}`,
    );
    cleanup();
  }, RESULT_TIMEOUT_MS);

  subscriber.on('error', (err: Error) => {
    logger.warn('Teams task subscriber error', { taskId, error: err.message });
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
      logger.info('Teams Pub/Sub event received', { taskId, type: event.type, status: event.status });

      // Step event — stream to Teams via buffer
      if (event.type === 'step' && buffer) {
        buffer.addStep(event.step);
        return;
      }

      // Task completed successfully
      if (event.type === 'complete' && event.status === 'completed' && event.result) {
        if (buffer) {
          await buffer.complete(event.result);
        } else {
          const formatted = safeFormat(event.result, formatForTeams);
          const truncated = formatted.length > TEAMS_MAX_TEXT_LENGTH
            ? formatted.slice(0, TEAMS_MAX_TEXT_LENGTH - 20) + '\n\n_(Result truncated)_'
            : formatted;
          await sendMessage(serviceUrl, conversationId, truncated);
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
          await sendMessage(serviceUrl, conversationId, safeFormat(`Sorry, the task ${event.status}.\n\n${errorMsg}`, formatForTeams));
        }
        cleanup();
        return;
      }

      // Approval requested — send Adaptive Card buttons
      if (event.type === 'approval_requested') {
        await sendApprovalMessage(serviceUrl, conversationId, event);
        return;
      }

      // Approval resolved — update approval card (for timeout/dashboard approvals)
      if (event.type === 'approval_resolved') {
        const shortId = event.approvalId?.slice(0, 8);
        if (shortId) {
          const lookupRedis = new Redis(REDIS_URL);
          try {
            const raw = await lookupRedis.get(`dat:teams:approval:${shortId}`);
            if (raw) {
              const mapping = JSON.parse(raw) as TeamsApprovalMapping;
              const statusText = event.status === 'approved'
                ? '✅ Approved — executing tool...'
                : event.respondedBy === '__timeout__'
                  ? '⏱ Timed out — approval window expired'
                  : '❌ Denied — agent will try a different approach';
              const resolvedCard = {
                '$schema': 'http://adaptivecards.io/schemas/adaptive-card.json',
                type: 'AdaptiveCard', version: '1.3',
                fallbackText: statusText,
                body: [{ type: 'TextBlock', text: statusText, weight: 'Bolder' }],
              };
              await updateMessage(mapping.serviceUrl, mapping.conversationId, mapping.activityId, '', [{
                contentType: 'application/vnd.microsoft.card.adaptive',
                content: resolvedCard,
              }]);
              // Only delete key on user-initiated resolve (not timeout).
              // On timeout, keep the key so the user can still click Approve
              // and get a clear "already resolved" message instead of "expired".
              if (event.status === 'approved' || (event.status === 'rejected' && event.reason !== 'timeout')) {
                await lookupRedis.del(`dat:teams:approval:${shortId}`);
              }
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
 * Clear conversation memory for a Teams conversationId.
 */
export async function clearTeamsConversationMemory(conversationId: string): Promise<boolean> {
  const redis = new Redis(REDIS_URL);
  try {
    const deleted = await redis.del(`dat:agent:memory:teams:${conversationId}`);
    logger.info('Cleared Teams conversation memory', { conversationId: conversationId.slice(0, 20), deleted });
    return deleted > 0;
  } catch (err) {
    logger.error('Failed to clear Teams conversation memory', { error: (err as Error).message });
    return false;
  } finally {
    await redis.quit();
  }
}
