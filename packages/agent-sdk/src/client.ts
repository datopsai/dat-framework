// ============================================================================
// DAT Agent SDK - Main Client
// ============================================================================

import { DATSigner } from './signer';
import {
  DATError,
  NetworkError,
  ValidationError,
  createErrorFromResponse,
} from './errors';
import {
  generateNonce,
  getCurrentTimestamp,
  withRetry,
  mergeHeaders,
} from './utils';
import {
  DEFAULT_ENDPOINTS,
  TIMEOUT_DEFAULTS,
  RETRY_DEFAULTS,
  DAT_HEADER_NAMES,
} from './constants';
import type {
  DATClientConfig,
  AgentCard,
  Binding,
  Session,
  AuthorizationRequest,
  AuthorizationResponse,
  ApiResponse,
  DATHeaders,
  ActionRequest,
  AgentEvent,
  ReputationScore,
  // Credentials
  CreateCredentialInput,
  UpdateCredentialInput,
  CredentialResponse,
  CredentialListResponse,
  // Webhooks
  CreateWebhookInput,
  UpdateWebhookInput,
  WebhookResponse,
  WebhookListResponse,
  WebhookDeliveryResponse,
  WebhookDeliveryListResponse,
} from './types';

/**
 * DID format validation regex
 * Valid format: did:dat:(mainnet|testnet|local):(agent|human|org)_[a-zA-Z0-9]+
 * This prevents injection attacks via malicious DID strings
 */
const DID_REGEX = /^did:dat:(mainnet|testnet|local):(agent|human|org|verifier)_[a-zA-Z0-9]+$/;

/**
 * Validate a DID string to prevent injection attacks
 */
function validateDid(did: string, fieldName: string): void {
  if (!did || typeof did !== 'string') {
    throw new ValidationError(`${fieldName} is required and must be a string`);
  }
  if (!DID_REGEX.test(did)) {
    throw new ValidationError(
      `Invalid ${fieldName} format. Expected: did:dat:<network>:<type>_<id>`,
      { details: { field: fieldName, pattern: DID_REGEX.source } }
    );
  }
}

/**
 * Main DAT Client for interacting with the DAT Platform
 */
export class DATClient {
  private readonly config: Required<
    Pick<DATClientConfig, 'baseUrl' | 'agentDid' | 'timeout' | 'debug'>
  > &
    DATClientConfig;
  private readonly signer: DATSigner;
  private readonly fetchFn: typeof fetch;

  constructor(config: DATClientConfig) {
    // SECURITY: Validate agentDid before storing to prevent injection attacks
    validateDid(config.agentDid, 'agentDid');

    this.config = {
      timeout: TIMEOUT_DEFAULTS.default,
      debug: false,
      network: 'testnet',
      retry: RETRY_DEFAULTS,
      ...config,
      baseUrl: config.baseUrl || DEFAULT_ENDPOINTS[config.network || 'testnet'],
    };

    this.signer = new DATSigner(config.agentDid, config.privateKey);
    this.fetchFn = config.fetch || fetch;
  }

  // =========================================================================
  // Identity Operations
  // =========================================================================

  /**
   * Get agent identity and card information
   */
  async getAgent(agentDid?: string): Promise<AgentCard> {
    const did = agentDid || this.config.agentDid;
    // SECURITY: Validate DID if passed as parameter to prevent injection
    if (agentDid) {
      validateDid(agentDid, 'agentDid');
    }
    const response = await this.request<AgentCard>('GET', `/api/v1/agents/${did}`);
    return response;
  }

  /**
   * Update agent card information
   */
  async updateAgentCard(updates: Partial<AgentCard>): Promise<AgentCard> {
    const response = await this.request<AgentCard>(
      'PUT',
      `/api/v1/agents/${this.config.agentDid}/card`,
      updates
    );
    return response;
  }

  /**
   * Request agent verification
   */
  async requestVerification(
    level: 'basic' | 'standard' | 'enhanced' | 'maximum',
    attestations?: Array<{ type: string; issuer: string; certificateUrl?: string }>
  ): Promise<{ verificationId: string; status: string }> {
    const response = await this.request<{ verificationId: string; status: string }>(
      'POST',
      `/api/v1/agents/${this.config.agentDid}/verify`,
      { level, attestations }
    );
    return response;
  }

