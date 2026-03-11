/**
 * Agents API Resource
 */

import type { DATClient } from '../client';
import type {
  Agent,
  AgentCard,
  RegisterAgentParams,
  PaginationParams,
} from '../types';
import { VerificationStatus } from '../types';

/**
 * Agents API resource for managing AI agent registration and lifecycle.
 */
export class AgentsResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Register a new agent with the DAT Platform.
   *
   * @param params - Agent registration parameters
   * @returns The registered agent with DID and API key
   *
   * @example
   * ```typescript
   * const agent = await client.agents.register({
   *   name: 'Shopping Assistant',
   *   description: 'AI agent for product search',
   *   capabilities: ['search', 'purchase'],
   *   providerOrganization: 'ACME Corp'
   * });
   * console.log(agent.did);
   * ```
   */
  async register(params: RegisterAgentParams): Promise<Agent> {
    const payload = {
      name: params.name,
      description: params.description,
      version: params.version || '1.0.0',
      capabilities: params.capabilities || [],
      provider: {
        organization: params.providerOrganization || 'Unknown',
        contactEmail: params.providerEmail,
        website: params.providerWebsite,
      },
      endpoints: params.endpoints,
    };

    return this.client.request<Agent>({
      method: 'POST',
      endpoint: '/api/v1/agents',
      data: payload,
    });
  }

  /**
   * Get an agent by DID.
   *
   * @param did - Agent's Decentralized Identifier
   * @returns The agent details
   */
  async get(did: string): Promise<Agent> {
    return this.client.request<Agent>({
      method: 'GET',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}`,
    });
  }

  /**
   * List agents.
   *
   * @param params - Pagination and filter parameters
   * @returns List of agents
   */
  async list(
    params: PaginationParams & { verificationStatus?: VerificationStatus } = {}
  ): Promise<Agent[]> {
    const response = await this.client.request<{ agents: Agent[] } | Agent[]>({
      method: 'GET',
      endpoint: '/api/v1/agents',
      params: {
        limit: params.limit || 50,
        offset: params.offset || 0,
        verificationStatus: params.verificationStatus,
      },
    });

    return Array.isArray(response)
      ? response
      : (response as { agents: Agent[] }).agents || [];
  }

  /**
   * Update an agent.
   *
   * @param did - Agent DID
   * @param updates - Fields to update
   * @returns Updated agent
   */
  async update(
    did: string,
    updates: Partial<{
      name: string;
      description: string;
      capabilities: string[];
      endpoints: Record<string, string>;
    }>
  ): Promise<Agent> {
    return this.client.request<Agent>({
      method: 'PUT',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}`,
      data: updates,
    });
  }

  /**
   * Delete an agent.
   *
   * @param did - Agent DID
   * @returns True if deleted
   */
  async delete(did: string): Promise<boolean> {
    await this.client.request({
      method: 'DELETE',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}`,
    });
    return true;
  }

  /**
   * Request agent verification.
   *
   * @param did - Agent DID
   * @param level - Verification level
   * @param attestations - Supporting attestations
   * @returns Verification result
   */
  async verify(
    did: string,
    level: 'basic' | 'standard' | 'enhanced' | 'maximum' = 'basic',
    attestations: Array<{
      type: string;
      issuer: string;
      certificateUrl?: string;
    }> = []
  ): Promise<{
    verified: boolean;
    verificationId: string;
    expiresAt: string;
  }> {
    return this.client.request({
      method: 'POST',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}/verify`,
      data: { level, attestations },
    });
  }

  /**
   * Get agent's Agent Card.
   *
   * @param did - Agent DID
   * @returns The agent's card
   */
  async getCard(did: string): Promise<AgentCard> {
    return this.client.request<AgentCard>({
      method: 'GET',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}/card`,
    });
  }

  /**
   * Rotate agent's API key.
   *
   * @param did - Agent DID
   * @returns New API key
   */
  async rotateApiKey(did: string): Promise<string> {
    const response = await this.client.request<{ apiKey: string }>({
      method: 'POST',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}/rotate-key`,
    });
    return response.apiKey;
  }

  /**
   * Disable an agent (kill switch).
   *
   * @param did - Agent DID
   * @param reason - Reason for disabling
   * @returns True if disabled
   */
  async disable(did: string, reason?: string): Promise<boolean> {
    await this.client.request({
      method: 'POST',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}/disable`,
      data: { reason },
    });
    return true;
  }

  /**
   * Enable a disabled agent.
   *
   * @param did - Agent DID
   * @returns True if enabled
   */
  async enable(did: string): Promise<boolean> {
    await this.client.request({
      method: 'POST',
      endpoint: `/api/v1/agents/${encodeURIComponent(did)}/enable`,
    });
    return true;
  }

  // =========================================================================
  // DID Operations
  // =========================================================================

  /**
   * Resolve a DID to its DID Document.
   *
   * @param did - The DID to resolve
   * @returns DID Document with resolution metadata
   *
   * @example
   * ```typescript
   * const doc = await client.agents.resolveDid('did:dat:testnet:agent_abc');
   * console.log(doc.verificationMethod);
   * ```
   */
  async resolveDid(did: string): Promise<Record<string, unknown>> {
    return this.client.request({
      method: 'GET',
      endpoint: `/api/v1/did/${encodeURIComponent(did)}`,
    });
  }

  /**
   * Update a DID Document (e.g., rotate verification methods).
   *
   * @param did - The DID to update
   * @param updates - DID Document updates
   * @returns Updated DID Document
   */
  async updateDid(
    did: string,
    updates: {
      verificationMethod?: Array<Record<string, unknown>>;
      service?: Array<Record<string, unknown>>;
      capabilityInvocation?: string[];
      capabilityDelegation?: string[];
    }
  ): Promise<Record<string, unknown>> {
    return this.client.request({
      method: 'PUT',
      endpoint: `/api/v1/did/${encodeURIComponent(did)}`,
      data: updates,
    });
  }

  /**
   * Deactivate a DID (irreversible).
   *
   * @param did - The DID to deactivate
   * @returns Deactivation confirmation
   */
  async deactivateDid(did: string): Promise<{ deactivated: boolean }> {
    return this.client.request({
      method: 'DELETE',
      endpoint: `/api/v1/did/${encodeURIComponent(did)}`,
    });
  }
}
