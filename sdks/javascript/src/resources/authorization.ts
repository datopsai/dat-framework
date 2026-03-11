/**
 * Authorization API Resource
 */

import type { DATClient } from '../client';
import type {
  AuthorizationResult,
  CheckAuthorizationParams,
  ActionType,
} from '../types';

/**
 * Authorization API resource for checking and managing authorizations.
 */
export class AuthorizationResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Check if an action is authorized.
   *
   * @param params - Authorization check parameters
   * @returns Authorization decision
   *
   * @example
   * ```typescript
   * const result = await client.authorization.check({
   *   agentDid: 'did:dat:testnet:agent_abc',
   *   actionType: 'transaction',
   *   actionName: 'purchase',
   *   amount: 99.99
   * });
   *
   * if (result.allowed) {
   *   console.log('Action authorized!');
   * } else if (result.requiresStepUp) {
   *   console.log(`Step-up auth required: ${result.stepUpMethod}`);
   * } else {
   *   console.log(`Denied: ${result.reason}`);
   * }
   * ```
   */
  async check(params: CheckAuthorizationParams): Promise<AuthorizationResult> {
    const payload = {
      agentDid: params.agentDid,
      action: {
        type:
          typeof params.actionType === 'string'
            ? params.actionType
            : (params.actionType as ActionType),
        name: params.actionName,
        amount: params.amount,
        target: params.target,
        parameters: params.parameters,
      },
      context: params.context,
    };

    return this.client.request<AuthorizationResult>({
      method: 'POST',
      endpoint: '/api/v1/authorize',
      data: payload,
    });
  }

  /**
   * Create an authorization policy.
   *
   * @param params - Policy parameters
   * @returns Created policy
   */
  async createPolicy(params: {
    name: string;
    description?: string;
    policyRego: string;
    appliesToAgents?: string[];
    appliesToActions?: string[];
    priority?: number;
  }): Promise<{
    policyId: string;
    name: string;
    enabled: boolean;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: '/api/v1/policies',
      data: {
        name: params.name,
        description: params.description,
        policyRego: params.policyRego,
        appliesToAgents: params.appliesToAgents || ['*'],
        appliesToActions: params.appliesToActions || ['*'],
        priority: params.priority || 0,
      },
    });
  }

  /**
   * Get a policy by ID.
   *
   * @param policyId - Policy ID
   * @returns Policy details
   */
  async getPolicy(policyId: string): Promise<{
    policyId: string;
    name: string;
    description?: string;
    policyRego: string;
    appliesToAgents: string[];
    appliesToActions: string[];
    priority: number;
    enabled: boolean;
  }> {
    return this.client.request({
      method: 'GET',
      endpoint: `/api/v1/policies/${encodeURIComponent(policyId)}`,
    });
  }

  /**
   * List policies.
   *
   * @returns List of policies
   */
  async listPolicies(): Promise<
    Array<{
      policyId: string;
      name: string;
      priority: number;
      enabled: boolean;
    }>
  > {
    const response = await this.client.request<{
      policies: Array<{
        policyId: string;
        name: string;
        priority: number;
        enabled: boolean;
      }>;
    }>({
      method: 'GET',
      endpoint: '/api/v1/policies',
    });
    return response.policies || [];
  }

  /**
   * Update a policy.
   *
   * @param policyId - Policy ID
   * @param updates - Fields to update
   * @returns Updated policy
   */
  async updatePolicy(
    policyId: string,
    updates: Partial<{
      name: string;
      description: string;
      policyRego: string;
      appliesToAgents: string[];
      appliesToActions: string[];
      priority: number;
      enabled: boolean;
    }>
  ): Promise<{ policyId: string; name: string; enabled: boolean }> {
    return this.client.request({
      method: 'PUT',
      endpoint: `/api/v1/policies/${encodeURIComponent(policyId)}`,
      data: updates,
    });
  }

  /**
   * Delete a policy.
   *
   * @param policyId - Policy ID
   * @returns True if deleted
   */
  async deletePolicy(policyId: string): Promise<boolean> {
    await this.client.request({
      method: 'DELETE',
      endpoint: `/api/v1/policies/${encodeURIComponent(policyId)}`,
    });
    return true;
  }

  /**
   * Test a policy against a hypothetical request.
   *
   * @param policyId - Policy ID
   * @param testInput - Test input
   * @returns Policy evaluation result
   */
  async testPolicy(
    policyId: string,
    testInput: {
      agentDid: string;
      actionType: string;
      actionName: string;
      amount?: number;
      context?: Record<string, unknown>;
    }
  ): Promise<{
    allowed: boolean;
    reason?: string;
    evaluationTimeMs: number;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: `/api/v1/policies/${encodeURIComponent(policyId)}/test`,
      data: testInput,
    });
  }
}
