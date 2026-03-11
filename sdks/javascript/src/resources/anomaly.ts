/**
 * Anomaly Detection API Resource
 */

import type { DATClient } from '../client';
import type { AnomalyResult, DetectAnomalyParams, PaginationParams } from '../types';

/**
 * Anomaly Detection API resource for detecting anomalous agent behavior.
 */
export class AnomalyResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Check if an event is anomalous.
   *
   * @param params - Detection parameters
   * @returns Anomaly detection result
   *
   * @example
   * ```typescript
   * const result = await client.anomaly.detect({
   *   agentDid: 'did:dat:testnet:agent_abc',
   *   eventType: 'api_call',
   *   action: 'data_export',
   *   parameters: { records: 10000 },
   *   context: { time: '03:00', location: 'unknown' }
   * });
   *
   * if (result.isAnomalous) {
   *   console.log(`Anomaly detected! Risk: ${result.riskScore}`);
   *   console.log(`Recommendation: ${result.recommendation}`);
   * }
   * ```
   */
  async detect(params: DetectAnomalyParams): Promise<AnomalyResult> {
    return this.client.request<AnomalyResult>({
      method: 'POST',
      endpoint: '/api/v1/anomaly/detect',
      data: {
        agentDid: params.agentDid,
        eventType: params.eventType,
        action: params.action,
        parameters: params.parameters || {},
        context: params.context || {},
      },
    });
  }

  /**
   * Get anomaly detection history for an agent.
   *
   * @param agentDid - Agent DID
   * @param params - Pagination parameters
   * @returns Historical anomaly results
   */
  async getHistory(
    agentDid: string,
    params: PaginationParams = {}
  ): Promise<AnomalyResult[]> {
    const response = await this.client.request<
      { history: AnomalyResult[] } | AnomalyResult[]
    >({
      method: 'GET',
      endpoint: `/api/v1/anomaly/history/${encodeURIComponent(agentDid)}`,
      params: {
        limit: params.limit || 50,
        offset: params.offset || 0,
      },
    });

    return Array.isArray(response)
      ? response
      : (response as { history: AnomalyResult[] }).history || [];
  }

  /**
   * Get anomaly detection service status.
   *
   * @returns Service status including model info
   */
  async getStatus(): Promise<{
    status: string;
    modelTrained: boolean;
    lastTrainedAt?: string;
    eventsProcessed: number;
    config: {
      isolationForestWeight: number;
      autoencoderWeight: number;
      lstmWeight: number;
    };
  }> {
    return this.client.request({
      method: 'GET',
      endpoint: '/api/v1/anomaly/status',
    });
  }

  /**
   * Trigger model training.
   *
   * @param force - Force retraining even if model is current
   * @returns Training result
   */
  async train(force: boolean = false): Promise<{
    status: string;
    message: string;
    trainedAt?: string;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: '/api/v1/anomaly/train/auto',
      data: { force },
    });
  }

  /**
   * Get active alerts.
   *
   * @param params - Filter parameters
   * @returns List of active alerts
   */
  async getAlerts(
    params: PaginationParams & {
      severity?: 'low' | 'medium' | 'high' | 'critical';
      agentDid?: string;
    } = {}
  ): Promise<
    Array<{
      alertId: string;
      agentDid: string;
      severity: string;
      type: string;
      message: string;
      createdAt: string;
      acknowledged: boolean;
    }>
  > {
    const response = await this.client.request<{
      alerts: Array<{
        alertId: string;
        agentDid: string;
        severity: string;
        type: string;
        message: string;
        createdAt: string;
        acknowledged: boolean;
      }>;
    }>({
      method: 'GET',
      endpoint: '/api/v1/anomaly/alerts',
      params: {
        limit: params.limit || 50,
        offset: params.offset || 0,
        severity: params.severity,
        agentDid: params.agentDid,
      },
    });

    return response.alerts || [];
  }

  /**
   * Acknowledge an alert.
   *
   * @param alertId - Alert ID
   * @param note - Optional note
   * @returns True if acknowledged
   */
  async acknowledgeAlert(alertId: string, note?: string): Promise<boolean> {
    const requestOptions: {
      method: string;
      endpoint: string;
      data?: Record<string, unknown>;
    } = {
      method: 'POST',
      endpoint: `/api/v1/anomaly/alerts/${encodeURIComponent(alertId)}/acknowledge`,
    };

    if (note) {
      requestOptions.data = { note };
    }

    await this.client.request(requestOptions);
    return true;
  }

  /**
   * Get agent's risk profile.
   *
   * @param agentDid - Agent DID
   * @returns Risk profile
   */
  async getRiskProfile(agentDid: string): Promise<{
    agentDid: string;
    overallRisk: number;
    riskCategory: 'low' | 'medium' | 'high' | 'critical';
    factors: Array<{
      name: string;
      score: number;
      trend: 'increasing' | 'stable' | 'decreasing';
    }>;
    recentAnomalies: number;
    recommendations: string[];
    assessedAt: string;
  }> {
    return this.client.request({
      method: 'GET',
      endpoint: `/api/v1/anomaly/risk/${encodeURIComponent(agentDid)}`,
    });
  }

  /**
   * Report a false positive.
   *
   * @param anomalyId - Anomaly ID
   * @param reason - Reason for false positive
   * @returns Report confirmation
   */
  async reportFalsePositive(
    anomalyId: string,
    reason: string
  ): Promise<{
    reportId: string;
    status: string;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: `/api/v1/anomaly/${encodeURIComponent(anomalyId)}/false-positive`,
      data: { reason },
    });
  }
}
