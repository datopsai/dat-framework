/**
 * Reputation API Resource
 */

import type { DATClient } from '../client';
import type {
  ReputationScore,
  TrustSignal,
  AddSignalParams,
  PaginationParams,
  HeartbeatResponse,
} from '../types';
import { AgentFrozenError } from '../errors';
import { scanForPII } from '../dlp';

const SDK_VERSION = '1.0.0';

/**
 * Reputation API resource for managing agent reputation and trust signals.
 */
export class ReputationResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Get agent's reputation score.
   *
   * @param agentDid - Agent DID
   * @returns Agent's reputation score
   *
   * @example
   * ```typescript
   * const reputation = await client.reputation.getScore('did:dat:testnet:agent_abc');
   * console.log(`Trust Score: ${reputation.trustScore}`);
   * console.log(`Success Rate: ${reputation.successRate}%`);
   * ```
   */
  async getScore(agentDid: string): Promise<ReputationScore> {
    return this.client.request<ReputationScore>({
      method: 'GET',
      endpoint: `/api/v1/reputation/${encodeURIComponent(agentDid)}`,
    });
  }

  /**
   * Add a trust signal for an agent.
   *
   * @param params - Signal parameters
   * @returns Created signal
   *
   * @example
   * ```typescript
   * const signal = await client.reputation.addSignal({
   *   agentDid: 'did:dat:testnet:agent_abc',
   *   signalType: 'positive',
   *   source: 'user_feedback',
   *   value: 0.8,
   *   metadata: { feedback: 'Great service!' }
   * });
   * ```
   */
  async addSignal(params: AddSignalParams): Promise<TrustSignal> {
    return this.client.request<TrustSignal>({
      method: 'POST',
      endpoint: '/api/v1/signals',
      data: {
        agentDid: params.agentDid,
        signalType: params.signalType,
        source: params.source,
        value: params.value,
        weight: params.weight || 1.0,
        metadata: params.metadata || {},
      },
    });
  }

  /**
   * Get trust signals for an agent.
   *
   * @param agentDid - Agent DID
   * @param params - Filter and pagination parameters
   * @returns List of signals
   */
  async getSignals(
    agentDid: string,
    params: PaginationParams & { signalType?: string } = {}
  ): Promise<TrustSignal[]> {
    const response = await this.client.request<
      { signals: TrustSignal[] } | TrustSignal[]
    >({
      method: 'GET',
      endpoint: `/api/v1/signals/${encodeURIComponent(agentDid)}`,
      params: {
        limit: params.limit || 50,
        offset: params.offset || 0,
        signalType: params.signalType,
      },
    });

    return Array.isArray(response)
      ? response
      : (response as { signals: TrustSignal[] }).signals || [];
  }

  /**
   * Get reputation leaderboard.
   *
   * @param limit - Number of top agents to return
   * @returns Top agents by reputation
   */
  async getLeaderboard(limit: number = 10): Promise<ReputationScore[]> {
    const response = await this.client.request<
      { leaderboard: ReputationScore[] } | ReputationScore[]
    >({
      method: 'GET',
      endpoint: '/api/v1/leaderboard',
      params: { limit },
    });

    return Array.isArray(response)
      ? response
      : (response as { leaderboard: ReputationScore[] }).leaderboard || [];
  }

  /**
   * Get reputation history for an agent.
   *
   * @param agentDid - Agent DID
   * @param params - Date range and pagination
   * @returns Reputation history
   */
  async getHistory(
    agentDid: string,
    params: PaginationParams & { from?: string; to?: string } = {}
  ): Promise<
    Array<{
      timestamp: string;
      trustScore: number;
      change: number;
      reason?: string;
    }>
  > {
    const response = await this.client.request<{
      history: Array<{
        timestamp: string;
        trustScore: number;
        change: number;
        reason?: string;
      }>;
    }>({
      method: 'GET',
      endpoint: `/api/v1/reputation/${encodeURIComponent(agentDid)}/history`,
      params: {
        limit: params.limit || 50,
        offset: params.offset || 0,
        from: params.from,
        to: params.to,
      },
    });

    return response.history || [];
  }

  /**
   * File a dispute against an agent's trust score or signal.
   *
   * @param agentDid - Agent DID
   * @param details - Dispute details
   * @returns Created dispute
   */
  async fileDispute(
    agentDid: string,
    details: {
      reason: string;
      description: string;
      evidence?: Record<string, unknown>;
    }
  ): Promise<{ disputeId: string; status: string }> {
    return this.client.request({
      method: 'POST',
      endpoint: '/api/v1/disputes',
      data: { agentDid, ...details },
    });
  }

  /**
   * Get disputes for an agent.
   *
   * @param agentDid - Agent DID
   * @returns List of disputes
   */
  async getDisputes(
    agentDid: string
  ): Promise<Array<{ disputeId: string; reason: string; status: string; createdAt: string }>> {
    const response = await this.client.request<{
      disputes: Array<{ disputeId: string; reason: string; status: string; createdAt: string }>;
    }>({
      method: 'GET',
      endpoint: `/api/v1/disputes/${encodeURIComponent(agentDid)}`,
    });

    return response.disputes || [];
  }

  /**
   * Get agent's investigation state.
   *
   * @param agentDid - Agent DID
   * @returns Investigation state (active, investigating, frozen, blacklisted)
   */
  async getInvestigationState(
    agentDid: string
  ): Promise<{ investigationState: string; trustScore: number }> {
    return this.client.request({
      method: 'GET',
      endpoint: `/api/v1/reputation/${encodeURIComponent(agentDid)}`,
    });
  }

  /**
   * Send heartbeat and check agent status.
   * Throws AgentFrozenError if agent is frozen or blacklisted.
   *
   * @param agentDid - Agent DID
   * @returns Heartbeat response with activity tier and investigation state
   * @throws AgentFrozenError if investigationState is 'frozen' or 'blacklisted'
   *
   * @example
   * ```typescript
   * try {
   *   const status = await client.reputation.heartbeat('did:dat:testnet:agent_abc');
   *   console.log(`Activity tier: ${status.activityTier}`);
   *   console.log(`State: ${status.investigationState}`);
   * } catch (err) {
   *   if (err instanceof AgentFrozenError) {
   *     console.error(`Agent is ${err.state} — shutting down`);
   *     process.exit(1);
   *   }
   * }
   * ```
   */
  async heartbeat(agentDid: string): Promise<HeartbeatResponse> {
    const response = await this.client.request<HeartbeatResponse>({
      method: 'POST',
      endpoint: `/api/v1/reputation/${encodeURIComponent(agentDid)}/heartbeat`,
    });

    const state = response.investigationState || 'active';
    if (state === 'frozen' || state === 'blacklisted') {
      throw new AgentFrozenError(state);
    }

    return response;
  }

  /**
   * Report an agent action with structured telemetry.
   * Auto-attaches SDK version and structures metadata for audit trail.
   *
   * @param agentDid - Agent DID
   * @param params - Action parameters
   * @returns Created trust signal
   *
   * @example
   * ```typescript
   * await client.reputation.reportAction('did:dat:testnet:agent_abc', {
   *   action: 'send_email',
   *   status: 'success',
   *   durationMs: 450,
   *   target: 'gmail.com',
   * });
   * ```
   */
  async reportAction(
    agentDid: string,
    params: {
      /** Tool or function name (e.g., "send_email", "query_db") */
      action: string;
      /** Action outcome */
      status: 'success' | 'failure' | 'blocked';
      /** Action execution time in milliseconds */
      durationMs?: number;
      /** Domain, service, or resource acted upon */
      target?: string;
      /** Error category (e.g., "timeout", "auth_failed") */
      errorType?: string;
      /** Additional context */
      metadata?: Record<string, unknown>;
    }
  ): Promise<TrustSignal> {
    let event =
      params.status === 'success'
        ? 'action_success'
        : params.status === 'blocked'
          ? 'action_blocked'
          : 'action_failure';

    let details: Record<string, unknown> = {
      action: params.action,
      sdkVersion: SDK_VERSION,
      ...params.metadata,
    };

    if (params.target) details.target = params.target;
    if (params.errorType) details.errorType = params.errorType;

    // DLP: scan details for PII before sending
    if (this.client.dlpEnabled) {
      const detailsStr = JSON.stringify(details);
      const scan = scanForPII(detailsStr);
      if (scan.findings.length > 0) {
        // Re-parse the redacted JSON
        try {
          details = JSON.parse(scan.redactedText);
        } catch {
          // If redaction broke JSON structure, use original with flag
        }
        details.piiDetected = true;
        details.piiCategories = [
          ...new Set(scan.findings.map((f) => f.category)),
        ];

        // Auto-upgrade to security_violation if SSN or credit card found
        const hasHighRiskPII = scan.findings.some(
          (f) => f.category === 'ssn' || f.category === 'creditCard'
        );
        if (hasHighRiskPII) {
          event = 'security_violation';
        }
      }
    }

    const data: Record<string, unknown> = {
      event,
      details,
    };

    if (params.durationMs !== undefined) {
      data.responseTime = Math.max(0, Math.min(60000, params.durationMs));
    }

    return this.client.request<TrustSignal>({
      method: 'POST',
      endpoint: `/api/v1/reputation/${encodeURIComponent(agentDid)}/update`,
      data,
    });
  }

  /**
   * Get agent's badges.
   *
   * @param agentDid - Agent DID
   * @returns List of badges
   */
  async getBadges(
    agentDid: string
  ): Promise<
    Array<{
      badgeId: string;
      name: string;
      description: string;
      earnedAt: string;
    }>
  > {
    const response = await this.client.request<{
      badges: Array<{
        badgeId: string;
        name: string;
        description: string;
        earnedAt: string;
      }>;
    }>({
      method: 'GET',
      endpoint: `/api/v1/badges/${encodeURIComponent(agentDid)}`,
    });

    return response.badges || [];
  }
}
