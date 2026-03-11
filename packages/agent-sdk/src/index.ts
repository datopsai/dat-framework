// ============================================================================
// DAT Agent SDK
// TypeScript SDK for integrating AI agents with the DAT Platform
// ============================================================================

export { DATClient, createDATClient } from './client';
export { DATSigner } from './signer';
export { DATInterceptor } from './interceptor';

// Types
export type {
  DATClientConfig,
  AgentIdentity,
  AgentCard,
  Binding,
  Session,
  AuthorizationRequest,
  AuthorizationResponse,
  SignedRequest,
  DATHeaders,
  // Credentials
  Credential,
  CreateCredentialInput,
  UpdateCredentialInput,
  CredentialResponse,
  CredentialListResponse,
  // Webhooks
  Webhook,
  WebhookDelivery,
  CreateWebhookInput,
  UpdateWebhookInput,
  WebhookResponse,
  WebhookListResponse,
  WebhookDeliveryResponse,
  WebhookDeliveryListResponse,
  WebhookPayload,
  WebhookHeaders,
} from './types';

// Enums and Constants
export {
  CredentialType,
  CredentialStatus,
  WebhookEventType,
  DeliveryStatus,
} from './types';

// Errors
export {
  DATError,
  AuthenticationError,
  AuthorizationError,
  NetworkError,
  ValidationError,
} from './errors';

// Constants
export { DAT_HEADER_NAMES, DEFAULT_ENDPOINTS } from './constants';

// Utilities
export { generateNonce, hashPayload, encodeBase64Url, decodeBase64Url } from './utils';
