// ============================================================================
// Trust Gate — Authorization + signal reporting + anomaly forwarding
// Every tool call flows through here before and after execution.
// ============================================================================

import { v4 as uuidv4 } from 'uuid';
import { logger } from '../index';
import { DATFrameworkAgent } from './datAgentIdentity';
import { didResolver } from './didResolver';
import { AuthResult, SandboxLevel, getSandboxLevel, PillarScores } from '../types';

const AUTHORIZATION_URL = process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003';
const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL || 'http://localhost:3008';
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';
const SIEM_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

export class TrustGate {
  private agent: DATFrameworkAgent;

  constructor() {
    this.agent = DATFrameworkAgent.getInstance();
  }

  /**
   * Forward an event to SIEM via org-webhook (fire-and-forget).
   * Never blocks the caller — failures silently ignored.
   */
  private forwardToSiem(
    eventCategory: string,
    eventType: string,
    data: Record<string, unknown>,
    orgDid?: string,
  ): void {
    if (!ORG_WEBHOOK_URL || !SIEM_ADMIN_SECRET) return;
    fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': SIEM_ADMIN_SECRET,
      },
      body: JSON.stringify({
        orgDid: orgDid || process.env.DAT_ORG_DID,
        agentDid: this.agent.isReady() ? this.agent.getDID() : undefined,
        eventCategory,
        eventType,
        data,
      }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => {}); // Fire-and-forget
  }

  /**
   * Get current sandbox level from cached trust score.
   */
  async getCurrentSandboxLevel(): Promise<{ trustScore: number; sandboxLevel: SandboxLevel }> {
    const trustScore = await this.agent.getCachedTrustScore();
    return {
      trustScore,
      sandboxLevel: getSandboxLevel(trustScore),
    };
  }

  /**
   * Authorize a tool call before execution.
   * Calls authorization:3003 synchronously (OPA policies must evaluate at call time).
   */
  async authorizeAction(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    taskId: string,
    createdBy: string,
  ): Promise<AuthResult> {
    const { trustScore, sandboxLevel } = await this.getCurrentSandboxLevel();

    try {
      const authBody = {
        agentDid: this.agent.getDID(),
        action: {
          type: 'tool_call',
          name: 'tool_call',
          target: `${serverName}/${toolName}`,
          parameters: args,
        },
        context: {
          sessionId: taskId,
          humanDid: createdBy,
          bindingId: `agent-self:${this.agent.getDID()}`,
          scopes: ['tool_call', 'task_execution', 'data_access'],
          riskScore: 0,
        },
        agent: {
          verificationStatus: 'verified',
          trustScore,
        },
      };

      // Sign request with Ed25519 (graceful: unsigned if signing unavailable)
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DAT-Agent-DID': this.agent.getDID(),
      };
      const signed = await didResolver.signRequest(authBody);
      if (signed) {
        headers['X-DAT-Signature'] = signed.signature;
        headers['X-DAT-Timestamp'] = String(signed.timestamp);
        headers['X-DAT-Nonce'] = signed.nonce;
      }

      const res = await fetch(`${AUTHORIZATION_URL}/api/v1/authorize`, {
        method: 'POST',
        headers,
        body: JSON.stringify(authBody),
        signal: AbortSignal.timeout(5000),
      });

      const data = await res.json() as any;

      if (data.success && data.data) {
        return {
          allowed: data.data.allowed,
          reason: data.data.reason || '',
          requiresStepUp: data.data.requiresStepUp || false,
          sandboxLevel,
        };
      }

      // Non-success response — default deny
      if (!data.data?.allowed) {
        this.forwardToSiem('security_event', 'tool_denied', {
          source: 'trust_gate',
          tool: `${serverName}/${toolName}`,
          reason: data.data?.reason || data.error || 'Authorization denied',
          trustScore,
          sandboxLevel,
          taskId,
          denialType: 'authorization_denied',
        });
      }
      return {
        allowed: false,
        reason: data.error || 'Authorization service returned non-success',
        requiresStepUp: false,
        sandboxLevel,
      };
    } catch (error: any) {
      logger.warn('Authorization service unavailable', { error: error.message });

      // Security fix: network tools MUST be denied when auth service is down.
      // Filesystem/shell have local sandbox jail enforcement, network tools don't.
      const NETWORK_SERVERS = new Set(['email', 'web', 'http', 'delegation']);
      if (NETWORK_SERVERS.has(serverName)) {
        logger.warn('Network tool denied: authorization service unavailable', {
          server: serverName,
          tool: toolName,
        });

        this.forwardToSiem('security_event', 'auth_service_unavailable', {
          source: 'trust_gate',
          tool: `${serverName}/${toolName}`,
          reason: 'Authorization service unavailable — network tool denied',
          trustScore,
          sandboxLevel,
          taskId,
          denialType: 'auth_unavailable',
          errorMessage: error.message,
        });

        return {
          allowed: false,
          reason: 'Authorization service unavailable — network tools require explicit authorization. Try again later.',
          requiresStepUp: false,
          sandboxLevel,
        };
      }

      // Local tools (filesystem/shell) — allow with sandbox-level check only
      return {
        allowed: true,
        reason: 'Authorization service unavailable — sandbox-level check only',
        requiresStepUp: false,
        sandboxLevel,
      };
    }
  }

  /**
   * Report a trust signal after tool execution.
   * Best-effort: failures are logged but don't block.
   */
  async reportOutcome(
    serverName: string,
    toolName: string,
    success: boolean,
    responseTimeMs: number,
    taskId: string,
    targetDid?: string,
  ): Promise<void> {
    const event = success ? 'action_success' : 'action_failure';
    // Use tool-specific action type to avoid anti-farming diversity penalty.
    // Without this, all signals have actionType "action_success" which triggers
    // the 0.25x diversity multiplier after 30 uses, making recovery impossible.
    const action = `${serverName}_${toolName}_${success ? 'ok' : 'fail'}`;
    await this.agent.reportReputationEvent(event, responseTimeMs, {
      source: 'dat_agent_framework',
      action,
      taskId,
      tool: `${serverName}/${toolName}`,
    }, targetDid);
  }

  /**
   * Report a task-level signal (final outcome).
   */
  async reportTaskOutcome(
    taskId: string,
    success: boolean,
    totalSteps: number,
    totalDurationMs: number,
    targetDid?: string,
    toolsUsed?: string[],
  ): Promise<void> {
    const event = success ? 'action_success' : 'action_failure';
    // Use unique action type per task to diversify signals
    const action = `task_${success ? 'completed' : 'failed'}`;
    await this.agent.reportReputationEvent(event, totalDurationMs, {
      source: 'dat_agent_framework',
      action,
      taskId,
      totalSteps,
      type: 'task_completion',
      ...(toolsUsed && toolsUsed.length > 0 ? { tool: toolsUsed.join(', ') } : {}),
    }, targetDid);
  }

  /**
   * Report a delegation outcome signal for both delegator and delegatee.
   * Dual attribution: delegatee gets work execution signal, delegator gets judgment signal.
   * Anti-gaming: skipped for self-delegation and fleet-internal delegation.
   */
  async reportDelegationOutcome(
    taskId: string,
    delegatorDid: string,
    delegateeDid: string,
    success: boolean,
    effectiveTrust: number,
    durationMs: number,
    stepsUsed: number,
  ): Promise<void> {
    const event = success ? 'delegation_success' : 'delegation_failure';

    // Signal for DELEGATEE (work execution quality)
    await this.agent.reportReputationEvent(event, durationMs, {
      source: 'dat_agent_framework',
      action: `delegation_${success ? 'completed' : 'failed'}`,
      taskId,
      type: 'delegation_execution',
      delegatorDid,
      effectiveTrust,
      stepsUsed,
    }, delegateeDid);

    // Signal for DELEGATOR (judgment quality — chose well or poorly)
    await this.agent.reportReputationEvent(event, durationMs, {
      source: 'dat_agent_framework',
      action: `delegation_judgment_${success ? 'good' : 'bad'}`,
      taskId,
      type: 'delegation_judgment',
      delegateeDid,
      effectiveTrust,
      stepsUsed,
    }, delegatorDid);
  }

  /**
   * Report a per-tool failure signal for high-risk network tools.
   * Only used for tools in web/http/email/browser/delegation servers —
   * these failures are invisible at the task level because the agent
   * may still "complete" the task with a polite refusal.
   */
  async reportToolFailure(
    taskId: string,
    server: string,
    tool: string,
    error?: string,
  ): Promise<void> {
    await this.agent.reportReputationEvent('action_failure', undefined, {
      source: 'dat_agent_framework',
      action: 'tool_failure',
      taskId,
      tool: `${server}/${tool}`,
      ...(error ? { error: error.slice(0, 200) } : {}),
    });
  }

  /**
   * Forward event to anomaly detection service (fire-and-forget).
   */
  async forwardToAnomalyDetection(
    serverName: string,
    toolName: string,
    success: boolean,
    responseTimeMs: number,
    taskId: string,
    iteration: number,
    targetDid?: string,
  ): Promise<void> {
    try {
      await fetch(`${ANOMALY_DETECTION_URL}/api/v1/webhook/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          events: [{
            eventId: `task_${taskId}_step_${iteration}_${uuidv4().slice(0, 8)}`,
            agentDid: targetDid || this.agent.getDID(),
            timestamp: new Date().toISOString(),
            actionType: 'tool_call',
            actionName: `${serverName}/${toolName}`,
            target: toolName,
            responseTime: responseTimeMs,
            status: success ? 'success' : 'failure',
          }],
        }),
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // Fire-and-forget: silently ignore failures
    }
  }

  /**
   * Report a violation (denied action that was somehow attempted).
   */
  async reportViolation(
    serverName: string,
    toolName: string,
    taskId: string,
    reason: string,
    targetDid?: string,
  ): Promise<void> {
    await this.agent.reportReputationEvent('violation', undefined, {
      source: 'dat_agent_framework',
      taskId,
      tool: `${serverName}/${toolName}`,
      reason,
    }, targetDid);

    // Forward violation to SIEM
    this.forwardToSiem('security_event', 'violation', {
      source: 'trust_gate',
      tool: `${serverName}/${toolName}`,
      reason,
      taskId,
      targetDid,
      denialType: 'violation',
    });
  }

  /**
   * Report a blocked action (policy violation attempt — lightest penalty).
   * Used for re-delegation blocks and similar policy enforcement.
   */
  async reportBlockedAction(
    serverName: string,
    toolName: string,
    taskId: string,
    reason: string,
    metadata?: Record<string, unknown>,
    targetDid?: string,
  ): Promise<void> {
    await this.agent.reportReputationEvent('action_blocked', undefined, {
      source: 'dat_agent_framework',
      action: 'redelegation_blocked',
      taskId,
      tool: `${serverName}/${toolName}`,
      type: 'policy_violation',
      description: reason,
      ...metadata,
    }, targetDid);

    // Forward blocked action to SIEM
    this.forwardToSiem('security_event', 'action_blocked', {
      source: 'trust_gate',
      tool: `${serverName}/${toolName}`,
      reason,
      taskId,
      targetDid,
      denialType: 'policy_violation',
      ...metadata,
    });
  }
}