  /**
   * Resolve a DID to its document
   */
  async resolveDid(did: string): Promise<Record<string, unknown>> {
    const response = await this.request<Record<string, unknown>>(
      'GET',
      `/api/v1/did/${did}`
    );
    return response;
  }

  // =========================================================================
  // Binding Operations
  // =========================================================================

  /**
   * Create a new human-agent binding
   */
  async createBinding(params: {
    humanDid: string;
    scopes: string[];
    expiresAt: Date;
    spendingLimits?: {
      maxAmount: number;
      currency: string;
      period: string;
    };
    verificationMethod?: string;
  }): Promise<Binding> {
    const response = await this.request<Binding>('POST', '/api/v1/bindings', {
      ...params,
      agentDid: this.config.agentDid,
    });
    return response;
  }

  /**
   * Get binding details
   */
  async getBinding(bindingId: string): Promise<Binding> {
    const response = await this.request<Binding>(
      'GET',
      `/api/v1/bindings/${bindingId}`
    );
    return response;
  }

  /**
   * Revoke a binding
   */
  async revokeBinding(bindingId: string): Promise<{ revoked: boolean }> {
    const response = await this.request<{ revoked: boolean }>(
      'DELETE',
      `/api/v1/bindings/${bindingId}`
    );
    return response;
  }

  /**
   * Create a session from a binding
   */
  async createSession(bindingId: string): Promise<Session> {
    const response = await this.request<Session>('POST', '/api/v1/sessions', {
      bindingId,
      agentDid: this.config.agentDid,
    });
    return response;
  }

  /**
   * Record consent
   */
  async recordConsent(params: {
    bindingId: string;
    consentType: string;
    description: string;
    dataCategories: string[];
    purposes: string[];
    expiresAt?: Date;
  }): Promise<{ consentId: string }> {
    const response = await this.request<{ consentId: string }>(
      'POST',
      '/api/v1/consent',
      params
    );
    return response;
  }

  /**
   * Create a delegation
   */
  async createDelegation(params: {
    toAgentDid: string;
    scopes: string[];
    expiresAt?: Date;
    limits?: Record<string, unknown>;
  }): Promise<{ delegationId: string; signature: string }> {
    const signature = await this.signer.signDelegation({
      from: this.config.agentDid,
      to: params.toAgentDid,
      scopes: params.scopes,
      expires: params.expiresAt,
      limits: params.limits,
    });

    const response = await this.request<{ delegationId: string; signature: string }>(
      'POST',
      '/api/v1/delegation',
      {
        ...params,
        fromAgentDid: this.config.agentDid,
        signature,
      }
    );
    return response;
  }

  // =========================================================================
  // Authorization Operations
  // =========================================================================

  /**
   * Check if an action is authorized
   */
  async authorize(
    action: ActionRequest,
    context?: {
      humanDid?: string;
      bindingId?: string;
      sessionToken?: string;
    }
  ): Promise<AuthorizationResponse> {
    const request: AuthorizationRequest = {
      agentDid: this.config.agentDid,
      action,
      context: {
        humanDid: context?.humanDid,
        timestamp: getCurrentTimestamp(),
        nonce: generateNonce(),
      },
      bindingId: context?.bindingId,
      sessionToken: context?.sessionToken,
    };

    const response = await this.request<AuthorizationResponse>(
      'POST',
      '/api/v1/authorize',
      request,
      { timeout: TIMEOUT_DEFAULTS.authorization }
    );
    return response;
  }

  /**
   * Batch authorization check
   */
  async authorizeBatch(
    actions: ActionRequest[],
    context?: { humanDid?: string; bindingId?: string }
  ): Promise<AuthorizationResponse[]> {
    const requests = actions.map((action) => ({
      agentDid: this.config.agentDid,
      action,
      context: {
        humanDid: context?.humanDid,
        timestamp: getCurrentTimestamp(),
        nonce: generateNonce(),
      },
      bindingId: context?.bindingId,
    }));

    const response = await this.request<AuthorizationResponse[]>(
      'POST',
      '/api/v1/authorize/batch',
      { requests }
    );
    return response;
  }

