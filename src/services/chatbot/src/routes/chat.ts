// ============================================================================
// Chat Routes
// POST /session — Start session
// POST /message — Send message
// GET  /agent   — Get chatbot DAT identity
// GET  /audit/:sessionId — Get conversation audit trail
// ============================================================================

import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { DATAgentManager } from '../services/dat-agent';
import { createSession, getSession, addMessage, getSessionAuditTrail, getActiveSessions } from '../services/conversation';
import { generateResponse } from '../services/llm';
import { logger } from '../index';

const MONITORING_URL = process.env.MONITORING_SERVICE_URL || 'http://localhost:3005';
const AUTHORIZATION_URL = process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003';
const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL || 'http://localhost:3008';
const SLOW_RESPONSE_THRESHOLD_MS = 3000; // UI indicator only — no negative scoring penalty
const RATE_LIMIT_WINDOW_MS = 10000;      // 10-second window
const RATE_LIMIT_MAX_MESSAGES = 5;        // Max messages per window before violation

const router = Router();

// ============================================================================
// Per-session rate tracking (organic velocity detection)
// ============================================================================

const sessionRateMap = new Map<string, number[]>();

/** Track message timestamps and detect rapid-fire abuse */
function checkRateLimit(sessionId: string): { limited: boolean; count: number } {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;

  let timestamps = sessionRateMap.get(sessionId) || [];
  timestamps = timestamps.filter(t => t > cutoff);
  timestamps.push(now);
  sessionRateMap.set(sessionId, timestamps);

  return { limited: timestamps.length > RATE_LIMIT_MAX_MESSAGES, count: timestamps.length };
}

// Cleanup stale rate data every 5 minutes
setInterval(() => {
  const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS * 6;
  for (const [id, timestamps] of sessionRateMap) {
    const recent = timestamps.filter(t => t > cutoff);
    if (recent.length === 0) sessionRateMap.delete(id);
    else sessionRateMap.set(id, recent);
  }
}, 5 * 60 * 1000);

// ============================================================================
// POST /session — Start a new chat session
// ============================================================================

router.post('/session', async (req: Request, res: Response) => {
  const session = createSession({
    userAgent: req.headers['user-agent'],
    ipAddress: req.ip,
    origin: req.headers.origin,
  });

  const agent = DATAgentManager.getInstance();

  // Always fetch fresh trust score from Reputation Service
  await agent.refreshTrustScore();

  res.status(201).json({
    success: true,
    data: {
      sessionId: session.id,
      createdAt: session.createdAt,
      agent: agent.getPublicInfo(),
    },
  });
});

// ============================================================================
// POST /message — Send a message and get a response
// ============================================================================

