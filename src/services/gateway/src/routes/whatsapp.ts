// ============================================================================
// WhatsApp Bot Gateway Routes
// Webhook receiver (verification + messages), mapping management, discovery
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { verifyWhatsappWebhook, verifyWhatsappAdmin } from '../middleware/whatsappAuth';
import {
  sendMessage,
  registerMapping,
  resolveMapping,
  removeMapping,
  listMappings,
  createTaskAndDeliver,
  clearWhatsappConversationMemory,
  handleButtonReply,
  resolveEmailAlertGoal,
  transcribeVoiceMessage,
  WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_VERIFY_TOKEN,
} from '../services/whatsappService';

const router = Router();

// ============================================================================
// Root — Integration Status & Discovery
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'whatsapp',
    version: '1.0.0',
    status: WHATSAPP_ACCESS_TOKEN ? 'active' : 'not_configured',
    endpoints: {
      webhook: {
        verify: 'GET /gateway/whatsapp/webhook',
        receive: 'POST /gateway/whatsapp/webhook',
      },
      mappings: {
        register: 'POST /gateway/whatsapp/mappings',
        list: 'GET /gateway/whatsapp/mappings',
        remove: 'DELETE /gateway/whatsapp/mappings/:whatsappUserId',
      },
    },
    documentation: 'https://www.datops.ai/docs/integrations/whatsapp',
  });
});

// ============================================================================
// Webhook Verification (GET)
// Meta sends a GET request to verify the webhook URL during setup.
// Must echo hub.challenge if hub.verify_token matches.
// https://developers.facebook.com/docs/graph-api/webhooks/getting-started#verification-requests
// ============================================================================

router.get('/webhook', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'] as string;
  const token = req.query['hub.verify_token'] as string;
  const challenge = req.query['hub.challenge'] as string;

  if (mode === 'subscribe' && token === WHATSAPP_VERIFY_TOKEN) {
    logger.info('WhatsApp webhook verification successful');
    res.status(200).send(challenge);
    return;
  }

  logger.warn('WhatsApp webhook verification failed', { mode, tokenMatch: token === WHATSAPP_VERIFY_TOKEN });
  res.status(403).json({
    success: false,
    error: { code: 'VERIFICATION_FAILED', message: 'Webhook verification failed' },
  });
});

// ============================================================================
// Webhook Receiver (POST)
// Meta sends webhook events here. Must respond quickly.
// Fire-and-forget: respond 200 immediately, process in background.
//
// Payload structure:
// { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { ... } }] }] }
//
// Value contains:
//   - statuses: delivery status updates (ignore)
//   - messages: inbound user messages (text, interactive button_reply, audio)
//   - contacts: sender profile info
// ============================================================================

