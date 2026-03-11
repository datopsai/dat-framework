// ============================================================================
// Slack Bot Gateway Routes
// Event subscription, interactive actions, slash commands, mapping management
// ============================================================================

import express, { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { verifySlackSignature, verifySlackAdmin } from '../middleware/slackAuth';
import {
  sendMessage,
  registerMapping,
  resolveMapping,
  removeMapping,
  listMappings,
  createTaskAndDeliver,
  handleBlockAction,
  clearBotMessages,
  clearSlackConversationMemory,
} from '../services/slackService';

const router = Router();

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN;

// URL-encoded body parser for /actions and /commands (Slack sends form data)
// Must capture rawBody for signature verification
const urlEncodedWithRaw = express.urlencoded({
  extended: true,
  verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf.toString(); },
});

// ============================================================================
// Root — Integration Status & Discovery
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'slack',
    version: '1.0.0',
    status: SLACK_BOT_TOKEN ? 'active' : 'not_configured',
    endpoints: {
      events: 'POST /gateway/slack/events',
      actions: 'POST /gateway/slack/actions',
      commands: 'POST /gateway/slack/commands',
      mappings: {
        register: 'POST /gateway/slack/mappings',
        list: 'GET /gateway/slack/mappings',
        remove: 'DELETE /gateway/slack/mappings/:slackUserId',
      },
    },
    documentation: 'https://www.datops.ai/docs/integrations/slack',
  });
});

// ============================================================================
// Event Subscription Receiver (POST)
// Handles: url_verification (challenge), event_callback (messages, mentions)
// Must respond quickly to Slack (<3s for events, synchronous for verification)
// ============================================================================

router.post('/events', verifySlackSignature, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body;

    // URL Verification — Slack challenge-response (one-time setup)
    // Must respond synchronously with the challenge value
    if (body.type === 'url_verification') {
      logger.info('Slack URL verification challenge received');
      res.status(200).json({ challenge: body.challenge });
      return;
    }

    // Event callback — respond 200 immediately, process in background
    if (body.type === 'event_callback') {
      res.status(200).send();

      const event = body.event;
      if (!event) return;

      // Skip bot messages to avoid self-loops
      if (event.bot_id || event.subtype === 'bot_message') {
        logger.debug('Skipping Slack bot message', { botId: event.bot_id });
        return;
      }

      // Skip message_changed (edits) and other subtypes we don't handle
      if (event.subtype && event.subtype !== 'file_share') {
        logger.debug('Skipping Slack event subtype', { subtype: event.subtype });
        return;
      }

      // Handle DM messages and @mentions
      if (event.type === 'message' || event.type === 'app_mention') {
        await handleMessageEvent(event, body.team_id);
      }

      return;
    }

    // Unknown event type
    res.status(200).send();
  } catch (error) {
    // Don't call next() if response already sent
    logger.error('Slack events processing error', { error: (error as Error).message });
    if (!res.headersSent) {
      res.status(200).send(); // Always 200 to Slack to prevent retries
    }
  }
});

// ============================================================================
// Interactive Actions Receiver (POST)
// Handles Block Kit button clicks (approval approve/deny)
// Content-Type: application/x-www-form-urlencoded with payload JSON field
// ============================================================================

router.post('/actions', urlEncodedWithRaw, verifySlackSignature, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Respond 200 immediately — Slack expects fast acknowledgement
    res.status(200).send();

    // Parse the payload (Slack sends JSON string in form-encoded 'payload' field)
    const payloadStr = req.body?.payload;
    if (!payloadStr) {
      logger.warn('Slack action received without payload');
      return;
    }

    let payload: any;
    try {
      payload = JSON.parse(payloadStr);
    } catch {
      logger.warn('Failed to parse Slack action payload');
      return;
    }

    logger.info('Slack interactive action received', {
      type: payload.type,
      actionId: payload.actions?.[0]?.action_id,
      userId: payload.user?.id,
    });

    // Handle block_actions (button clicks)
    if (payload.type === 'block_actions') {
      await handleBlockAction(payload);
      return;
    }
  } catch (error) {
    logger.error('Slack actions processing error', { error: (error as Error).message });
  }
});

