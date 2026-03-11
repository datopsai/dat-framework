/**
 * Bindings API Resource
 */

import type { DATClient } from '../client';
import type { Binding, CreateBindingParams, PaginationParams } from '../types';

/**
 * Bindings API resource for managing human-agent bindings.
 */
export class BindingsResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Create a human-agent binding.
   *
   * @param params - Binding creation parameters
   * @returns The created binding
   *
   * @example
   * ```typescript
   * const binding = await client.bindings.create({
   *   humanDid: 'did:dat:testnet:human_xyz',
   *   agentDid: 'did:dat:testnet:agent_abc',
   *   scopes: ['search', 'purchase'],
   *   spendingLimit: 500,
   *   expiresInDays: 30
   * });
   * ```
   */
  async create(params: CreateBindingParams): Promise<Binding> {
    const payload: Record<string, unknown> = {
      humanDid: params.humanDid,
      agentDid: params.agentDid,
      scopes: params.scopes,
      verificationMethod: params.verificationMethod || 'basic',
      expiresInDays: params.expiresInDays || 30,
    };

    if (params.spendingLimit !== undefined) {
      payload['spendingLimits'] = {
        maxAmount: params.spendingLimit,
        currency: params.spendingCurrency || 'USD',
        period: params.spendingPeriod || 'daily',
      };
    }

    return this.client.request<Binding>({
      method: 'POST',
      endpoint: '/api/v1/bindings',
      data: payload,
    });
  }

  /**
   * Get a binding by ID.
   *
   * @param bindingId - Binding ID
   * @returns The binding details
   */
  async get(bindingId: string): Promise<Binding> {
    return this.client.request<Binding>({
      method: 'GET',
      endpoint: `/api/v1/bindings/${encodeURIComponent(bindingId)}`,
    });
  }

  /**
   * List bindings.
   *
   * @param params - Filter and pagination parameters
   * @returns List of bindings
   */
  async list(
    params: PaginationParams & { agentDid?: string; humanDid?: string } = {}
  ): Promise<Binding[]> {
    const response = await this.client.request<
      { bindings: Binding[] } | Binding[]
    >({
      method: 'GET',
      endpoint: '/api/v1/bindings',
      params: {
        limit: params.limit || 50,
        offset: params.offset || 0,
        agentDid: params.agentDid,
        humanDid: params.humanDid,
      },
    });

    return Array.isArray(response)
      ? response
      : (response as { bindings: Binding[] }).bindings || [];
  }

  /**
   * Revoke a binding.
   *
   * @param bindingId - Binding ID
   * @param reason - Reason for revocation
   * @returns True if revoked
   */
  async revoke(bindingId: string, reason?: string): Promise<boolean> {
    const requestOptions: {
      method: string;
      endpoint: string;
      data?: Record<string, unknown>;
    } = {
      method: 'DELETE',
      endpoint: `/api/v1/bindings/${encodeURIComponent(bindingId)}`,
    };

    if (reason) {
      requestOptions.data = { reason };
    }

    await this.client.request(requestOptions);
    return true;
  }

  /**
   * Verify a binding with challenge-response.
   *
   * @param bindingId - Binding ID
   * @param challenge - Challenge string
   * @param response - Response to challenge
   * @returns Verification result with session token
   */
  async verify(
    bindingId: string,
    challenge: string,
    response: string
  ): Promise<{ verified: boolean; sessionToken?: string }> {
    return this.client.request({
      method: 'POST',
      endpoint: `/api/v1/bindings/${encodeURIComponent(bindingId)}/verify`,
      data: { challenge, response },
    });
  }

  /**
   * Get bindings for a specific agent.
   *
   * @param agentDid - Agent DID
   * @param params - Pagination parameters
   * @returns List of bindings
   */
  async getByAgent(
    agentDid: string,
    params: PaginationParams = {}
  ): Promise<Binding[]> {
    return this.list({ ...params, agentDid });
  }

  /**
   * Get bindings for a specific human.
   *
   * @param humanDid - Human DID
   * @param params - Pagination parameters
   * @returns List of bindings
   */
  async getByHuman(
    humanDid: string,
    params: PaginationParams = {}
  ): Promise<Binding[]> {
    return this.list({ ...params, humanDid });
  }

  /**
   * Update spending limits for a binding.
   *
   * @param bindingId - Binding ID
   * @param limits - New spending limits
   * @returns Updated binding
   */
  async updateSpendingLimits(
    bindingId: string,
    limits: {
      maxAmount: number;
      currency?: string;
      period?: string;
    }
  ): Promise<Binding> {
    return this.client.request<Binding>({
      method: 'PUT',
      endpoint: `/api/v1/bindings/${encodeURIComponent(bindingId)}/limits`,
      data: {
        spendingLimits: {
          maxAmount: limits.maxAmount,
          currency: limits.currency || 'USD',
          period: limits.period || 'daily',
        },
      },
    });
  }
}
