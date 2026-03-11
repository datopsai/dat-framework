// ============================================================================
// DAT Identity Service - Webhook Types
// ============================================================================

import { z } from 'zod';

// ============================================================================
// Webhook Event Types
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

export const ALL_WEBHOOK_EVENTS = Object.values(WebhookEventType);

// ============================================================================
// Delivery Status
// ============================================================================

export const DeliveryStatus = {
  PENDING: 'pending',
  SUCCESS: 'success',
  FAILED: 'failed',
  RETRYING: 'retrying',
} as const;

export type DeliveryStatus = (typeof DeliveryStatus)[keyof typeof DeliveryStatus];

// ============================================================================
// Zod Schemas
// ============================================================================

// URL validation that blocks internal/private IPs
const webhookUrlSchema = z.string().url().refine((url) => {
  try {
    const parsed = new URL(url);

    // Must be HTTPS
    if (parsed.protocol !== 'https:') {
      return false;
    }

    const hostname = parsed.hostname.toLowerCase();

    // Block localhost
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
      return false;
    }

    // Block private IP ranges
    const privatePatterns = [
      /^10\./,
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./,
      /^192\.168\./,
      /^169\.254\./,
      /^0\./,
    ];

    for (const pattern of privatePatterns) {
      if (pattern.test(hostname)) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}, {
  message: 'Webhook URL must be HTTPS and cannot point to localhost or private IP addresses',
});

export const createWebhookSchema = z.object({
  url: webhookUrlSchema,
  events: z.array(z.string()).min(1, 'At least one event type is required'),
  description: z.string().max(500).optional(),
  customHeaders: z.record(z.string()).optional(),
  metadata: z.record(z.any()).optional(),
});

export const updateWebhookSchema = z.object({
  url: webhookUrlSchema.optional(),
  events: z.array(z.string()).min(1).optional(),
  description: z.string().max(500).optional(),
  customHeaders: z.record(z.string()).optional(),
  active: z.boolean().optional(),
  metadata: z.record(z.any()).optional(),
});

// ============================================================================
// TypeScript Interfaces
// ============================================================================

export interface Webhook {
  id: string;
  agentDid: string;
  organizationDid: string;
  url: string;
  events: string[];
  secretHash: string;
  active: boolean;
  description?: string;
  customHeaders?: Record<string, string>;
  lastTriggeredAt?: Date;
  lastSuccessAt?: Date;
  lastFailureAt?: Date;
  consecutiveFailures: number;
  autoDisabled: boolean;
  disabledAt?: Date;
  disabledReason?: string;
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  eventType: string;
  eventId: string;
  payload: Record<string, any>;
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

export interface WebhookEvent {
  id: string;
  eventType: string;
  sourceService: string;
  resourceType: string;
  resourceId: string;
  payload: Record<string, any>;
  processedAt?: Date;
  deliveryCount: number;
  createdAt: Date;
}

export interface CreateWebhookInput {
  url: string;
  events: string[];
  description?: string;
  customHeaders?: Record<string, string>;
  metadata?: Record<string, any>;
}

export interface UpdateWebhookInput {
  url?: string;
  events?: string[];
  description?: string;
  customHeaders?: Record<string, string>;
  active?: boolean;
  metadata?: Record<string, any>;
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
  // Note: secret is only returned on creation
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

// ============================================================================
// Webhook Payload Types
// ============================================================================

export interface WebhookPayload {
  id: string;
  type: WebhookEventType;
  timestamp: string;
  data: Record<string, any>;
}

export interface WebhookHeaders {
  'X-DAT-Webhook-ID': string;
  'X-DAT-Webhook-Timestamp': string;
  'X-DAT-Webhook-Signature': string;
  'X-DAT-Event-Type': string;
  'X-DAT-Delivery-ID': string;
  'Content-Type': 'application/json';
}

// ============================================================================
// Retry Configuration
// ============================================================================

export const RETRY_DELAYS = [
  0,           // Immediate
  30 * 1000,   // 30 seconds
  2 * 60 * 1000,   // 2 minutes
  10 * 60 * 1000,  // 10 minutes
  60 * 60 * 1000,  // 1 hour
  4 * 60 * 60 * 1000, // 4 hours
];

export const MAX_RETRY_ATTEMPTS = RETRY_DELAYS.length;
export const MAX_CONSECUTIVE_FAILURES = 10; // Auto-disable after this many failures
