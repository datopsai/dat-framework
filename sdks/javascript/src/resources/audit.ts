/**
 * Audit API Resource
 */

import type { DATClient } from '../client';
import type { AuditLog, PaginationParams } from '../types';

/**
 * Audit API resource for accessing audit logs and compliance reports.
 */
export class AuditResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Get audit logs for an agent.
   *
   * @param agentDid - Agent DID
   * @param params - Filter and pagination parameters
   * @returns Audit log entries
   *
   * @example
   * ```typescript
   * const logs = await client.audit.getLogs('did:dat:testnet:agent_abc', {
   *   eventType: 'transaction',
   *   from: '2026-01-01',
   *   to: '2026-01-31'
   * });
   *
   * for (const log of logs) {
   *   console.log(`${log.timestamp}: ${log.action} - ${log.result}`);
   * }
   * ```
   */
  async getLogs(
    agentDid: string,
    params: PaginationParams & {
      eventType?: string;
      from?: string;
      to?: string;
    } = {}
  ): Promise<AuditLog[]> {
    const response = await this.client.request<{ logs: AuditLog[] } | AuditLog[]>({
      method: 'GET',
      endpoint: `/api/v1/audit/${encodeURIComponent(agentDid)}`,
      params: {
        limit: params.limit || 100,
        offset: params.offset || 0,
        eventType: params.eventType,
        from: params.from,
        to: params.to,
      },
    });

    return Array.isArray(response)
      ? response
      : (response as { logs: AuditLog[] }).logs || [];
  }

  /**
   * Get a specific audit log entry.
   *
   * @param logId - Log ID
   * @returns Audit log entry
   */
  async getLog(logId: string): Promise<AuditLog> {
    return this.client.request<AuditLog>({
      method: 'GET',
      endpoint: `/api/v1/audit/log/${encodeURIComponent(logId)}`,
    });
  }

  /**
   * Verify audit log integrity (hash chain).
   *
   * @param agentDid - Agent DID
   * @returns Integrity verification result
   *
   * @example
   * ```typescript
   * const result = await client.audit.verifyIntegrity('did:dat:testnet:agent_abc');
   * console.log(`Integrity verified: ${result.verified}`);
   * if (!result.verified) {
   *   console.log(`Issues: ${result.issues.join(', ')}`);
   * }
   * ```
   */
  async verifyIntegrity(agentDid: string): Promise<{
    verified: boolean;
    totalLogs: number;
    verifiedLogs: number;
    issues: string[];
    verifiedAt: string;
  }> {
    return this.client.request({
      method: 'GET',
      endpoint: `/api/v1/audit/${encodeURIComponent(agentDid)}/verify`,
    });
  }

  /**
   * Export audit logs.
   *
   * @param agentDid - Agent DID
   * @param params - Export parameters
   * @returns Export data
   */
  async export(
    agentDid: string,
    params: {
      format?: 'json' | 'csv';
      from?: string;
      to?: string;
      eventType?: string;
    } = {}
  ): Promise<{
    downloadUrl: string;
    expiresAt: string;
    format: string;
    totalRecords: number;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: `/api/v1/audit/${encodeURIComponent(agentDid)}/export`,
      data: {
        format: params.format || 'json',
        from: params.from,
        to: params.to,
        eventType: params.eventType,
      },
    });
  }

  /**
   * Get audit statistics for an agent.
   *
   * @param agentDid - Agent DID
   * @param params - Date range
   * @returns Audit statistics
   */
  async getStats(
    agentDid: string,
    params: { from?: string; to?: string } = {}
  ): Promise<{
    totalEvents: number;
    eventsByType: Record<string, number>;
    eventsByResult: Record<string, number>;
    avgEventsPerDay: number;
  }> {
    return this.client.request({
      method: 'GET',
      endpoint: `/api/v1/audit/${encodeURIComponent(agentDid)}/stats`,
      params: {
        from: params.from,
        to: params.to,
      },
    });
  }

  /**
   * Search audit logs across all agents.
   *
   * @param query - Search query
   * @param params - Search parameters
   * @returns Matching audit logs
   */
  async search(
    query: string,
    params: PaginationParams & {
      from?: string;
      to?: string;
      eventType?: string;
    } = {}
  ): Promise<AuditLog[]> {
    const response = await this.client.request<{ logs: AuditLog[] }>({
      method: 'GET',
      endpoint: '/api/v1/audit/search',
      params: {
        q: query,
        limit: params.limit || 50,
        offset: params.offset || 0,
        from: params.from,
        to: params.to,
        eventType: params.eventType,
      },
    });

    return response.logs || [];
  }

  /**
   * Create a compliance report.
   *
   * @param params - Report parameters
   * @returns Generated report
   */
  async createReport(params: {
    agentDids?: string[];
    reportType: 'summary' | 'detailed' | 'compliance';
    from: string;
    to: string;
    format?: 'pdf' | 'json';
  }): Promise<{
    reportId: string;
    downloadUrl: string;
    generatedAt: string;
    expiresAt: string;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: '/api/v1/audit/report',
      data: params,
    });
  }
}
