// ============================================================================
// Telegram Bot Gateway Routes
// Webhook receiver, mapping management, webhook setup
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { verifyTelegramWebhook, verifyTelegramAdmin } from '../middleware/telegramAuth';
import {
  sendMessage,
  registerMapping,
  resolveMapping,
  removeMapping,
  listMappings,
  createTaskAndDeliver,
  clearTelegramConversationMemory,
  handleCallbackQuery,
  resolveEmailAlertGoal,
  transcribeVoiceMessage,
} from '../services/telegramService';

const router = Router();

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

// ============================================================================
// Root — Integration Status & Discovery
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'telegram',
    version: '1.0.0',
    status: TELEGRAM_BOT_TOKEN ? 'active' : 'not_configured',
    endpoints: {
      webhook: 'POST /gateway/telegram/webhook',
      mappings: {
        register: 'POST /gateway/telegram/mappings',
        list: 'GET /gateway/telegram/mappings',
        remove: 'DELETE /gateway/telegram/mappings/:telegramId',
      },
      setup: 'POST /gateway/telegram/setup-webhook',
    },
    documentation: 'https://www.datops.ai/docs/integrations/telegram',
  });
});

// ============================================================================
// Webhook Receiver (POST)
// Telegram sends updates here. Must respond quickly (<1s recommended).
// Fire-and-forget: respond 200 immediately, process in background.
// ============================================================================

router.post('/webhook', verifyTelegramWebhook, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Respond immediately — Telegram expects fast acknowledgement
    res.status(200).json({ ok: true });

    // Process update in background
    const update = req.body;

    // Handle callback queries (inline keyboard button presses) — must be before message check
    if (update?.callback_query) {
      logger.info('Telegram callback query received', {
        callbackQueryId: update.callback_query.id,
        data: update.callback_query.data,
        fromId: update.callback_query.from?.id,
      });
      await handleCallbackQuery(update.callback_query);
      return;
    }

    // Handle voice messages — transcribe and process as text
    if (update?.message?.voice && update?.message?.from?.id && update?.message?.chat?.id) {
      const chatId = update.message.chat.id as number;
      const telegramId = String(update.message.from.id);
      const fileId = update.message.voice.file_id;

      logger.info('Telegram voice message received', { telegramId, chatId, duration: update.message.voice.duration });

      // Resolve mapping first
      const mapping = await resolveMapping(telegramId);
      if (!mapping) {
        await sendMessage(chatId, `Your Telegram account isn't linked to a DAT agent yet.\n\nAsk your admin to register your Telegram ID: \`${telegramId}\``);
        return;
      }

      // Transcribe voice
      await sendMessage(chatId, `🎤 Transcribing your voice message...`);
      const transcribedText = await transcribeVoiceMessage(fileId);
      if (!transcribedText) {
        await sendMessage(chatId, `Sorry, I couldn't transcribe your voice message. Please try again or type your request.`);
        return;
      }

      logger.info('Voice transcribed', { telegramId, textLength: transcribedText.length, preview: transcribedText.slice(0, 80) });

      // Detect "Read it" replies after email monitor alerts
      const goal = await resolveEmailAlertGoal(transcribedText, chatId) || transcribedText;

      // Send "working on it" confirmation with the transcription
      const statusMessageId = await sendMessage(chatId, `📝 "${transcribedText.slice(0, 100)}${transcribedText.length > 100 ? '...' : ''}"\n\nWorking on it...`);

      const result = await createTaskAndDeliver(chatId, goal, mapping.organizationDid, statusMessageId);
      if (result) {
        logger.info('Voice task created', { telegramId, taskId: result.taskId, goalLength: transcribedText.length });
      }
      return;
    }

    // Only handle text messages (ignore edits, media, etc.)
    if (!update?.message?.text || !update?.message?.from?.id || !update?.message?.chat?.id) {
      logger.debug('Telegram update ignored (no text message)', {
        updateId: update?.update_id,
        hasMessage: !!update?.message,
      });
      return;
    }

    const telegramId = String(update.message.from.id);
    const chatId = update.message.chat.id as number;
    const text = update.message.text as string;
    const firstName = update.message.from.first_name || 'there';

    logger.info('Telegram message received', {
      telegramId,
      chatId,
      textLength: text.length,
    });

    // Handle /start command
    if (text.trim() === '/start') {
      await sendMessage(
        chatId,
        `Hi ${firstName}! I'm the DAT Agent bot.\n\n` +
        `Send me any task and I'll work on it for you — search the web, check flights, read emails, and more.\n\n` +
        `If you haven't been registered yet, ask your admin to link your Telegram account.\n\n` +
        `Tip: Type "clear" to reset conversation memory.`,
      );
      return;
    }

    // Handle "clear" command — reset conversation memory
    if (text.trim().toLowerCase() === 'clear' || text.trim() === '/clear') {
      const memoryCleared = await clearTelegramConversationMemory(chatId);
      await sendMessage(
        chatId,
        memoryCleared
          ? '✓ Conversation memory cleared. I\'ve forgotten our previous conversations.'
          : '✓ No conversation memory to clear.',
      );
      logger.info('Telegram clear command executed', { chatId, memoryCleared });
      return;
    }

    // Resolve Telegram user to DAT agent
    const mapping = await resolveMapping(telegramId);
    if (!mapping) {
      await sendMessage(
        chatId,
        `Your Telegram account isn't linked to a DAT agent yet.\n\nAsk your admin to register your Telegram ID: \`${telegramId}\``,
      );
      return;
    }

    // Detect "Read it" replies after email monitor alerts — rewrite goal to be actionable
    const goal = await resolveEmailAlertGoal(text, chatId) || text;

    // Send "working on it" confirmation and capture message_id for streaming updates
    const statusMessageId = await sendMessage(chatId, `Working on it...`);

    // Create task and set up result delivery (background)
    const result = await createTaskAndDeliver(chatId, goal, mapping.organizationDid, statusMessageId);
    if (!result) {
      // Error already sent to user by createTaskAndDeliver
      return;
    }

    logger.info('Telegram task created', {
      telegramId,
      taskId: result.taskId,
      goalLength: text.length,
    });
  } catch (error) {
    // Don't call next() — response already sent
    logger.error('Telegram webhook processing error', { error: (error as Error).message });
  }
});

