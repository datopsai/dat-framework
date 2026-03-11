// ============================================================================
// DAT Platform - Core Type Definitions
// The Identity & Trust Layer for the AI Agent Economy
// ============================================================================

// ============================================================================
// DID (Decentralized Identifier) Types
// ============================================================================

export interface DIDDocument {
  '@context': string[];
  id: string;
  controller: string | string[];
  alsoKnownAs?: string[];
  verificationMethod: VerificationMethod[];
  authentication: string[];
  assertionMethod: string[];
  capabilityInvocation?: string[];
  capabilityDelegation?: string[];
  service: DIDService[];
  datMetadata: DATMetadata;
}

export interface VerificationMethod {
  id: string;
  type: 'Ed25519VerificationKey2020' | 'JsonWebKey2020';
  controller: string;
  publicKeyMultibase?: string;
  publicKeyJwk?: JsonWebKey;
}

export interface DIDService {
  id: string;
  type: string;
  serviceEndpoint: string;
}

export interface DATMetadata {
  version: string;
  created: string;
  updated: string;
  deactivated?: boolean;
  deactivatedAt?: string;
  agentType: AgentType;
  runtimeEnvironment: RuntimeEnvironment;
  frameworkId?: string;
}

export type AgentType = 'autonomous' | 'assisted' | 'supervised';
export type RuntimeEnvironment = 'cloud' | 'edge' | 'local' | 'hybrid';

// ============================================================================
// Agent Types
// ============================================================================