router.post('/webhook', verifyWhatsappWebhook, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Respond immediately — Meta expects fast acknowledgement
    res.status(200).json({ ok: true });

    const body = req.body;

    // Validate structure
    if (body?.object !== 'whatsapp_business_account') {
      logger.debug('WhatsApp webhook ignored — not a whatsapp_business_account object');
      return;
    }

    const entry = body.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;

    if (!value) {
      logger.debug('WhatsApp webhook ignored — no value in changes');
      return;
    }

    // Ignore status updates (delivered, read, etc.)
    if (value.statuses) {
      logger.debug('WhatsApp status update ignored', { count: value.statuses.length });
      return;
    }

    // Process messages
    const messages = value.messages;
    if (!messages || messages.length === 0) {
      logger.debug('WhatsApp webhook ignored — no messages');
      return;
    }

    // Process first message only (webhooks typically contain 1 message)
    const message = messages[0];
    const whatsappUserId = message.from; // phone number
    const contactName = value.contacts?.[0]?.profile?.name || 'there';

    if (!whatsappUserId) {
      logger.debug('WhatsApp webhook ignored — no sender ID');
      return;
    }

    logger.info('WhatsApp message received', {
      whatsappUserId,
      type: message.type,
      contactName,
    });

    // Handle interactive button replies FIRST (before text messages)
    if (message.type === 'interactive' && message.interactive?.type === 'button_reply') {
      const buttonId = message.interactive.button_reply.id;
      logger.info('WhatsApp button reply received', { whatsappUserId, buttonId });
      await handleButtonReply(whatsappUserId, buttonId);
      return;
    }

    // Handle voice/audio messages — transcribe and process as text
    if (message.type === 'audio' && message.audio?.id) {
      const mediaId = message.audio.id;

      logger.info('WhatsApp audio message received', { whatsappUserId, mediaId });

      // Resolve mapping first
      const mapping = await resolveMapping(whatsappUserId);
      if (!mapping) {
        await sendMessage(
          whatsappUserId,
          `Your WhatsApp number isn't linked to a DAT agent yet.\n\nAsk your admin to register your WhatsApp number: ${whatsappUserId}`,
        );
        return;
      }

      // Transcribe voice
      await sendMessage(whatsappUserId, '🎤 Transcribing your voice message...');
      const transcribedText = await transcribeVoiceMessage(mediaId);
      if (!transcribedText) {
        await sendMessage(whatsappUserId, "Sorry, I couldn't transcribe your voice message. Please try again or type your request.");
        return;
      }

      logger.info('WhatsApp voice transcribed', { whatsappUserId, textLength: transcribedText.length, preview: transcribedText.slice(0, 80) });

      // Detect "Read it" replies after email alerts
      const goal = await resolveEmailAlertGoal(transcribedText, whatsappUserId) || transcribedText;

      // Send transcription preview + "working on it"
      const preview = transcribedText.slice(0, 100) + (transcribedText.length > 100 ? '...' : '');
      await sendMessage(whatsappUserId, `📝 "${preview}"\n\nWorking on it...`);

      const result = await createTaskAndDeliver(whatsappUserId, goal, mapping.organizationDid);
      if (result) {
        logger.info('WhatsApp voice task created', { whatsappUserId, taskId: result.taskId, goalLength: transcribedText.length });
      }
      return;
    }

    // Only handle text messages (ignore images, documents, stickers, etc.)
    if (message.type !== 'text' || !message.text?.body) {
      logger.debug('WhatsApp message ignored — unsupported type', { type: message.type });
      return;
    }

    const text = message.text.body as string;

    logger.info('WhatsApp text message', {
      whatsappUserId,
      textLength: text.length,
    });

    // Handle "hi" / greeting — show welcome message
    if (/^(hi|hello|hey|start)[\s!.?]*$/i.test(text.trim())) {
      await sendMessage(
        whatsappUserId,
        `Hi ${contactName}! I'm the DAT Agent bot.\n\n` +
        `Send me any task and I'll work on it for you — search the web, check flights, read emails, and more.\n\n` +
        `If you haven't been registered yet, ask your admin to link your WhatsApp number.\n\n` +
        `Tip: Type "clear" to reset conversation memory.`,
      );
      return;
    }

    // Handle "clear" command — reset conversation memory
    if (text.trim().toLowerCase() === 'clear') {
      const mapping = await resolveMapping(whatsappUserId);
      if (!mapping) {
        await sendMessage(whatsappUserId, 'Your WhatsApp number isn\'t linked yet.');
        return;
      }
      const memoryCleared = await clearWhatsappConversationMemory(whatsappUserId);
      await sendMessage(
        whatsappUserId,
        memoryCleared
          ? '✓ Conversation memory cleared. I\'ve forgotten our previous conversations.'
          : '✓ No conversation memory to clear.',
      );
      logger.info('WhatsApp clear command executed', { whatsappUserId, memoryCleared });
      return;
    }

    // Resolve WhatsApp user to DAT agent
    const mapping = await resolveMapping(whatsappUserId);
    if (!mapping) {
      await sendMessage(
        whatsappUserId,
        `Your WhatsApp number isn't linked to a DAT agent yet.\n\nAsk your admin to register your WhatsApp number: ${whatsappUserId}`,
      );
      return;
    }

    // Detect "Read it" replies after email monitor alerts
    const goal = await resolveEmailAlertGoal(text, whatsappUserId) || text;

    // Send "working on it" confirmation
    await sendMessage(whatsappUserId, 'Working on it...');

    // Create task and set up result delivery (background)
    const result = await createTaskAndDeliver(whatsappUserId, goal, mapping.organizationDid);
    if (!result) {
      // Error already sent to user by createTaskAndDeliver
      return;
    }

    logger.info('WhatsApp task created', {
      whatsappUserId,
      taskId: result.taskId,
      goalLength: text.length,
    });
  } catch (error) {
    // Don't call next() — response already sent
    logger.error('WhatsApp webhook processing error', { error: (error as Error).message });
  }
});

// ============================================================================
// Mapping Management — Register (POST)
// Admin registers whatsappUserId (phone number) → agentDid mapping
// ============================================================================

const RegisterMappingSchema = z.object({
  whatsappUserId: z.string().min(1),
  agentDid: z.string().min(1).startsWith('did:dat:'),
  organizationDid: z.string().min(1).startsWith('did:dat:'),
});

router.post('/mappings', verifyWhatsappAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = RegisterMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Required: whatsappUserId (phone number), agentDid (did:dat:...), organizationDid (did:dat:...)',
          details: (parsed as any).error?.issues,
        },
      });
      return;
    }

    const { whatsappUserId, agentDid, organizationDid } = parsed.data;

    await registerMapping(whatsappUserId, agentDid, organizationDid);

    res.status(201).json({
      success: true,
      data: { whatsappUserId, agentDid, organizationDid },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Mapping Management — List (GET)
// ============================================================================

router.get('/mappings', verifyWhatsappAdmin, async (req: Request, res: Response, next: NextFunction) => {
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

router.delete('/mappings/:whatsappUserId', verifyWhatsappAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { whatsappUserId } = req.params;
    const removed = await removeMapping(whatsappUserId);

    if (!removed) {
      res.status(404).json({
        success: false,
        error: { code: 'MAPPING_NOT_FOUND', message: 'No mapping found for this WhatsApp user' },
      });
      return;
    }

    res.json({
      success: true,
      data: { whatsappUserId, removed: true },
    });
  } catch (error) {
    next(error);
  }
});

export { router as whatsappRoutes };