// ============================================================================
// Slash Command Handler (POST)
// /dat <task description> — creates agent task
// Content-Type: application/x-www-form-urlencoded
// ============================================================================

router.post('/commands', urlEncodedWithRaw, verifySlackSignature, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { command, text, user_id, channel_id, team_id } = req.body;

    logger.info('Slack slash command received', {
      command,
      userId: user_id,
      channelId: channel_id,
      textLength: text?.length,
    });

    // Acknowledge immediately with ephemeral response
    // (Slack requires response within 3s for slash commands)
    if (!text || text.trim().length === 0) {
      res.status(200).json({
        response_type: 'ephemeral',
        text: 'Usage: `/dat <task description>`\n\nExample: `/dat find apartments in Denver CO under $2000`\n\nTip: `/dat clear` to delete bot messages and reset memory',
      });
      return;
    }

    // Handle /dat clear — delete bot messages + reset conversation memory
    if (text.trim().toLowerCase() === 'clear') {
      res.status(200).json({
        response_type: 'ephemeral',
        text: '🧹 Clearing messages...',
      });

      // Run clear in background (fire-and-forget from Slack's perspective)
      const [{ deleted, failed }, memoryCleared] = await Promise.all([
        clearBotMessages(channel_id),
        clearSlackConversationMemory(channel_id),
      ]);

      const summary = [
        `🧹 *Clear complete*`,
        `• ${deleted} bot message${deleted !== 1 ? 's' : ''} deleted${failed > 0 ? ` (${failed} failed)` : ''}`,
        memoryCleared ? '• Conversation memory cleared' : '• No conversation memory to clear',
      ].join('\n');

      await sendMessage(channel_id, summary);
      logger.info('Slack /dat clear completed', { channelId: channel_id, deleted, failed, memoryCleared });
      return;
    }

    // Resolve Slack user to DAT agent
    const mapping = await resolveMapping(user_id);
    if (!mapping) {
      res.status(200).json({
        response_type: 'ephemeral',
        text: `Your Slack account isn't linked to a DAT agent yet.\n\nAsk your admin to register your Slack user ID: \`${user_id}\``,
      });
      return;
    }

    // Respond immediately to acknowledge
    res.status(200).json({
      response_type: 'in_channel',
      text: `Working on it...`,
    });

    // Send a proper message in the channel (so we can get a ts for threading)
    const statusTs = await sendMessage(channel_id, 'Working on it...');
    const threadTs = statusTs || '';

    // Create task and set up result delivery
    const result = await createTaskAndDeliver(
      channel_id,
      threadTs,
      text.trim(),
      mapping.organizationDid,
      statusTs,
    );

    if (result) {
      logger.info('Slack command task created', {
        userId: user_id,
        taskId: result.taskId,
        goalLength: text.length,
      });
    }
  } catch (error) {
    logger.error('Slack command processing error', { error: (error as Error).message });
    if (!res.headersSent) {
      res.status(200).json({
        response_type: 'ephemeral',
        text: 'Sorry, something went wrong processing your command. Please try again.',
      });
    }
  }
});

// ============================================================================
// Mapping Management — Register (POST)
// Admin registers slackUserId → agentDid mapping
// ============================================================================

const RegisterMappingSchema = z.object({
  slackUserId: z.string().min(1),
  agentDid: z.string().min(1).startsWith('did:dat:'),
  organizationDid: z.string().min(1).startsWith('did:dat:'),
  channelId: z.string().optional(),
  teamId: z.string().optional().default(''),
});