export interface Agent {
  id: string;
  did: string;
  name: string;
  description: string;
  version: string;
  providerOrgDid: string;
  agentCard: AgentCard;
  verificationStatus: VerificationStatus;
  verificationLevel?: VerificationLevel;
  trustScore: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentCard {
  agentId: string;
  name: string;
  description: string;
  version: string;
  provider: ProviderInfo;
  capabilities: AgentCapabilities;
  verification: VerificationInfo;
  reputation: ReputationInfo;
  endpoints: AgentEndpoints;
  compliance: ComplianceInfo;
}

export interface ProviderInfo {
  organization: string;
  organizationDid: string;
  contactEmail: string;
  website?: string;
}

export interface AgentCapabilities {
  protocols: ProtocolSupport[];
  actions: AgentAction[];
  dataAccess: string[];
  externalServices: string[];
}

export type ProtocolSupport = 'mcp-1.0' | 'a2a-1.0' | 'acp-0.5' | 'anp-0.1';

export interface AgentAction {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  riskLevel: RiskLevel;
  requiresHumanApproval?: boolean;
  spendingLimit?: SpendingLimit;
}

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface SpendingLimit {
  maxAmount: number;
  currency: string;
  period: 'per_transaction' | 'hourly' | 'daily' | 'weekly' | 'monthly';
}

export interface VerificationInfo {
  status: VerificationStatus;
  level?: VerificationLevel;
  verifiedAt?: string;
  verifiedBy?: string;
  attestations: Attestation[];
}

export type VerificationStatus = 'pending' | 'verified' | 'expired' | 'revoked' | 'rejected';
export type VerificationLevel = 'basic' | 'standard' | 'enhanced' | 'maximum';

export interface Attestation {
  type: AttestationType;
  issuer: string;
  issuedAt: string;
  expiresAt: string;
  certificateUrl?: string;
  signature?: string;
}

export type AttestationType =
  | 'code_audit'
  | 'security_review'
  | 'compliance_check'
  | 'behavior_analysis'
  | 'identity_verification';

export interface ReputationInfo {
  trustScore: number;
  totalInteractions: number;
  successRate: number;
  avgResponseTime: number;
  fraudIncidents: number;
  lastUpdated: string;
}

export interface AgentEndpoints {
  primary: string;
  healthCheck?: string;
  webhook?: string;
}

export interface ComplianceInfo {
  gdpr: boolean;
  ccpa: boolean;
  euAiAct?: EUAIActCompliance;
}

export interface EUAIActCompliance {
  riskCategory: 'minimal' | 'limited' | 'high' | 'unacceptable';
  transparencyCompliant: boolean;
}

// ============================================================================
// Organization Types
// ============================================================================

export interface Organization {
  id: string;
  did: string;
  name: string;
  contactEmail: string;
  website?: string;
  verificationStatus: VerificationStatus;
  createdAt: Date;
}

export interface OrganizationRegistration {
  name: string;
  contactEmail: string;
  website?: string;
}

// ============================================================================
// Human-Agent Binding Types
// ============================================================================

export interface Binding {
  id: string;
  bindingId: string;
  humanDid: string;
  agentDid: string;
  delegationChain: DelegationLink[];
  scopes: string[];
  spendingLimits?: SpendingLimits;
  verificationMethod: VerificationMethod['type'] | 'biometric' | 'device' | 'biometric+device';
  expiresAt: Date;
  revokedAt?: Date;
  createdAt: Date;
}

export interface DelegationLink {
  from: string;
  to: string;
  type: 'authorization' | 'delegation';
  scope: string[];
  limits?: SpendingLimits;
  expires?: string;
  signature: string;
}

export interface SpendingLimits {
  maxAmount: number;
  currency: string;
  period: SpendingLimit['period'];
  usedAmount?: number;
  resetAt?: Date;
}

export interface BindingRequest {
  humanDid: string;
  agentDid: string;
  scopes: string[];
  limits?: SpendingLimits;
  expiresAt: Date;
  verificationMethod: string;
}

export interface BindingVerification {
  challenge: string;
  response: string;
  biometricData?: string;
  deviceFingerprint?: string;
}

// ============================================================================
// Authorization Types
// ============================================================================

export interface AuthorizationRequest {
  agentDid: string;
  action: ActionRequest;
  context: AuthContext;
}

export interface ActionRequest {
  type: ActionType;
  name: string;
  target?: string;
  parameters?: Record<string, unknown>;
  amount?: number;
  currency?: string;
}

export type ActionType = 'tool_call' | 'message' | 'transaction' | 'data_access';

export interface AuthContext {
  humanDid?: string;
  sessionId?: string;
  ipAddress?: string;
  userAgent?: string;
  geolocation?: GeoLocation;
  deviceFingerprint?: string;
  timestamp?: string;
}

export interface GeoLocation {
  latitude: number;
  longitude: number;
  country?: string;
  city?: string;
}

export interface AuthorizationResult {
  allowed: boolean;
  reason: string;
  requiresStepUp: boolean;
  stepUpMethod?: StepUpMethod;
  riskScore?: number;
  policyId?: string;
}

export type StepUpMethod = 'sms' | 'totp' | 'biometric' | 'email' | 'push';

export interface Policy {
  id: string;
  name: string;
  description?: string;
  policyRego: string;
  appliesToAgents: string[];
  appliesToActions: string[];
  priority: number;
  enabled: boolean;
  createdAt: Date;
}

// ============================================================================
// Gateway Types
// ============================================================================

export interface GatewayRequest {
  protocol: 'mcp' | 'a2a' | 'acp';
  agentDid: string;
  signature: string;
  timestamp: number;
  nonce: string;
  payload: unknown;
}

export interface GatewayResponse {
  success: boolean;
  data?: unknown;
  error?: GatewayError;
  auditId: string;
  processingTime: number;
}

export interface GatewayError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface MCPRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface A2AMessage {
  messageId: string;
  from: string;
  to: string;
  type: 'request' | 'response' | 'notification';
  content: unknown;
  timestamp: string;
}

// ============================================================================
// Monitoring & Events Types
// ============================================================================

export interface AgentEvent {
  eventId: string;
  timestamp: Date;
  agentDid: string;
  humanDid?: string;
  sessionId?: string;
  action: EventAction;
  context: EventContext;
  result: EventResult;
  riskSignals: RiskSignals;
}

export interface EventAction {
  type: ActionType;
  name: string;
  target?: string;
  parameters?: Record<string, unknown>;
}

export interface EventContext {
  ipAddress?: string;
  userAgent?: string;
  geolocation?: GeoLocation;
  deviceFingerprint?: string;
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

export interface RiskAssessment {
  agentDid: string;
  riskScore: number;
  riskFactors: RiskFactor[];
  recommendation: 'allow' | 'monitor' | 'step_up' | 'block';
  assessedAt: Date;
}

export interface RiskFactor {
  factor: string;
  score: number;
  weight: number;
  details: string;
}

// ============================================================================
// Reputation Types
// ============================================================================

export interface ReputationScore {
  agentDid: string;
  trustScore: number;
  totalInteractions: number;
  successRate: number;
  avgResponseTimeMs: number;
  fraudIncidents: number;
  positiveSignals: ReputationSignal[];
  negativeSignals: ReputationSignal[];
  updatedAt: Date;
}

export interface ReputationSignal {
  type: string;
  source: string;
  value: number;
  timestamp: Date;
}

// ============================================================================
// API Request/Response Types
// ============================================================================

export interface AgentRegistrationRequest {
  name: string;
  description: string;
  version: string;
  provider: ProviderInfo;
  capabilities: AgentCapabilities;
  endpoints: AgentEndpoints;
  compliance?: ComplianceInfo;
}

export interface AgentRegistrationResponse {
  agentDid: string;
  agentCard: AgentCard;
  apiKey: string;
  didDocument: DIDDocument;
}

export interface VerificationRequest {
  level: VerificationLevel;
  attestations?: Attestation[];
}

export interface VerificationResponse {
  verified: boolean;
  verificationId: string;
  level: VerificationLevel;
  expiresAt: Date;
}

// ============================================================================
// Cryptographic Types
// ============================================================================

export interface KeyPair {
  publicKey: string;
  privateKey: string;
  algorithm: 'Ed25519' | 'secp256k1';
}

export interface SignedPayload {
  payload: string;
  signature: string;
  agentDid: string;
  timestamp: number;
  nonce: string;
}

export interface VerificationResult {
  valid: boolean;
  signerDid?: string;
  error?: string;
}

// ============================================================================
// Detection Tool Types (Free GTM Product)
// ============================================================================

export interface DetectionEvent {
  eventId: string;
  siteId: string;
  timestamp: Date;
  visitorId: string;
  isAgent: boolean;
  agentConfidence: number;
  agentSignals: AgentSignal[];
  sessionData: SessionData;
}

export interface AgentSignal {
  signal: string;
  detected: boolean;
  confidence: number;
  details?: string;
}

export interface SessionData {
  userAgent: string;
  ipAddress: string;
  headers: Record<string, string>;
  behavior: BehaviorMetrics;
}

export interface BehaviorMetrics {
  mouseMovements: number;
  keystrokes: number;
  scrollEvents: number;
  clickPatterns: number[];
  timeOnPage: number;
  navigationPattern: string;
}

export interface DetectionReport {
  siteId: string;
  period: {
    from: Date;
    to: Date;
  };
  totalVisits: number;
  agentVisits: number;
  agentPercentage: number;
  topAgentTypes: AgentTypeBreakdown[];
  riskLevel: RiskLevel;
  recommendations: string[];
}

export interface AgentTypeBreakdown {
  type: string;
  count: number;
  percentage: number;
  avgActionsPerSession: number;
}

// ============================================================================
// Error Types
// ============================================================================

export class DATError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode: number = 500,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'DATError';
  }
}