  // =========================================================================
  // Monitoring Operations
  // =========================================================================

  /**
   * Log an event
   */
  async logEvent(event: {
    action: ActionRequest;
    result: { status: 'success' | 'failure' | 'blocked'; responseTime: number };
    humanDid?: string;
    sessionId?: string;
    context?: Record<string, unknown>;
  }): Promise<{ eventId: string }> {
    const response = await this.request<{ eventId: string }>(
      'POST',
      '/api/v1/events',
      {
        ...event,
        agentDid: this.config.agentDid,
        timestamp: new Date().toISOString(),
      }
    );
    return response;
  }

  /**
   * Get agent events
   */
  async getEvents(params?: {
    from?: Date;
    to?: Date;
    actionType?: string;
    limit?: number;
  }): Promise<AgentEvent[]> {
    const searchParams = new URLSearchParams();
    if (params?.from) searchParams.set('from', params.from.toISOString());
    if (params?.to) searchParams.set('to', params.to.toISOString());
    if (params?.actionType) searchParams.set('actionType', params.actionType);
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    const query = searchParams.toString();
    const path = `/api/v1/events/${this.config.agentDid}${query ? `?${query}` : ''}`;

    const response = await this.request<AgentEvent[]>('GET', path);
    return response;
  }

  /**
   * Get risk assessment
   */
  async getRiskAssessment(): Promise<{
    riskScore: number;
    riskFactors: Array<{ factor: string; score: number; description: string }>;
    recommendation: 'allow' | 'monitor' | 'block';
  }> {
    const response = await this.request<{
      riskScore: number;
      riskFactors: Array<{ factor: string; score: number; description: string }>;
      recommendation: 'allow' | 'monitor' | 'block';
    }>('GET', `/api/v1/risk/${this.config.agentDid}`);
    return response;
  }

  /**
   * Get reputation score
   */
  async getReputation(agentDid?: string): Promise<ReputationScore> {
    const did = agentDid || this.config.agentDid;
    // SECURITY: Validate DID if passed as parameter to prevent injection
    if (agentDid) {
      validateDid(agentDid, 'agentDid');
    }
    const response = await this.request<ReputationScore>(
      'GET',
      `/api/v1/reputation/${did}`
    );
    return response;
  }

  // =========================================================================
  // Credential Operations
  // =========================================================================

  /**
   * Create a new credential for the agent
   */
  async createCredential(input: CreateCredentialInput): Promise<CredentialResponse> {
    const response = await this.request<CredentialResponse>(
      'POST',
      `/api/v1/agents/${this.config.agentDid}/credentials`,
      input
    );
    return response;
  }