router.post('/mappings', verifySlackAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = RegisterMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Required: slackUserId, agentDid (did:dat:...), organizationDid (did:dat:...)',
          details: (parsed as any).error?.issues,
        },
      });
      return;
    }

    const { slackUserId, agentDid, organizationDid, channelId, teamId } = parsed.data;

    await registerMapping(slackUserId, agentDid, organizationDid, channelId || '', teamId);

    res.status(201).json({
      success: true,
      data: { slackUserId, agentDid, organizationDid, channelId: channelId || '', teamId },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Mapping Management — List (GET)
// ============================================================================

router.get('/mappings', verifySlackAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const mappings = await listMappings();

    res.json({
      success: true,
      data: {
        mappings,
        count: mappings.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Mapping Management — Delete (DELETE)
// ============================================================================

router.delete('/mappings/:slackUserId', verifySlackAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { slackUserId } = req.params;
    const removed = await removeMapping(slackUserId);

    if (!removed) {
      res.status(404).json({
        success: false,
        error: { code: 'MAPPING_NOT_FOUND', message: 'No mapping found for this Slack user ID' },
      });
      return;
    }

    res.json({
      success: true,
      data: { slackUserId, removed: true },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Message Event Handler (internal)
// Processes DM messages and @mentions → creates agent tasks
// ============================================================================

async function handleMessageEvent(event: any, teamId: string): Promise<void> {
  const slackUserId = event.user;
  const channelId = event.channel;
  const text = event.text || '';
  const messageTs = event.ts;       // This message's timestamp (used as thread parent)

  if (!slackUserId || !channelId || !text.trim()) {
    return;
  }

  logger.info('Slack message event processing', {
    slackUserId,
    channelId,
    eventType: event.type,
    textLength: text.length,
  });

  // Strip bot mention from text (e.g., "<@U12345> find apartments" → "find apartments")
  const cleanText = text.replace(/<@[A-Z0-9]+>/g, '').trim();

  // DMs (channel starts with "D") → reply inline (no threading)
  // Channels (C/G) → reply in thread to keep channel clean
  const isDM = channelId.startsWith('D');
  const threadTs = isDM ? undefined : messageTs;

  if (!cleanText) {
    await sendMessage(channelId, 'Send me a task and I\'ll work on it! For example: "find apartments in Denver CO under $2000"\n\nTip: Type "clear" to delete my messages and reset memory.', {
      threadTs,
    });
    return;
  }

  // Handle "clear" keyword — delete bot messages + reset conversation memory
  if (cleanText.toLowerCase() === 'clear') {
    const [{ deleted, failed }, memoryCleared] = await Promise.all([
      clearBotMessages(channelId),
      clearSlackConversationMemory(channelId),
    ]);

    const summary = [
      `🧹 *Clear complete*`,
      `• ${deleted} bot message${deleted !== 1 ? 's' : ''} deleted${failed > 0 ? ` (${failed} failed)` : ''}`,
      memoryCleared ? '• Conversation memory cleared' : '• No conversation memory to clear',
    ].join('\n');

    await sendMessage(channelId, summary, { threadTs, mrkdwn: true });
    logger.info('Slack clear via message completed', { channelId, deleted, failed, memoryCleared });
    return;
  }

  // Resolve Slack user to DAT agent
  const mapping = await resolveMapping(slackUserId);
  if (!mapping) {
    await sendMessage(
      channelId,
      `Your Slack account isn't linked to a DAT agent yet.\n\nAsk your admin to register your Slack user ID: \`${slackUserId}\``,
      { threadTs },
    );
    return;
  }

  // Send "Working on it..." — inline for DMs, threaded for channels
  const statusTs = await sendMessage(channelId, 'Working on it...', { threadTs });

  // Create task and set up result delivery
  // For DMs: no threadTs, replies appear inline in conversation
  // For channels: threadTs = user's message, replies go in thread
  const result = await createTaskAndDeliver(
    channelId,
    threadTs || '',   // Empty string = no threading (DMs)
    cleanText,
    mapping.organizationDid,
    statusTs,         // Status message ts for stream buffer updates
  );

  if (result) {
    logger.info('Slack message task created', {
      slackUserId,
      taskId: result.taskId,
      goalLength: cleanText.length,
    });
  }
}

export { router as slackRoutes };