// ============================================================================
// Mapping Management — Register (POST)
// Admin registers telegramId → agentDid mapping
// ============================================================================

const RegisterMappingSchema = z.object({
  telegramId: z.string().min(1),
  agentDid: z.string().min(1).startsWith('did:dat:'),
  organizationDid: z.string().min(1).startsWith('did:dat:'),
  chatId: z.coerce.number().int().optional(),
});

router.post('/mappings', verifyTelegramAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = RegisterMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Required: telegramId, agentDid (did:dat:...), organizationDid (did:dat:...)',
          details: (parsed as any).error?.issues,
        },
      });
      return;
    }

    const { telegramId, agentDid, organizationDid, chatId } = parsed.data;

    // Use chatId if provided, otherwise default to telegramId (private chats have same ID)
    const resolvedChatId = chatId || Number(telegramId);

    await registerMapping(telegramId, agentDid, organizationDid, resolvedChatId);

    res.status(201).json({
      success: true,
      data: { telegramId, agentDid, organizationDid, chatId: resolvedChatId },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Mapping Management — List (GET)
// ============================================================================

router.get('/mappings', verifyTelegramAdmin, async (req: Request, res: Response, next: NextFunction) => {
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

router.delete('/mappings/:telegramId', verifyTelegramAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { telegramId } = req.params;
    const removed = await removeMapping(telegramId);

    if (!removed) {
      res.status(404).json({
        success: false,
        error: { code: 'MAPPING_NOT_FOUND', message: 'No mapping found for this Telegram ID' },
      });
      return;
    }

    res.json({
      success: true,
      data: { telegramId, removed: true },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Webhook Setup (POST)
// One-time: registers webhook URL with Telegram API
// ============================================================================

router.post('/setup-webhook', verifyTelegramAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!TELEGRAM_BOT_TOKEN) {
      res.status(503).json({
        success: false,
        error: { code: 'NOT_CONFIGURED', message: 'TELEGRAM_BOT_TOKEN not set' },
      });
      return;
    }

    // Determine webhook URL
    const webhookUrl = req.body?.webhookUrl || 'https://www.datops.ai/gateway/telegram/webhook';

    const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: TELEGRAM_WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query'],
      }),
      signal: AbortSignal.timeout(10000),
    });

    const result = await response.json() as { ok: boolean; description?: string };

    if (!result.ok) {
      res.status(502).json({
        success: false,
        error: {
          code: 'TELEGRAM_API_ERROR',
          message: result.description || 'Failed to set webhook',
        },
      });
      return;
    }

    logger.info('Telegram webhook registered', { webhookUrl });

    res.json({
      success: true,
      data: {
        webhookUrl,
        message: 'Webhook registered successfully with Telegram',
      },
    });
  } catch (error) {
    next(error);
  }
});

export { router as telegramRoutes };
