// ============================================================================
// DAT Agent SDK - Type Definitions
// ============================================================================

import { z } from 'zod';

// ============================================================================
// Client Configuration
// ============================================================================

export interface DATClientConfig {
  /** Base URL for the DAT API (e.g., https://api.dat.io) */
  baseUrl: string;

  /** Agent's DID (Decentralized Identifier) */
  agentDid: string;

  /** Agent's private key (Ed25519) for signing requests */
  privateKey: Uint8Array;

  /** Optional API key for additional authentication */
  apiKey?: string;

  /** Network: mainnet, testnet, or local */
  network?: 'mainnet' | 'testnet' | 'local';

  /** Request timeout in milliseconds (default: 30000) */
  timeout?: number;

  /** Enable debug logging */
  debug?: boolean;

  /** Custom fetch implementation (for environments without native fetch) */
  fetch?: typeof fetch;

  /** Retry configuration */
  retry?: {
    maxRetries: number;
    baseDelay: number;
    maxDelay: number;
  };
}

// ============================================================================
// Agent Identity
// ============================================================================

export interface AgentIdentity {
  did: string;
  name: string;
  description?: string;
  version: string;
  provider: ProviderInfo;
  publicKey: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProviderInfo {
  organization: string;
  organizationDid: string;
  contactEmail?: string;
  website?: string;
}

// ============================================================================
// Agent Card (Extended Identity)
// ============================================================================

export interface AgentCard {
  agentId: string;
  name: string;
  description: string;
  version: string;
  provider: ProviderInfo;
  capabilities: AgentCapabilities;
  verification: VerificationInfo;
  reputation: ReputationScore;
  endpoints: AgentEndpoints;
  compliance?: ComplianceInfo;
}

export interface AgentCapabilities {
  protocols: string[];
  actions: AgentAction[];
  dataAccess: string[];
  externalServices: string[];
}

export interface AgentAction {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  requiresHumanApproval?: boolean;
  spendingLimit?: SpendingLimit;
}

export interface SpendingLimit {
  maxAmount: number;
  currency: string;
  period: 'per_transaction' | 'hourly' | 'daily' | 'weekly' | 'monthly';
}

export interface VerificationInfo {
  status: 'unverified' | 'pending' | 'verified' | 'revoked';
  level?: 'basic' | 'standard' | 'enhanced' | 'maximum';
  verifiedAt?: Date;
  verifiedBy?: string;
  expiresAt?: Date;
  attestations: Attestation[];
}

export interface Attestation {
  type: string;
  issuer: string;
  issuedAt: Date;
  expiresAt?: Date;
  certificateUrl?: string;
  signature?: string;
}

export interface ReputationScore {
  trustScore: number;
  totalInteractions: number;
  successRate: number;
  avgResponseTime: number;
  fraudIncidents: number;
  lastUpdated: Date;
}

export interface AgentEndpoints {
  primary: string;
  healthCheck?: string;
  webhook?: string;
}

export interface ComplianceInfo {
  gdpr?: boolean;
  ccpa?: boolean;
  euAiAct?: {
    riskCategory: 'minimal' | 'limited' | 'high' | 'unacceptable';
    transparencyCompliant: boolean;
  };
}

// ============================================================================
// Human-Agent Binding
// ============================================================================

export interface Binding {
  bindingId: string;
  humanDid: string;
  agentDid: string;
  delegationChain: DelegationLink[];
  scopes: string[];
  spendingLimits?: SpendingLimit;
  verificationMethod: string;
  status: 'active' | 'suspended' | 'revoked' | 'expired';
  createdAt: Date;
  expiresAt: Date;
  revokedAt?: Date;
}

export interface DelegationLink {
  from: string;
  to: string;
  type: 'authorization' | 'delegation';
  scopes: string[];
  limits?: Record<string, unknown>;
  expires?: Date;
  signature: string;
}

// ============================================================================
// Session
// ============================================================================

export interface Session {
  sessionId: string;
  bindingId: string;
  agentDid: string;
  humanDid: string;
  token: string;
  scopes: string[];
  createdAt: Date;
  expiresAt: Date;
  lastActivityAt: Date;
}

// ============================================================================
// Authorization
// ============================================================================

export interface AuthorizationRequest {
  agentDid: string;
  action: ActionRequest;
  context: RequestContext;
  bindingId?: string;
  sessionToken?: string;
}

export interface ActionRequest {
  type: 'tool_call' | 'message' | 'transaction' | 'data_access';
  name: string;
  target?: string;
  parameters?: Record<string, unknown>;
  amount?: number;
  currency?: string;
}

export interface RequestContext {
  humanDid?: string;
  ipAddress?: string;
  userAgent?: string;
  deviceFingerprint?: string;
  geolocation?: GeoLocation;
  timestamp: number;
  nonce: string;
}

export interface GeoLocation {
  country?: string;
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
}

export interface AuthorizationResponse {
  allowed: boolean;
  reason?: string;
  requiresStepUp: boolean;
  stepUpMethod?: 'biometric' | 'sms' | 'totp' | 'email';
  riskScore?: number;
  expiresAt?: Date;
  auditId?: string;
}

// ============================================================================
// Request Signing
// ============================================================================

export interface SignedRequest {
  payload: string;
  signature: string;
  agentDid: string;
  timestamp: number;
  nonce: string;
}

export interface DATHeaders {
  'X-DAT-Agent-DID': string;
  'X-DAT-Signature': string;
  'X-DAT-Timestamp': string;
  'X-DAT-Nonce': string;
  'X-DAT-Human-DID'?: string;
  'X-DAT-Session-Token'?: string;
  'X-DAT-Binding-ID'?: string;
}

// ============================================================================
// Events
// ============================================================================

export interface AgentEvent {
  eventId: string;
  timestamp: Date;
  agentDid: string;
  humanDid?: string;
  sessionId?: string;
  action: ActionRequest;
  context: RequestContext;
  result: EventResult;
  riskSignals?: RiskSignals;
}

export interface EventResult {
  status: 'success' | 'failure' | 'blocked';
  responseTime: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface RiskSignals {
  velocityScore: number;
  geoAnomalyScore: number;
  behaviorScore: number;
  networkScore: number;
  aggregateRisk: number;
}

// ============================================================================
// API Responses
// ============================================================================

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: ApiError;
  meta?: ResponseMeta;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ResponseMeta {
  requestId: string;
  timestamp: Date;
  latency: number;
}

// ============================================================================
// Zod Schemas for Validation
// ============================================================================

export const SpendingLimitSchema = z.object({
  maxAmount: z.number().positive(),
  currency: z.string().min(3).max(3),
  period: z.enum(['per_transaction', 'hourly', 'daily', 'weekly', 'monthly']),
});

export const ActionRequestSchema = z.object({
  type: z.enum(['tool_call', 'message', 'transaction', 'data_access']),
  name: z.string().min(1),
  target: z.string().optional(),
  parameters: z.record(z.unknown()).optional(),
  amount: z.number().optional(),
  currency: z.string().optional(),
});

export const RequestContextSchema = z.object({
  humanDid: z.string().optional(),
  ipAddress: z.string().optional(),
  userAgent: z.string().optional(),
  deviceFingerprint: z.string().optional(),
  geolocation: z
    .object({
      country: z.string().optional(),
      region: z.string().optional(),
      city: z.string().optional(),
      latitude: z.number().optional(),
      longitude: z.number().optional(),
    })
    .optional(),
  timestamp: z.number(),
  nonce: z.string().min(16),
});

export const AuthorizationRequestSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  action: ActionRequestSchema,
  context: RequestContextSchema,
  bindingId: z.string().optional(),
  sessionToken: z.string().optional(),
});

