// ============================================================================
// Teams Bot Gateway Routes
// Webhook receiver, interactive invoke actions, mapping management
// ============================================================================

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../index';
import { verifyTeamsToken, verifyTeamsAdmin } from '../middleware/teamsAuth';
import {
  sendMessage,
  registerMapping,
  resolveMapping,
  removeMapping,
  listMappings,
  createTaskAndDeliver,
  handleInvokeActivity,
  handleCardSubmitApproval,
  clearTeamsConversationMemory,
} from '../services/teamsService';

const router = Router();

const TEAMS_APP_ID = process.env.TEAMS_APP_ID;

// ============================================================================
// Root — Integration Status & Discovery
// ============================================================================

router.get('/', (req: Request, res: Response) => {
  res.json({
    integration: 'teams',
    version: '1.0.0',
    status: TEAMS_APP_ID ? 'active' : 'not_configured',
    endpoints: {
      webhook: 'POST /gateway/teams/webhook',
      mappings: {
        register: 'POST /gateway/teams/mappings',
        list: 'GET /gateway/teams/mappings',
        remove: 'DELETE /gateway/teams/mappings/:teamsUserId',
      },
    },
    documentation: 'https://www.datops.ai/docs/integrations/teams',
  });
});

// ============================================================================
// Webhook Health Check (GET)
// Azure Bot Framework sends periodic GET requests to verify endpoint health.
// Must return 200 or Bot Framework stops routing messages.
// ============================================================================

router.get('/webhook', (req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', service: 'dat-teams-bot' });
});

// ============================================================================
// Webhook Receiver (POST)
// Handles all activity types from MS Teams Bot Framework:
//   - message → strip @mention → resolve mapping → create task → stream results
//   - invoke → handleInvokeActivity() → return invokeResponse SYNCHRONOUSLY
//   - conversationUpdate → welcome message when bot added
//   - installationUpdate → log event
// ============================================================================

router.post('/webhook', verifyTeamsToken, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const activity = req.body;

    if (!activity || !activity.type) {
      res.status(200).send();
      return;
    }

    const serviceUrl = (activity.serviceUrl || '').replace(/\/+$/, '');
    const conversationId = activity.conversation?.id || '';
    const fromId = activity.from?.id || '';
    const activityType = activity.type;

    logger.info('Teams activity received', {
      type: activityType,
      fromId: fromId.slice(0, 20),
      conversationId: conversationId.slice(0, 20),
    });

    // ------------------------------------------------------------------
    // Invoke — Adaptive Card button press (MUST respond synchronously)
    // ------------------------------------------------------------------
    if (activityType === 'invoke') {
      const invokeResult = await handleInvokeActivity(activity);
      res.status(invokeResult.status).json(invokeResult.body);
      return;
    }

    // ------------------------------------------------------------------
    // For all other activity types: respond 200 immediately, process async
    // ------------------------------------------------------------------
    res.status(200).send();

    // ------------------------------------------------------------------
    // Message — DM or @mention
    // ------------------------------------------------------------------
    if (activityType === 'message') {
      await handleMessageActivity(activity, serviceUrl, conversationId, fromId);
      return;
    }

    // ------------------------------------------------------------------
    // ConversationUpdate — bot added to conversation
    // ------------------------------------------------------------------
    if (activityType === 'conversationUpdate') {
      const membersAdded = activity.membersAdded || [];
      const botId = activity.recipient?.id;

      // Check if the bot itself was added (not a user)
      const botAdded = membersAdded.some((m: any) => m.id === botId);
      if (botAdded && serviceUrl && conversationId) {
        await sendMessage(
          serviceUrl,
          conversationId,
          'Hello! I\'m the DAT Agent bot. Send me a task and I\'ll work on it!\n\nExample: "Find apartments in Denver CO under $2000"\n\nAsk your admin to register your Teams user ID to get started.',
        );
        logger.info('Teams bot added to conversation', { conversationId: conversationId.slice(0, 20) });
      }
      return;
    }

    // ------------------------------------------------------------------
    // InstallationUpdate — bot installed/uninstalled
    // ------------------------------------------------------------------
    if (activityType === 'installationUpdate') {
      logger.info('Teams installation update', {
        action: activity.action,
        conversationId: conversationId.slice(0, 20),
      });
      return;
    }
  } catch (error) {
    logger.error('Teams webhook processing error', { error: (error as Error).message });
    if (!res.headersSent) {
      res.status(200).send(); // Always 200 to Bot Framework to prevent retries
    }
  }
});

// ============================================================================
// Mapping Management — Register (POST)
// Admin registers teamsUserId → agentDid mapping
// ============================================================================

const RegisterMappingSchema = z.object({
  teamsUserId: z.string().min(1),
  agentDid: z.string().min(1).startsWith('did:dat:'),
  organizationDid: z.string().min(1).startsWith('did:dat:'),
  conversationId: z.string().optional().default(''),
  serviceUrl: z.string().optional().default(''),
  tenantId: z.string().optional().default(''),
});