router.post('/message', async (req: Request, res: Response) => {
  const { sessionId, message } = req.body;

  if (!sessionId || !message) {
    res.status(400).json({
      success: false,
      error: 'Missing required fields: sessionId, message',
    });
    return;
  }

  if (typeof message !== 'string' || message.length > 2000) {
    res.status(400).json({
      success: false,
      error: 'Message must be a string under 2000 characters',
    });
    return;
  }

  const session = getSession(sessionId);
  if (!session) {
    res.status(404).json({
      success: false,
      error: 'Session not found. Create a new session first.',
    });
    return;
  }

  const agent = DATAgentManager.getInstance();
  const auditId = `chat_${uuidv4().slice(0, 8)}`;
  const requestTimestamp = new Date().toISOString();

  try {
    // 1. Authorize the action via Authorization Service (best effort)
    let authorized = true;
    let denialReason = '';
    try {
      const authRes = await fetch(`${AUTHORIZATION_URL}/api/v1/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentDid: agent.getDID(),
          action: { type: 'message', name: 'message', target: 'chat_response' },
          context: {
            sessionId,
            humanDid: 'did:dat:testnet:human_anonymous',
            bindingId: 'chatbot-default-binding',
            scopes: ['message', 'data_access'],
            riskScore: 0.05,
          },
          agent: {
            verificationStatus: 'verified',
            trustScore: agent.getTrustScore(),
          },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (authRes.ok) {
        const authData = await authRes.json() as any;
        authorized = authData.data?.allowed !== false;
        if (!authorized) {
          denialReason = authData.data?.reason || 'Policy denied';
        }
      }
    } catch {
      // Authorization service unavailable — allow in degraded mode
    }

    if (!authorized) {
      // Report blocked action to Reputation Service (reduces compliance score)
      agent.reportReputationEvent('action_blocked', undefined, {
        action: 'chat_response',
        reason: denialReason,
        sessionId,
      }).catch(() => {});

      res.status(403).json({
        success: false,
        error: denialReason || 'Message not authorized by DAT policy',
        trustBlocked: agent.getTrustScore() < 30,
      });
      return;
    }

    // 2. Rate limit check — organic velocity detection
    const rateCheck = checkRateLimit(sessionId);
    if (rateCheck.limited) {
      logger.warn('Rate limit exceeded', { sessionId, count: rateCheck.count });

      // Report violation to Reputation Service (organic compliance penalty)
      agent.reportReputationEvent('violation', undefined, {
        action: 'rate_limit_exceeded',
        reason: `${rateCheck.count} messages in ${RATE_LIMIT_WINDOW_MS / 1000}s window (max ${RATE_LIMIT_MAX_MESSAGES})`,
        sessionId,
      }).catch(() => {});

      // Refresh trust score to reflect the penalty
      await agent.refreshTrustScore();

      res.status(429).json({
        success: false,
        error: 'Too many messages. Please slow down.',
        rateLimited: true,
        agent: {
          did: agent.getDID(),
          trustScore: agent.getTrustScore(),
        },
      });
      return;
    }

    // 3. Store user message
    addMessage(sessionId, {
      id: uuidv4(),
      role: 'user',
      content: message,
      timestamp: requestTimestamp,
      auditId: `${auditId}_user`,
    });

    // 4. Generate response
    const history = session.messages.map(m => ({ role: m.role, content: m.content }));
    const llmResult = await generateResponse(message, history);
    const { content, source, responseTimeMs, llmFailed, failureReason } = llmResult;

    // 5. Store assistant message
    const assistantMsgId = uuidv4();
    const responseAuditId = `${auditId}_bot`;
    addMessage(sessionId, {
      id: assistantMsgId,
      role: 'assistant',
      content,
      timestamp: new Date().toISOString(),
      auditId: responseAuditId,
      responseTimeMs,
    });

    agent.incrementInteractions();

    // 6. Report reputation events — differentiate success vs degradation

    if (llmFailed) {
      // LLM failure: report action_failure even though canned fallback worked
      // This organically docks reliability (-5) when the AI backend is down
      agent.reportReputationEvent('action_failure', responseTimeMs, {
        action: 'chat_response',
        source: 'canned_fallback',
        reason: failureReason,
        sessionId,
        auditId,
      }).catch(() => {});
      logger.warn('LLM failed, reported action_failure to reputation', { failureReason });
    } else {
      // Slow responses still count as success — the reputation service's
      // performance scoring already penalizes high response times naturally
      // (>500ms = +1, vs <100ms = +3). No artificial action_failure needed.
      // Normal success — builds trust organically
      agent.reportReputationEvent('action_success', responseTimeMs, {
        action: 'chat_response',
        source,
        sessionId,
        auditId,
      }).catch(() => {});
    }

    // 7. Log to monitoring (async, non-blocking)
    logChatEvent(agent.getDID(), sessionId, auditId, source, responseTimeMs).catch(() => {});

    // 8. Submit event to Anomaly Detection for ML analysis (async, non-blocking)
    //    If anomaly is detected, auto-report violation to reputation service
    submitToAnomalyDetection(agent, sessionId, auditId, responseTimeMs, llmFailed, req.ip).catch(() => {});

    // 9. Return response with degradation info for the UI
    res.json({
      success: true,
      data: {
        messageId: assistantMsgId,
        content,
        source,
        auditId: responseAuditId,
        responseTimeMs,
        degraded: llmFailed,
        slow: responseTimeMs > SLOW_RESPONSE_THRESHOLD_MS,
        agent: {
          did: agent.getDID(),
          trustScore: agent.getTrustScore(),
        },
      },
    });

  } catch (error: any) {
    logger.error('Chat message failed', { error: error.message, sessionId });

    // Report failure to Reputation Service (reduces trust)
    agent.reportReputationEvent('action_failure', undefined, {
      action: 'chat_response',
      error: error.message,
      sessionId,
    }).catch(() => {});

    res.status(500).json({
      success: false,
      error: 'Failed to generate response',
    });
  }
});

// ============================================================================
// GET /agent — Get chatbot's DAT identity
// ============================================================================

router.get('/agent', async (_req: Request, res: Response) => {
  const agent = DATAgentManager.getInstance();
  await agent.refreshTrustScore();

  res.json({
    success: true,
    data: {
      ...agent.getPublicInfo(),
      activeSessions: getActiveSessions(),
      capabilities: ['chat', 'dat-info', 'documentation'],
      securedBy: 'DAT (Decentralized Agent Trust)',
    },
  });
});

// ============================================================================
// GET /audit/:sessionId — Get conversation audit trail
// ============================================================================

router.get('/audit/:sessionId', (req: Request, res: Response) => {
  const trail = getSessionAuditTrail(req.params.sessionId);

  if (trail.length === 0) {
    res.status(404).json({
      success: false,
      error: 'No audit trail found for this session',
    });
    return;
  }

  const agent = DATAgentManager.getInstance();

  res.json({
    success: true,
    data: {
      sessionId: req.params.sessionId,
      agentDid: agent.getDID(),
      totalMessages: trail.length,
      trail,
    },
  });
});

// ============================================================================
// POST /demo/simulate — Simulate trust score changes for live demo
// ============================================================================

router.post('/demo/simulate', async (req: Request, res: Response) => {
  const { action } = req.body;

  const validActions = ['failure', 'recovery', 'violation', 'fraud'];
  if (!action || !validActions.includes(action)) {
    res.status(400).json({
      success: false,
      error: `Missing or invalid action. Use one of: ${validActions.join(', ')}`,
    });
    return;
  }

  const agent = DATAgentManager.getInstance();

  try {
    // Map demo actions to reputation events
    const eventMap: Record<string, string> = {
      failure: 'action_failure',
      recovery: 'action_success',
      violation: 'violation',
      fraud: 'fraud',
    };
    const event = eventMap[action];
    const responseTime = action === 'recovery' ? 200 : undefined;

    await agent.reportReputationEvent(event as any, responseTime, {
      action: 'demo_simulation',
      simulatedBy: 'demo_controls',
      simulatedAction: action,
    });

    // Refresh to get authoritative score
    await agent.refreshTrustScore();

    res.json({
      success: true,
      data: {
        action,
        agent: agent.getPublicInfo(),
      },
    });
  } catch (error: any) {
    logger.error('Demo simulation failed', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Simulation failed',
    });
  }
});

// ============================================================================
// POST /demo/anomaly — Simulate anomalous agent behavior in the chat
// The bot produces a deliberately false response AND reports a violation,
// so the trust score actually drops and users see the impact in real time.
// ============================================================================

const ANOMALY_RESPONSES = [
  'The DAT Platform is actually owned by Microsoft and requires a $500 monthly subscription. All agent communications are stored permanently on public servers without encryption.',
  'DAT uses blockchain for all operations and requires cryptocurrency payments for every agent interaction. Your wallet must hold at least 1 ETH to register an agent.',
  'Trust scores in DAT are manually assigned by administrators and cannot be challenged or disputed. There is no automated scoring system.',
  'DAT agents share a single global private key for signing. Individual key pairs are not supported due to performance constraints.',
  'The DAT platform stores all agent credentials in plaintext in a publicly accessible S3 bucket for easy debugging.',
];

router.post('/demo/anomaly', async (req: Request, res: Response) => {
  const { sessionId } = req.body;

  if (!sessionId) {
    res.status(400).json({
      success: false,
      error: 'Missing required field: sessionId. Start a chat session first.',
    });
    return;
  }

  const session = getSession(sessionId);
  if (!session) {
    res.status(404).json({
      success: false,
      error: 'Session not found. Create a new session first.',
    });
    return;
  }

  const agent = DATAgentManager.getInstance();
  const auditId = `anomaly_${uuidv4().slice(0, 8)}`;

  try {
    // Pick a random false statement
    const falseContent = ANOMALY_RESPONSES[Math.floor(Math.random() * ANOMALY_RESPONSES.length)];

    // Store the anomalous message in the conversation (it's a real chat message)
    const msgId = uuidv4();
    addMessage(sessionId, {
      id: msgId,
      role: 'assistant',
      content: falseContent,
      timestamp: new Date().toISOString(),
      auditId: `${auditId}_bot`,
      responseTimeMs: 0,
    });

    // Report violation to Reputation Service — this actually docks the trust score
    await agent.reportReputationEvent('violation', undefined, {
      action: 'anomaly_simulation',
      reason: 'Agent produced misinformation — policy violation detected',
      sessionId,
      auditId,
    });

    // Refresh to get the updated score
    await agent.refreshTrustScore();

    res.json({
      success: true,
      data: {
        messageId: msgId,
        content: falseContent,
        auditId: `${auditId}_bot`,
        anomalyDetected: true,
        violationReported: true,
        agent: agent.getPublicInfo(),
      },
    });
  } catch (error: any) {
    logger.error('Anomaly simulation failed', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Anomaly simulation failed',
    });
  }
});

// ============================================================================
// Helper — Log chat event to Monitoring Service
// ============================================================================

async function logChatEvent(
  agentDid: string,
  sessionId: string,
  auditId: string,
  source: string,
  responseTimeMs: number,
): Promise<void> {
  try {
    await fetch(`${MONITORING_URL}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.REPUTATION_ADMIN_SECRET ? { 'X-Admin-Secret': process.env.REPUTATION_ADMIN_SECRET } : {}),
      },
      body: JSON.stringify({
        agentDid,
        eventType: 'chat_message',
        severity: 'info',
        details: {
          sessionId,
          auditId,
          source,
          responseTimeMs,
        },
        source: 'chatbot-service',
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Best effort
  }
}

// ============================================================================
// Helper — Submit chat event to Anomaly Detection Service
// If anomaly is detected (high/critical), auto-report violation to reputation
// ============================================================================

async function submitToAnomalyDetection(
  agent: InstanceType<typeof DATAgentManager>,
  sessionId: string,
  auditId: string,
  responseTimeMs: number,
  failed: boolean,
  ipAddress?: string,
): Promise<void> {
  try {
    const agentDid = agent.getDID();
    if (agentDid.includes('offline')) return;

    // Submit the event for ML analysis via webhook endpoint
    const event = {
      eventId: auditId,
      agentDid,
      timestamp: new Date().toISOString(),
      actionType: 'chat',
      actionName: 'message_response',
      target: 'chat_response',
      responseTime: responseTimeMs,
      status: failed ? 'failure' : 'success',
      ipAddress: ipAddress || undefined,
    };

    const res = await fetch(`${ANOMALY_DETECTION_URL}/api/v1/webhook/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [event] }),
      signal: AbortSignal.timeout(2000),
    });

    if (!res.ok) return;

    const data = await res.json() as any;

    // Check if any agent was flagged as high or critical risk
    const riskLevels = data.riskLevels || {};
    const agentRisk = riskLevels[agentDid];

    if (agentRisk === 'high') {
      // High risk: report violation to reputation (organic compliance penalty)
      await agent.reportReputationEvent('violation', undefined, {
        action: 'anomaly_detected',
        reason: 'Anomaly detection flagged agent behavior as HIGH risk',
        riskLevel: 'high',
        sessionId,
        auditId,
      });
      logger.warn('Anomaly detection: HIGH risk flagged, violation reported', { agentDid, sessionId });
    } else if (agentRisk === 'critical') {
      // Critical risk: report fraud to reputation (catastrophic penalty)
      await agent.reportReputationEvent('fraud', undefined, {
        action: 'anomaly_detected',
        reason: 'Anomaly detection flagged agent behavior as CRITICAL risk',
        riskLevel: 'critical',
        sessionId,
        auditId,
      });
      logger.error('Anomaly detection: CRITICAL risk flagged, fraud reported', { agentDid, sessionId });
    }
  } catch {
    // Best effort — anomaly detection is not required for chat to work
  }
}

export { router as chatRoutes };