// ============================================================================
// Credentials
// ============================================================================

export const CredentialType = {
  API_KEY: 'api_key',
  OAUTH_CLIENT: 'oauth_client',
  OAUTH_TOKEN: 'oauth_token',
  WEBHOOK_SECRET: 'webhook_secret',
  CERTIFICATE: 'certificate',
  JWT_SIGNING_KEY: 'jwt_signing_key',
} as const;

export type CredentialType = (typeof CredentialType)[keyof typeof CredentialType];

export const CredentialStatus = {
  ACTIVE: 'active',
  ROTATED: 'rotated',
  REVOKED: 'revoked',
  EXPIRED: 'expired',
} as const;

export type CredentialStatus = (typeof CredentialStatus)[keyof typeof CredentialStatus];

export interface Credential {
  id: string;
  agentDid: string;
  organizationDid: string;
  type: CredentialType;
  name: string;
  description?: string;
  scopes: string[];
  allowedIPs: string[];
  allowedOrigins: string[];
  status: CredentialStatus;
  expiresAt?: Date;
  lastUsedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCredentialInput {
  type: CredentialType;
  name: string;
  description?: string;
  scopes?: string[];
  allowedIPs?: string[];
  allowedOrigins?: string[];
  expiresAt?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateCredentialInput {
  name?: string;
  description?: string;
  scopes?: string[];
  allowedIPs?: string[];
  allowedOrigins?: string[];
  metadata?: Record<string, unknown>;
}

export interface CredentialResponse {
  id: string;
  type: CredentialType;
  name: string;
  description?: string;
  scopes: string[];
  allowedIPs: string[];
  allowedOrigins: string[];
  status: CredentialStatus;
  expiresAt?: string;
  lastUsedAt?: string;
  createdAt: string;
  /** Only returned on creation */
  credential?: string;
}

export interface CredentialListResponse {
  credentials: CredentialResponse[];
  total: number;
  page: number;
  limit: number;
}

// ============================================================================
// Webhooks
// ============================================================================

export const WebhookEventType = {
  // Agent events
  AGENT_REGISTERED: 'agent.registered',
  AGENT_UPDATED: 'agent.updated',
  AGENT_VERIFIED: 'agent.verified',
  AGENT_VERIFICATION_FAILED: 'agent.verification_failed',
  AGENT_ENABLED: 'agent.enabled',
  AGENT_DISABLED: 'agent.disabled',
  AGENT_DELETED: 'agent.deleted',

  // Credential events
  CREDENTIAL_CREATED: 'credential.created',
  CREDENTIAL_ROTATED: 'credential.rotated',
  CREDENTIAL_REVOKED: 'credential.revoked',
  CREDENTIAL_EXPIRED: 'credential.expired',

  // Binding events
  BINDING_CREATED: 'binding.created',
  BINDING_UPDATED: 'binding.updated',
  BINDING_REVOKED: 'binding.revoked',
  BINDING_EXPIRED: 'binding.expired',

  // Reputation events
  REPUTATION_UPDATED: 'reputation.updated',
  REPUTATION_THRESHOLD_CROSSED: 'reputation.threshold_crossed',
  BADGE_AWARDED: 'badge.awarded',
  BADGE_REVOKED: 'badge.revoked',

  // Security events
  SECURITY_ANOMALY_DETECTED: 'security.anomaly_detected',
  SECURITY_RATE_LIMIT_EXCEEDED: 'security.rate_limit_exceeded',
  SECURITY_SUSPICIOUS_ACTIVITY: 'security.suspicious_activity',

  // Test event
  TEST: 'test',
} as const;

export type WebhookEventType = (typeof WebhookEventType)[keyof typeof WebhookEventType];

export const DeliveryStatus = {
  PENDING: 'pending',
  SUCCESS: 'success',
  FAILED: 'failed',
  RETRYING: 'retrying',
} as const;

export type DeliveryStatus = (typeof DeliveryStatus)[keyof typeof DeliveryStatus];

export interface Webhook {
  id: string;
  agentDid: string;
  organizationDid: string;
  url: string;
  events: string[];
  active: boolean;
  description?: string;
  customHeaders?: Record<string, string>;
  lastTriggeredAt?: Date;
  lastSuccessAt?: Date;
  lastFailureAt?: Date;
  consecutiveFailures: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  eventType: string;
  eventId: string;
  payload: Record<string, unknown>;
  status: DeliveryStatus;
  attemptCount: number;
  responseStatus?: number;
  responseBody?: string;
  responseTimeMs?: number;
  error?: string;
  nextRetryAt?: Date;
  createdAt: Date;
  attemptedAt?: Date;
  completedAt?: Date;
}

export interface CreateWebhookInput {
  url: string;
  events: string[];
  description?: string;
  customHeaders?: Record<string, string>;
  metadata?: Record<string, unknown>;
}

export interface UpdateWebhookInput {
  url?: string;
  events?: string[];
  description?: string;
  customHeaders?: Record<string, string>;
  active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface WebhookResponse {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  description?: string;
  customHeaders?: Record<string, string>;
  lastTriggeredAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  consecutiveFailures: number;
  createdAt: string;
  /** Only returned on creation */
  secret?: string;
}

export interface WebhookListResponse {
  webhooks: WebhookResponse[];
  total: number;
  page: number;
  limit: number;
}

export interface WebhookDeliveryResponse {
  id: string;
  eventType: string;
  eventId: string;
  status: DeliveryStatus;
  attemptCount: number;
  responseStatus?: number;
  responseTimeMs?: number;
  error?: string;
  createdAt: string;
  attemptedAt?: string;
  completedAt?: string;
}

export interface WebhookDeliveryListResponse {
  deliveries: WebhookDeliveryResponse[];
  total: number;
  page: number;
  limit: number;
}

export interface WebhookPayload {
  id: string;
  type: WebhookEventType;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface WebhookHeaders {
  'X-DAT-Webhook-ID': string;
  'X-DAT-Webhook-Timestamp': string;
  'X-DAT-Webhook-Signature': string;
  'X-DAT-Event-Type': string;
  'X-DAT-Delivery-ID': string;
  'Content-Type': 'application/json';
}
