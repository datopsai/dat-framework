/**
 * DAT SDK Type Definitions
 */

/**
 * Agent verification status
 */
export enum VerificationStatus {
  PENDING = 'pending',
  VERIFIED = 'verified',
  REJECTED = 'rejected',
  SUSPENDED = 'suspended',
}

/**
 * Verification level for agents
 */
export enum VerificationLevel {
  BASIC = 'basic',
  STANDARD = 'standard',
  ENHANCED = 'enhanced',
  MAXIMUM = 'maximum',
}

/**
 * Types of agent actions
 */
export enum ActionType {
  TOOL_CALL = 'tool_call',
  MESSAGE = 'message',
  TRANSACTION = 'transaction',
  DATA_ACCESS = 'data_access',
}

/**
 * Risk levels for actions
 */
export enum RiskLevel {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  CRITICAL = 'critical',
}

/**
 * Agent provider information
 */
export interface Provider {
  organization: string;
  organizationDid?: string;
  contactEmail?: string;
  website?: string;
}

/**
 * Agent capability declaration
 */
export interface Capability {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  riskLevel?: RiskLevel;
  requiresHumanApproval?: boolean;
  spendingLimit?: {
    maxAmount: number;
    currency: string;
    period: string;
  };
}

/**
 * Agent capabilities
 */
export interface AgentCapabilities {
  protocols: string[];
  actions: Capability[];
  dataAccess: string[];
  externalServices: string[];
}

/**
 * Agent verification details
 */
export interface Verification {
  status: VerificationStatus;
  level?: VerificationLevel;
  verifiedAt?: string;
  verifiedBy?: string;
  attestations?: Array<{
    type: string;
    issuer: string;
    issuedAt?: string;
    expiresAt?: string;
    certificateUrl?: string;
  }>;
}

/**
 * Agent Card - metadata document describing agent capabilities
 */
export interface AgentCard {
  agentId: string;
  name: string;
  description?: string;
  version: string;
  provider?: Provider;
  capabilities?: AgentCapabilities;
  verification?: Verification;
  endpoints?: {
    primary?: string;
    healthCheck?: string;
    webhook?: string;
  };
  compliance?: {
    gdpr?: boolean;
    ccpa?: boolean;
    euAiAct?: {
      riskCategory?: string;
      transparencyCompliant?: boolean;
    };
  };
  createdAt?: string;
  updatedAt?: string;
}

/**
 * DAT Agent entity
 */
export interface Agent {
  did: string;
  name: string;
  description?: string;
  version: string;
  providerOrgDid?: string;
  agentCard?: AgentCard;
  verificationStatus: VerificationStatus;
  verificationLevel?: VerificationLevel;
  trustScore: number;
  apiKey?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * DAT Organization entity
 */
export interface Organization {
  did: string;
  name: string;
  contactEmail?: string;
  website?: string;
  verificationStatus: string;
  apiKey?: string;
  createdAt?: string;
}

/**
 * Spending limits for authorizations
 */
export interface SpendingLimits {
  maxAmount: number;
  currency: string;
  period: string;
  currentSpend?: number;
}

/**
 * Human-Agent binding
 */
export interface Binding {
  bindingId: string;
  humanDid: string;
  agentDid: string;
  scopes: string[];
  spendingLimits?: SpendingLimits;
  verificationMethod: string;
  expiresAt?: string;
  revokedAt?: string;
  createdAt?: string;
}

/**
 * Authorization request
 */
export interface Authorization {
  agentDid: string;
  action: {
    type: ActionType | string;
    name: string;
    amount?: number;
    target?: string;
    parameters?: Record<string, unknown>;
  };
  context?: Record<string, unknown>;
}

/**
 * Authorization decision result
 */
export interface AuthorizationResult {
  allowed: boolean;
  reason?: string;
  requiresStepUp: boolean;
  stepUpMethod?: string;
  decisionId?: string;
  riskScore?: number;
}

/**
 * Agent reputation score
 */
export interface ReputationScore {
  agentDid: string;
  trustScore: number;
  totalInteractions: number;
  successRate: number;
  avgResponseTimeMs?: number;
  fraudIncidents: number;
  positiveSignals: string[];
  negativeSignals: string[];
  updatedAt?: string;
}

/**
 * Trust signal for reputation
 */
export interface TrustSignal {
  signalId: string;
  agentDid: string;
  signalType: string;
  source: string;
  value: number;
  weight: number;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

/**
 * Audit log entry
 */
export interface AuditLog {
  logId: string;
  agentDid: string;
  eventType: string;
  action: string;
  timestamp: string;
  result: string;
  metadata?: Record<string, unknown>;
  hash?: string;
  previousHash?: string;
}

/**
 * Anomaly detection result
 */
export interface AnomalyResult {
  agentDid: string;
  riskScore: number;
  isAnomalous: boolean;
  anomalyType?: string;
  confidence: number;
  factors: Array<{
    name: string;
    value: number;
    contribution: number;
  }>;
  recommendation: 'allow' | 'monitor' | 'block' | 'kill';
  timestamp?: string;
}

/**
 * Agent registration parameters
 */
export interface RegisterAgentParams {
  name: string;
  description?: string;
  capabilities?: string[];
  providerOrganization?: string;
  providerEmail?: string;
  providerWebsite?: string;
  version?: string;
  endpoints?: {
    primary?: string;
    healthCheck?: string;
    webhook?: string;
  };
}

/**
 * Binding creation parameters
 */
export interface CreateBindingParams {
  humanDid: string;
  agentDid: string;
  scopes: string[];
  spendingLimit?: number;
  spendingCurrency?: string;
  spendingPeriod?: string;
  expiresInDays?: number;
  verificationMethod?: string;
}

/**
 * Authorization check parameters
 */
export interface CheckAuthorizationParams {
  agentDid: string;
  actionType: ActionType | string;
  actionName: string;
  amount?: number;
  target?: string;
  parameters?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

/**
 * Trust signal creation parameters
 */
export interface AddSignalParams {
  agentDid: string;
  signalType: string;
  source: string;
  value: number;
  weight?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Anomaly detection parameters
 */
export interface DetectAnomalyParams {
  agentDid: string;
  eventType: string;
  action: string;
  parameters?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

/**
 * Heartbeat response from the platform
 */
export interface HeartbeatResponse {
  agentDid: string;
  activityTier: string;
  investigationState: string;
  lastHeartbeat: string;
  lastActivity: string;
  nextExpectedActivity: string;
}

/**
 * Pagination parameters
 */
export interface PaginationParams {
  limit?: number;
  offset?: number;
}

/**
 * API response with pagination
 */
export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}
