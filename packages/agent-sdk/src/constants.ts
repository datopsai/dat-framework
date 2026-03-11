// ============================================================================
// DAT Agent SDK - Constants
// ============================================================================

/** Standard DAT HTTP header names */
export const DAT_HEADER_NAMES = {
  AGENT_DID: 'X-DAT-Agent-DID',
  SIGNATURE: 'X-DAT-Signature',
  TIMESTAMP: 'X-DAT-Timestamp',
  NONCE: 'X-DAT-Nonce',
  HUMAN_DID: 'X-DAT-Human-DID',
  SESSION_TOKEN: 'X-DAT-Session-Token',
  BINDING_ID: 'X-DAT-Binding-ID',
  AUTH_LEVEL: 'X-DAT-Auth-Level',
  REQUEST_ID: 'X-DAT-Request-ID',
  // Phase 4: New DAT headers
  ZK_PROOF: 'X-DAT-ZK-Proof',
  ZK_CIRCUIT: 'X-DAT-ZK-Circuit',
  ZK_PUBLIC_SIGNALS: 'X-DAT-ZK-Public-Signals',
  TEE_ATTESTATION_ID: 'X-DAT-TEE-Attestation-ID',
  ESCROW_ID: 'X-DAT-Escrow-ID',
} as const;

/** Default API endpoints for different networks */
export const DEFAULT_ENDPOINTS = {
  mainnet: 'https://api.dat.io',
  testnet: 'https://api.testnet.dat.io',
  local: 'http://localhost:3001',
} as const;

/** API version */
export const API_VERSION = 'v1';

/** Request timeout defaults (in milliseconds) */
export const TIMEOUT_DEFAULTS = {
  default: 30000,
  authorization: 5000,
  healthCheck: 3000,
  longRunning: 120000,
} as const;

/** Retry configuration defaults */
export const RETRY_DEFAULTS = {
  maxRetries: 3,
  baseDelay: 1000,
  maxDelay: 10000,
} as const;

/** Nonce length in bytes */
export const NONCE_LENGTH = 16;

/** Signature algorithm */
export const SIGNATURE_ALGORITHM = 'Ed25519';

/** DID method */
export const DID_METHOD = 'dat';

/** Verification levels */
export const VERIFICATION_LEVELS = {
  BASIC: 'basic',
  STANDARD: 'standard',
  ENHANCED: 'enhanced',
  MAXIMUM: 'maximum',
} as const;

/** Risk score thresholds */
export const RISK_THRESHOLDS = {
  LOW: 0.3,
  MEDIUM: 0.5,
  HIGH: 0.7,
  CRITICAL: 0.9,
} as const;

/** Action types */
export const ACTION_TYPES = {
  TOOL_CALL: 'tool_call',
  MESSAGE: 'message',
  TRANSACTION: 'transaction',
  DATA_ACCESS: 'data_access',
} as const;

/** Risk levels */
export const RISK_LEVELS = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical',
} as const;

/** Binding status */
export const BINDING_STATUS = {
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  REVOKED: 'revoked',
  EXPIRED: 'expired',
} as const;

/** Verification status */
export const VERIFICATION_STATUS = {
  UNVERIFIED: 'unverified',
  PENDING: 'pending',
  VERIFIED: 'verified',
  REVOKED: 'revoked',
} as const;