  /**
   * List all credentials for the agent
   */
  async listCredentials(params?: {
    type?: string;
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<CredentialListResponse> {
    const searchParams = new URLSearchParams();
    if (params?.type) searchParams.set('type', params.type);
    if (params?.status) searchParams.set('status', params.status);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    const query = searchParams.toString();
    const path = `/api/v1/agents/${this.config.agentDid}/credentials${query ? `?${query}` : ''}`;

    const response = await this.request<CredentialListResponse>('GET', path);
    return response;
  }

  /**
   * Get a specific credential
   */
  async getCredential(credentialId: string): Promise<CredentialResponse> {
    const response = await this.request<CredentialResponse>(
      'GET',
      `/api/v1/agents/${this.config.agentDid}/credentials/${credentialId}`
    );
    return response;
  }

  /**
   * Update a credential
   */
  async updateCredential(
    credentialId: string,
    input: UpdateCredentialInput
  ): Promise<CredentialResponse> {
    const response = await this.request<CredentialResponse>(
      'PUT',
      `/api/v1/agents/${this.config.agentDid}/credentials/${credentialId}`,
      input
    );
    return response;
  }

  /**
   * Rotate a credential (creates a new one and marks old as rotated)
   */
  async rotateCredential(
    credentialId: string,
    params?: { reason?: string; expiresAt?: string }
  ): Promise<CredentialResponse> {
    const response = await this.request<CredentialResponse>(
      'POST',
      `/api/v1/agents/${this.config.agentDid}/credentials/${credentialId}/rotate`,
      params || {}
    );
    return response;
  }

  /**
   * Revoke a credential
   */
  async revokeCredential(
    credentialId: string,
    reason?: string
  ): Promise<{ revoked: boolean }> {
    const response = await this.request<{ revoked: boolean }>(
      'DELETE',
      `/api/v1/agents/${this.config.agentDid}/credentials/${credentialId}`,
      reason ? { reason } : undefined
    );
    return response;
  }

  // =========================================================================
  // Webhook Operations
  // =========================================================================

  /**
   * Get available webhook event types
   */
  async getWebhookEventTypes(): Promise<{ events: Array<{ type: string; description: string; category: string }> }> {
    const response = await this.request<{ events: Array<{ type: string; description: string; category: string }> }>(
      'GET',
      '/api/v1/webhooks/events'
    );
    return response;
  }

  /**
   * Register a new webhook
   */
  async createWebhook(input: CreateWebhookInput): Promise<WebhookResponse> {
    const response = await this.request<WebhookResponse>(
      'POST',
      `/api/v1/agents/${this.config.agentDid}/webhooks`,
      input
    );
    return response;
  }

  /**
   * List all webhooks for the agent
   */
  async listWebhooks(params?: {
    active?: boolean;
    page?: number;
    limit?: number;
  }): Promise<WebhookListResponse> {
    const searchParams = new URLSearchParams();
    if (params?.active !== undefined) searchParams.set('active', params.active.toString());
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    const query = searchParams.toString();
    const path = `/api/v1/agents/${this.config.agentDid}/webhooks${query ? `?${query}` : ''}`;

    const response = await this.request<WebhookListResponse>('GET', path);
    return response;
  }

  /**
   * Get a specific webhook
   */
  async getWebhook(webhookId: string): Promise<WebhookResponse> {
    const response = await this.request<WebhookResponse>(
      'GET',
      `/api/v1/agents/${this.config.agentDid}/webhooks/${webhookId}`
    );
    return response;
  }

  /**
   * Update a webhook
   */
  async updateWebhook(
    webhookId: string,
    input: UpdateWebhookInput
  ): Promise<WebhookResponse> {
    const response = await this.request<WebhookResponse>(
      'PUT',
      `/api/v1/agents/${this.config.agentDid}/webhooks/${webhookId}`,
      input
    );
    return response;
  }

  /**
   * Delete a webhook
   */
  async deleteWebhook(webhookId: string): Promise<{ deleted: boolean }> {
    const response = await this.request<{ deleted: boolean }>(
      'DELETE',
      `/api/v1/agents/${this.config.agentDid}/webhooks/${webhookId}`
    );
    return response;
  }

  /**
   * Test a webhook by sending a test event
   */
  async testWebhook(webhookId: string): Promise<{
    success: boolean;
    deliveryId: string;
    responseStatus?: number;
    responseTimeMs?: number;
    error?: string;
  }> {
    const response = await this.request<{
      success: boolean;
      deliveryId: string;
      responseStatus?: number;
      responseTimeMs?: number;
      error?: string;
    }>(
      'POST',
      `/api/v1/agents/${this.config.agentDid}/webhooks/${webhookId}/test`
    );
    return response;
  }

  /**
   * Get webhook delivery history
   */
  async getWebhookDeliveries(
    webhookId: string,
    params?: {
      status?: string;
      page?: number;
      limit?: number;
    }
  ): Promise<WebhookDeliveryListResponse> {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set('status', params.status);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    const query = searchParams.toString();
    const path = `/api/v1/agents/${this.config.agentDid}/webhooks/${webhookId}/deliveries${query ? `?${query}` : ''}`;

    const response = await this.request<WebhookDeliveryListResponse>('GET', path);
    return response;
  }

  /**
   * Retry a failed webhook delivery
   */
  async retryWebhookDelivery(
    webhookId: string,
    deliveryId: string
  ): Promise<WebhookDeliveryResponse> {
    const response = await this.request<WebhookDeliveryResponse>(
      'POST',
      `/api/v1/agents/${this.config.agentDid}/webhooks/${webhookId}/deliveries/${deliveryId}/retry`
    );
    return response;
  }

  // =========================================================================
  // DVN Operations (Phase 4)
  // =========================================================================

  async requestDVNVerification(
    level: 'basic' | 'standard' | 'enhanced' | 'maximum',
    attestations?: Array<{ type: string; issuer: string; certificateUrl?: string }>
  ): Promise<{ roundId: string; status: string }> {
    return this.request<{ roundId: string; status: string }>(
      'POST',
      `/api/v1/verification/agents/${this.config.agentDid}/request`,
      { level, attestations, useDVN: true }
    );
  }

  async getVerificationStatus(agentDid?: string): Promise<{
    status: string;
    round?: { id: string; status: string; approvalWeight: number };
    verifiedBy?: string;
  }> {
    const did = agentDid || this.config.agentDid;
    if (agentDid) validateDid(agentDid, 'agentDid');
    return this.request('GET', `/api/v1/verification/agents/${did}/status`);
  }

  // =========================================================================
  // ZK Operations (Phase 4)
  // =========================================================================

  async proveBinding(
    bindingId: string,
    privateWitness: Record<string, unknown>
  ): Promise<{ proofId: string; proof: unknown; publicSignals: string[] }> {
    return this.request('POST', '/api/v1/zk/proofs/generate', {
      circuitId: 'binding_proof',
      agentDid: this.config.agentDid,
      privateInputs: { bindingId, ...privateWitness },
    });
  }

  async proveThreshold(
    type: 'trust_threshold' | 'spending_limit',
    threshold: number,
    privateWitness: Record<string, unknown>
  ): Promise<{ proofId: string; proof: unknown; publicSignals: string[] }> {
    return this.request('POST', '/api/v1/zk/proofs/generate', {
      circuitId: type,
      agentDid: this.config.agentDid,
      privateInputs: { threshold, ...privateWitness },
    });
  }

  async proveOrgMembership(
    orgDid: string,
    privateWitness: Record<string, unknown>
  ): Promise<{ proofId: string; proof: unknown; publicSignals: string[] }> {
    return this.request('POST', '/api/v1/zk/proofs/generate', {
      circuitId: 'org_membership',
      agentDid: this.config.agentDid,
      privateInputs: { orgDid, ...privateWitness },
    });
  }

  async verifyZKProof(
    circuitId: string,
    proof: unknown,
    publicSignals: string[]
  ): Promise<{ valid: boolean }> {
    return this.request('POST', '/api/v1/zk/proofs/verify', {
      circuitId, proof, publicSignals,
    });
  }

  // =========================================================================
  // TEE Operations (Phase 4)
  // =========================================================================

  async attestTEE(
    platform: 'sgx' | 'tdx' | 'sev-snp' | 'trustzone',
    rawQuote: string,
    enclaveInfo?: Record<string, unknown>
  ): Promise<{ attestationId: string; status: string; tcbLevel?: string; expiresAt?: string }> {
    return this.request('POST', '/api/v1/tee/attestations/submit', {
      agentDid: this.config.agentDid,
      platform, rawQuote, enclaveInfo,
    });
  }

  async refreshAttestation(
    attestationId: string,
    rawQuote: string
  ): Promise<{ attestationId: string; status: string; newExpiresAt?: string }> {
    return this.request('POST', `/api/v1/tee/attestations/${attestationId}/refresh`, { rawQuote });
  }

  async getTEEStatus(): Promise<{
    attestations: Array<{ id: string; platform: string; status: string; tcbLevel?: string; expiresAt?: string }>;
  }> {
    return this.request('GET', `/api/v1/tee/attestations?agentDid=${this.config.agentDid}`);
  }

  // =========================================================================
  // Escrow Operations (Phase 4)
  // =========================================================================

  async depositBond(
    amount: number,
    currency: string = 'DAT_CREDIT',
    organizationDid?: string
  ): Promise<{ bondId: string; amount: number; availableAmount: number; status: string }> {
    return this.request('POST', '/api/v1/escrow/bonds/deposit', {
      organizationDid: organizationDid || this.config.agentDid,
      amount, currency,
    });
  }

  async checkEscrow(
    actionType: string,
    actionAmount?: number
  ): Promise<{ sufficient: boolean; availableBond: number; requiredBond: number; bondId?: string }> {
    return this.request('POST', '/api/v1/escrow/check', {
      agentDid: this.config.agentDid,
      actionType, actionAmount,
    });
  }

  async getBondStatus(): Promise<{
    bonds: Array<{ id: string; amount: number; lockedAmount: number; availableAmount: number; status: string }>;
  }> {
    return this.request('GET', `/api/v1/escrow/bonds?agentDid=${this.config.agentDid}`);
  }

  async releaseFunds(escrowId: string): Promise<{ released: boolean; releasedAt?: string }> {
    return this.request('POST', `/api/v1/escrow/${escrowId}/release`);
  }

  // =========================================================================
  // Gateway Operations
  // =========================================================================

  /**
   * Execute an MCP tool call through the DAT gateway
   */
  async mcpToolCall<T = unknown>(
    toolName: string,
    params: Record<string, unknown>,
    context?: { humanDid?: string; sessionToken?: string }
  ): Promise<T> {
    const response = await this.request<T>(
      'POST',
      `/gateway/mcp/v1/tools/${toolName}`,
      params,
      {
        headers: context,
      }
    );
    return response;
  }

  /**
   * Send an A2A message through the DAT gateway
   */
  async a2aMessage<T = unknown>(
    targetAgentDid: string,
    message: Record<string, unknown>,
    context?: { humanDid?: string; sessionToken?: string }
  ): Promise<T> {
    const response = await this.request<T>(
      'POST',
      '/gateway/a2a/v1/message',
      {
        targetAgentDid,
        message,
      },
      { headers: context }
    );
    return response;
  }

  /**
   * Create an A2A task through the DAT gateway
   */
  async a2aTask<T = unknown>(
    targetAgentDid: string,
    task: Record<string, unknown>,
    context?: { humanDid?: string; sessionToken?: string }
  ): Promise<T> {
    const response = await this.request<T>(
      'POST',
      '/gateway/a2a/v1/tasks',
      {
        targetAgentDid,
        task,
      },
      { headers: context }
    );
    return response;
  }

  // =========================================================================
  // Utility Methods
  // =========================================================================

  /**
   * Get the signer instance for manual signing operations
   */
  getSigner(): DATSigner {
    return this.signer;
  }

  /**
   * Get DAT headers for a request
   */
  async getHeaders(
    method: string,
    path: string,
    body?: string,
    context?: { humanDid?: string; sessionToken?: string; bindingId?: string }
  ): Promise<DATHeaders> {
    return this.signer.signRequest(method, path, body, context);
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<boolean> {
    try {
      await this.request<{ status: string }>(
        'GET',
        '/health',
        undefined,
        { timeout: TIMEOUT_DEFAULTS.healthCheck, skipAuth: true }
      );
      return true;
    } catch {
      return false;
    }
  }

  // =========================================================================
  // Internal Request Method
  // =========================================================================

  /**
   * Sanitize headers for debug logging - removes sensitive values
   */
  private sanitizeHeadersForLog(headers: Record<string, string>): Record<string, string> {
    const sensitiveHeaders = [
      'authorization',
      'x-dat-session-token',
      'x-dat-signature',
      'x-api-key',
      'cookie',
    ];

    const sanitized: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (sensitiveHeaders.includes(key.toLowerCase())) {
        sanitized[key] = '[REDACTED]';
      } else {
        sanitized[key] = value;
      }
    }
    return sanitized;
  }

  /**
   * Check if a URL is using HTTPS (or is localhost for development)
   */
  private isSecureUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      // Allow http for localhost/127.0.0.1 in development
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return true;
      }
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: {
      timeout?: number;
      headers?: Record<string, string | undefined>;
      skipAuth?: boolean;
    }
  ): Promise<T> {
    const url = `${this.config.baseUrl}${path}`;
    const bodyString = body ? JSON.stringify(body) : undefined;

    const executeRequest = async (): Promise<T> => {
      // Build headers
      let headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };

      // SECURITY: Enforce HTTPS for API key transmission
      if (this.config.apiKey) {
        if (!this.isSecureUrl(url)) {
          throw new DATError(
            'API key cannot be sent over insecure connection. Use HTTPS.',
            'INSECURE_CONNECTION',
            { details: { url } }
          );
        }
        headers['Authorization'] = `Bearer ${this.config.apiKey}`;
      }

      // Add DAT signing headers
      if (!options?.skipAuth) {
        const datHeaders = await this.signer.signRequest(
          method,
          path,
          bodyString,
          {
            humanDid: options?.headers?.humanDid,
            sessionToken: options?.headers?.sessionToken,
            bindingId: options?.headers?.bindingId,
          }
        );
        headers = mergeHeaders(headers, datHeaders as unknown as Record<string, string>);
      }

      // Add any additional headers
      if (options?.headers) {
        headers = mergeHeaders(
          headers,
          options.headers as Record<string, string>
        );
      }

      // Debug logging (with sanitization to prevent leaking secrets)
      if (this.config.debug) {
        console.log(`[DAT] ${method} ${url}`);
        console.log('[DAT] Headers:', this.sanitizeHeadersForLog(headers));
        // Don't log full body - could contain sensitive data
        if (bodyString) console.log('[DAT] Body length:', bodyString.length, 'bytes');
      }

      // Create abort controller for timeout
      const controller = new AbortController();
      const timeout = options?.timeout || this.config.timeout;
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      try {
        const response = await this.fetchFn(url, {
          method,
          headers,
          body: bodyString,
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        const requestId = response.headers.get(DAT_HEADER_NAMES.REQUEST_ID) || undefined;

        // Parse response
        const contentType = response.headers.get('content-type') || '';
        let data: unknown;

        if (contentType.includes('application/json')) {
          data = await response.json();
        } else {
          data = await response.text();
        }

        if (this.config.debug) {
          console.log(`[DAT] Response ${response.status}:`, data);
        }

        // Handle errors
        if (!response.ok) {
          const errorBody = data as {
            code?: string;
            message?: string;
            details?: Record<string, unknown>;
          };
          throw createErrorFromResponse(response.status, errorBody, requestId);
        }

        // Handle wrapped API response
        if (
          typeof data === 'object' &&
          data !== null &&
          'success' in data &&
          'data' in data
        ) {
          const apiResponse = data as ApiResponse<T>;
          if (!apiResponse.success) {
            throw new DATError(
              apiResponse.error?.message || 'Request failed',
              apiResponse.error?.code || 'UNKNOWN_ERROR',
              { details: apiResponse.error?.details }
            );
          }
          return apiResponse.data as T;
        }

        return data as T;
      } catch (error) {
        clearTimeout(timeoutId);

        if (error instanceof DATError) {
          throw error;
        }

        if (error instanceof Error) {
          if (error.name === 'AbortError') {
            throw new NetworkError('Request timeout', {
              statusCode: 0,
              retryable: true,
            });
          }
          throw new NetworkError(error.message, {
            retryable: true,
            cause: error,
          });
        }

        throw new NetworkError('Unknown network error', { retryable: true });
      }
    };

    // Execute with retry if configured
    if (this.config.retry && this.config.retry.maxRetries > 0) {
      return withRetry(executeRequest, {
        ...this.config.retry,
        shouldRetry: (error) => error instanceof NetworkError && error.retryable,
      });
    }

    return executeRequest();
  }
}

/**
 * Create a new DAT client instance
 */
export function createDATClient(config: DATClientConfig): DATClient {
  return new DATClient(config);
}