router.post('/mappings', verifyTeamsAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = RegisterMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Required: teamsUserId, agentDid (did:dat:...), organizationDid (did:dat:...)',
          details: (parsed as any).error?.issues,
        },
      });
      return;
    }

    const { teamsUserId, agentDid, organizationDid, conversationId, serviceUrl, tenantId } = parsed.data;

    await registerMapping(teamsUserId, agentDid, organizationDid, conversationId, serviceUrl, tenantId);

    res.status(201).json({
      success: true,
      data: { teamsUserId, agentDid, organizationDid, conversationId, serviceUrl, tenantId },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Mapping Management — List (GET)
// ============================================================================

router.get('/mappings', verifyTeamsAdmin, async (req: Request, res: Response, next: NextFunction) => {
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

router.delete('/mappings/:teamsUserId', verifyTeamsAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { teamsUserId } = req.params;
    const removed = await removeMapping(teamsUserId);

    if (!removed) {
      res.status(404).json({
        success: false,
        error: { code: 'MAPPING_NOT_FOUND', message: 'No mapping found for this Teams user ID' },
      });
      return;
    }

    res.json({
      success: true,
      data: { teamsUserId, removed: true },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// Message Activity Handler (internal)
// Processes DM messages and @mentions → creates agent tasks
// ============================================================================

async function handleMessageActivity(
  activity: any,
  serviceUrl: string,
  conversationId: string,
  fromId: string,
): Promise<void> {
  if (!serviceUrl || !conversationId || !fromId) {
    return;
  }

  // Check if this is an Adaptive Card Action.Submit (button click).
  // Teams sends Action.Submit as a 'message' activity with card data in activity.value.
  if (activity.value && typeof activity.value === 'object') {
    const { action, shortId } = activity.value;
    if (action && shortId && (action === 'approve' || action === 'deny')) {
      await handleCardSubmitApproval(activity.value, serviceUrl, conversationId);
      return;
    }
  }

  // Strip @mention tags from text (Teams wraps in <at>BotName</at>)
  const rawText = activity.text || '';
  const cleanText = rawText.replace(/<at>[^<]*<\/at>/gi, '').trim();

  if (!cleanText) {
    await sendMessage(
      serviceUrl,
      conversationId,
      'Send me a task and I\'ll work on it! For example: "Find apartments in Denver CO under $2000"\n\nTip: Type "clear" to reset conversation memory.',
    );
    return;
  }

  // Handle "clear" command — reset conversation memory
  if (cleanText.toLowerCase() === 'clear') {
    const memoryCleared = await clearTeamsConversationMemory(conversationId);
    await sendMessage(
      serviceUrl,
      conversationId,
      memoryCleared
        ? '✓ Conversation memory cleared. I\'ve forgotten our previous conversations.'
        : '✓ No conversation memory to clear.',
    );
    logger.info('Teams clear command executed', { conversationId: conversationId.slice(0, 20), memoryCleared });
    return;
  }

  logger.info('Teams message event processing', {
    fromId: fromId.slice(0, 20),
    conversationId: conversationId.slice(0, 20),
    textLength: cleanText.length,
  });

  // Resolve Teams user to DAT agent
  const mapping = await resolveMapping(fromId);
  if (!mapping) {
    await sendMessage(
      serviceUrl,
      conversationId,
      `Your Teams account isn't linked to a DAT agent yet.\n\nAsk your admin to register your Teams user ID: ${fromId}`,
    );
    return;
  }

  // Update mapping with latest serviceUrl + conversationId (they can change per Azure region)
  // This is fire-and-forget — don't block the message flow
  updateMappingServiceUrl(fromId, serviceUrl, conversationId).catch(() => {});

  // Send "Working on it..." and capture activity ID for streaming
  const statusActivityId = await sendMessage(serviceUrl, conversationId, 'Working on it...');

  // Create task and set up result delivery
  const result = await createTaskAndDeliver(
    serviceUrl,
    conversationId,
    cleanText,
    mapping.organizationDid,
    statusActivityId,
  );

  if (result) {
    logger.info('Teams message task created', {
      fromId: fromId.slice(0, 20),
      taskId: result.taskId,
      goalLength: cleanText.length,
    });
  }
}

/**
 * Update a mapping's serviceUrl and conversationId.
 * Teams serviceUrl varies by Azure region and can change between messages.
 */
async function updateMappingServiceUrl(
  teamsUserId: string,
  serviceUrl: string,
  conversationId: string,
): Promise<void> {
  const RedisModule = require('ioredis');
  const RedisClass = (RedisModule as any).default || RedisModule;
  const redis = new RedisClass(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const raw = await redis.get(`dat:teams:mapping:${teamsUserId}`);
    if (!raw) return;

    const mapping = JSON.parse(raw);
    // Only update if changed
    if (mapping.serviceUrl !== serviceUrl || mapping.conversationId !== conversationId) {
      mapping.serviceUrl = serviceUrl;
      mapping.conversationId = conversationId;
      await redis.set(`dat:teams:mapping:${teamsUserId}`, JSON.stringify(mapping));
      logger.debug('Updated Teams mapping serviceUrl', { teamsUserId: teamsUserId.slice(0, 20) });
    }
  } catch {
    // Non-critical — ignore
  } finally {
    await redis.quit();
  }
}

export { router as teamsRoutes };
