/**
 * DAT Platform JavaScript/TypeScript SDK
 *
 * Official SDK for interacting with the DAT Platform - the identity and trust
 * layer for AI agents.
 *
 * @packageDocumentation
 */

export { DATClient, createClient, SecureCredentials, InputSanitizer, URLValidator, SecurityError } from './client';
export type { DATClientConfig } from './client';

export {
  Agent,
  AgentCard,
  Organization,
  Binding,
  Authorization,
  AuthorizationResult,
  ReputationScore,
  TrustSignal,
  AuditLog,
  AnomalyResult,
  VerificationStatus,
  VerificationLevel,
  ActionType,
  RiskLevel,
} from './types';
export type { HeartbeatResponse } from './types';

export {
  DATError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  RateLimitError,
  ServerError,
  ConnectionError,
  TimeoutError,
  AgentFrozenError,
} from './errors';

export { AgentsResource } from './resources/agents';
export { BindingsResource } from './resources/bindings';
export { AuthorizationResource } from './resources/authorization';
export { ReputationResource } from './resources/reputation';
export { AuditResource } from './resources/audit';
export { AnomalyResource } from './resources/anomaly';

// DLP exports
export { scanForPII } from './dlp';
export type { DlpCategory, DlpFinding, DlpScanResult } from './dlp';

// Network security exports
export {
  NetworkSecurityManager,
  IPv6Validator,
  DNSRebindingProtection,
  ResponseIntegrityVerifier,
  NetworkSecurityError,
  DEFAULT_TIMEOUT_CONFIG,
} from './network';
export type { TLSConfig, TimeoutConfig } from './network';