export const ErrorCodes = {
  // Identity Errors
  AGENT_NOT_FOUND: 'AGENT_NOT_FOUND',
  AGENT_ALREADY_EXISTS: 'AGENT_ALREADY_EXISTS',
  INVALID_DID: 'INVALID_DID',
  DID_RESOLUTION_FAILED: 'DID_RESOLUTION_FAILED',

  // Binding Errors
  BINDING_NOT_FOUND: 'BINDING_NOT_FOUND',
  BINDING_EXPIRED: 'BINDING_EXPIRED',
  BINDING_REVOKED: 'BINDING_REVOKED',
  INVALID_DELEGATION: 'INVALID_DELEGATION',

  // Authorization Errors
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  SCOPE_EXCEEDED: 'SCOPE_EXCEEDED',
  LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
  POLICY_VIOLATION: 'POLICY_VIOLATION',

  // Gateway Errors
  INVALID_SIGNATURE: 'INVALID_SIGNATURE',
  REPLAY_DETECTED: 'REPLAY_DETECTED',
  PROTOCOL_ERROR: 'PROTOCOL_ERROR',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',

  // Monitoring Errors
  ANOMALY_DETECTED: 'ANOMALY_DETECTED',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  KILL_SWITCH_ACTIVE: 'KILL_SWITCH_ACTIVE',

  // General Errors
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCode = typeof ErrorCodes[keyof typeof ErrorCodes];

// ============================================================================
// DVN (Decentralized Verifier Network) Types
// ============================================================================

export type VerifierStatus = 'pending' | 'active' | 'suspended' | 'deregistered';
export type RoundStatus = 'submitted' | 'assigned' | 'voting' | 'tallying' | 'approved' | 'rejected' | 'expired';
export type VoteDecision = 'approve' | 'reject' | 'abstain';

export interface VerifierInfo {
  did: string;
  name: string;
  description?: string;
  operatorOrgDid: string;
  publicKey: string;
  endpoint: string;
  status: VerifierStatus;
  weight: number;
  trustScore: number;
  stakedAmount: number;
  totalVotes: number;
  consensusVotes: number;
  dissensusVotes: number;
  slashCount: number;
  specializations: string[];
  maxConcurrentRounds: number;
  createdAt: Date;
}

export interface VerificationRoundInfo {
  id: string;
  agentDid: string;
  requestedLevel: VerificationLevel;
  requesterDid: string;
  status: RoundStatus;
  threshold: number;
  minVerifiers: number;
  maxVerifiers: number;
  approvalWeight: number;
  rejectionWeight: number;
  totalWeight: number;
  finalDecision?: 'approved' | 'rejected' | 'expired';
  votingDeadline?: Date;
  completedAt?: Date;
  votes: VerificationVoteInfo[];
  createdAt: Date;
}

export interface VerificationVoteInfo {
  id: string;
  verifierDid: string;
  decision: VoteDecision;
  weight: number;
  reasoning?: string;
  evidence?: Record<string, unknown>;
  signature: string;
  alignedWithConsensus?: boolean;
  slashed: boolean;
  createdAt: Date;
}

export interface RoundAssignmentInfo {
  verifierDid: string;
  status: 'assigned' | 'accepted' | 'declined' | 'timed_out';
  assignedAt: Date;
  acknowledgedAt?: Date;
}

// ============================================================================
// ZK-Identity Types
// ============================================================================

export type ZKCredentialType = 'binding_proof' | 'trust_threshold' | 'spending_limit' | 'org_membership';

export interface ZKProofData {
  pi_a: [string, string];
  pi_b: [[string, string], [string, string]];
  pi_c: [string, string];
}

export interface ZKCredentialInfo {
  id: string;
  agentDid: string;
  credentialType: ZKCredentialType;
  circuitId: string;
  circuitVersion: string;
  commitment: string;
  publicInputs: Record<string, unknown>;
  issuedBy: string;
  issuedAt: Date;
  expiresAt: Date;
  status: 'active' | 'revoked' | 'expired';
}

export interface ZKProofInfo {
  id: string;
  credentialId?: string;
  circuitId: string;
  proofData: ZKProofData;
  publicSignals: string[];
  verified: boolean;
  verifiedAt?: Date;
  agentDid: string;
  nonce: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface ZKVerificationResult {
  valid: boolean;
  circuitId: string;
  publicSignals: string[];
  verifiedAt: Date;
}

export interface ZKCircuitInfo {
  id: string;
  name: string;
  version: string;
  description?: string;
  publicInputSchema?: Record<string, unknown>;
}

// ============================================================================
// TEE (Trusted Execution Environment) Types
// ============================================================================

export type TEEPlatform = 'sgx' | 'tdx' | 'sev-snp' | 'trustzone';
export type TEEVerificationStatus = 'pending' | 'valid' | 'invalid' | 'expired';

export interface TEEAttestationInfo {
  id: string;
  agentDid: string;
  platform: TEEPlatform;
  platformVersion?: string;
  quoteHash: string;
  mrEnclave: string;
  mrSigner: string;
  isvProdId: number;
  isvSvn: number;
  tcbLevel: string;
  advisoryIds: string[];
  verificationStatus: TEEVerificationStatus;
  verifiedAt?: Date;
  verifierDid?: string;
  attestedAt: Date;
  expiresAt: Date;
  nextAttestationDue?: Date;
  createdAt: Date;
}

export interface EnclaveMeasurementInfo {
  id: string;
  mrEnclave: string;
  mrSigner: string;
  name: string;
  description?: string;
  version: string;
  buildHash?: string;
  sourceRepoUrl?: string;
  approvedBy: string;
  status: 'active' | 'deprecated' | 'revoked';
  minIsvSvn: number;
  requiredTcbLevel: string;
}

export interface TEEProviderConfigInfo {
  platform: TEEPlatform;
  enabled: boolean;
  attestationIntervalHours: number;
  maxAttestationAgeHours: number;
}

// ============================================================================
// Escrow & Slashing Types
// ============================================================================

export type BondStatus = 'active' | 'locked' | 'depleted' | 'released';
export type EscrowStatus = 'created' | 'locked' | 'releasing' | 'released' | 'slashed';
export type SlashStatus = 'proposed' | 'voting' | 'approved' | 'rejected' | 'executed';
export type EscrowProviderType = 'internal' | 'evm';
export type BondTransactionType = 'deposit' | 'lock' | 'unlock' | 'slash' | 'release' | 'refund';

export interface BondInfo {
  id: string;
  organizationDid: string;
  agentDid?: string;
  amount: number;
  currency: string;
  status: BondStatus;
  lockedAmount: number;
  availableAmount: number;
  providerType: EscrowProviderType;
  providerRef?: string;
  depositedAt: Date;
  releasedAt?: Date;
  createdAt: Date;
}

export interface EscrowInfo {
  id: string;
  bondId: string;
  agentDid: string;
  actionType: string;
  actionName: string;
  actionAmount?: number;
  actionCurrency?: string;
  escrowAmount: number;
  escrowCurrency: string;
  status: EscrowStatus;
  cooldownPeriod: number;
  lockExpiresAt?: Date;
  releasedAt?: Date;
  slashedAt?: Date;
  slashEventId?: string;
  authorizationId?: string;
  auditTrailHash?: string;
  createdAt: Date;
}

export interface SlashEventInfo {
  id: string;
  bondId: string;
  agentDid: string;
  proposerDid: string;
  proposalReason: string;
  evidenceHash: string;
  evidencePath?: string;
  dvnRoundId?: string;
  slashAmount: number;
  slashPercentage: number;
  status: SlashStatus;
  executedAt?: Date;
  executedBy?: string;
  trustScoreImpact?: number;
  reputationSignalId?: string;
  createdAt: Date;
}

export interface BondTransactionInfo {
  id: string;
  bondId: string;
  type: BondTransactionType;
  amount: number;
  currency: string;
  escrowId?: string;
  slashEventId?: string;
  balanceAfter: number;
  lockedAfter: number;
  description?: string;
  createdAt: Date;
}

export interface EscrowCheckResult {
  sufficient: boolean;
  availableBond: number;
  requiredBond: number;
  bondId?: string;
}

export interface EscrowProviderConfigInfo {
  providerType: EscrowProviderType;
  enabled: boolean;
  cooldownLow: number;
  cooldownMedium: number;
  cooldownHigh: number;
  cooldownCritical: number;
}

// ============================================================================
// Extended Error Codes for New Systems
// ============================================================================

export const DVNErrorCodes = {
  VERIFIER_NOT_FOUND: 'VERIFIER_NOT_FOUND',
  VERIFIER_NOT_ACTIVE: 'VERIFIER_NOT_ACTIVE',
  VERIFIER_ALREADY_EXISTS: 'VERIFIER_ALREADY_EXISTS',
  VERIFICATION_ROUND_NOT_FOUND: 'VERIFICATION_ROUND_NOT_FOUND',
  ROUND_NOT_IN_VOTING: 'ROUND_NOT_IN_VOTING',
  ROUND_ALREADY_ASSIGNED: 'ROUND_ALREADY_ASSIGNED',
  ROUND_NOT_TALLYABLE: 'ROUND_NOT_TALLYABLE',
  VOTE_ALREADY_CAST: 'VOTE_ALREADY_CAST',
  INSUFFICIENT_VERIFIERS: 'INSUFFICIENT_VERIFIERS',
  VOTING_DEADLINE_PASSED: 'VOTING_DEADLINE_PASSED',
  INVALID_VOTE_SIGNATURE: 'INVALID_VOTE_SIGNATURE',
} as const;

export const ZKErrorCodes = {
  ZK_PROOF_INVALID: 'ZK_PROOF_INVALID',
  ZK_PROOF_EXPIRED: 'ZK_PROOF_EXPIRED',
  ZK_CIRCUIT_NOT_FOUND: 'ZK_CIRCUIT_NOT_FOUND',
  ZK_CREDENTIAL_EXPIRED: 'ZK_CREDENTIAL_EXPIRED',
  ZK_CREDENTIAL_REVOKED: 'ZK_CREDENTIAL_REVOKED',
  ZK_WITNESS_GENERATION_FAILED: 'ZK_WITNESS_GENERATION_FAILED',
  ZK_TRUSTED_SETUP_INCOMPLETE: 'ZK_TRUSTED_SETUP_INCOMPLETE',
} as const;

export const TEEErrorCodes = {
  TEE_ATTESTATION_INVALID: 'TEE_ATTESTATION_INVALID',
  TEE_QUOTE_EXPIRED: 'TEE_QUOTE_EXPIRED',
  TEE_QUOTE_PARSE_FAILED: 'TEE_QUOTE_PARSE_FAILED',
  ENCLAVE_NOT_APPROVED: 'ENCLAVE_NOT_APPROVED',
  TCB_LEVEL_INSUFFICIENT: 'TCB_LEVEL_INSUFFICIENT',
  TEE_PLATFORM_NOT_SUPPORTED: 'TEE_PLATFORM_NOT_SUPPORTED',
  TEE_REATTESTION_REQUIRED: 'TEE_REATTESTION_REQUIRED',
} as const;

export const EscrowErrorCodes = {
  INSUFFICIENT_BOND: 'INSUFFICIENT_BOND',
  BOND_NOT_FOUND: 'BOND_NOT_FOUND',
  BOND_DEPLETED: 'BOND_DEPLETED',
  ESCROW_NOT_FOUND: 'ESCROW_NOT_FOUND',
  ESCROW_NOT_RELEASABLE: 'ESCROW_NOT_RELEASABLE',
  COOLDOWN_NOT_EXPIRED: 'COOLDOWN_NOT_EXPIRED',
  SLASH_ALREADY_PROPOSED: 'SLASH_ALREADY_PROPOSED',
  SLASH_NOT_APPROVED: 'SLASH_NOT_APPROVED',
  PROVIDER_NOT_CONFIGURED: 'PROVIDER_NOT_CONFIGURED',
} as const;
