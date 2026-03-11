// ============================================================================
// DAT Org Webhook Service - SIEM Export Types
// ============================================================================

import { z } from 'zod';

// ============================================================================
// SIEM Event Categories & Types
// ============================================================================

export const SiemEventCategory = {
  TRUST_SIGNAL: 'trust_signal',
  SECURITY_EVENT: 'security_event',
  INVESTIGATION: 'investigation',
  APPROVAL: 'approval',
  USER_ACTION: 'user_action',
  COMPLIANCE_REPORT: 'compliance_report',
  SHADOW_AGENT: 'shadow_agent',
} as const;

export type SiemEventCategory = (typeof SiemEventCategory)[keyof typeof SiemEventCategory];

export const ALL_SIEM_EVENT_CATEGORIES = Object.values(SiemEventCategory);

// ============================================================================
// SIEM Envelope (standardized JSON sent to external SIEM)
// ============================================================================

export interface SiemEnvelope {
  version: string;         // "1.0"
  id: string;              // Unique event ID
  timestamp: string;       // ISO 8601
  source: string;          // "dat-platform"
  orgDid: string;          // Organization DID
  eventCategory: SiemEventCategory;
  eventType: string;       // e.g. "action_success", "login_failed", "state_change", "vote"
  severity: number;        // 1-10 (1=info, 10=critical)
  agentDid?: string;       // Agent DID if applicable
  data: Record<string, any>;
  signature?: string;      // Ed25519 signature (hex) of the envelope (excluding this field)
  signedAt?: string;       // ISO 8601 — when the signature was produced
  signerPublicKey?: string; // Ed25519 public key (hex) for verification
}

// ============================================================================
// SIEM Auth Types
// ============================================================================

export const SiemAuthType = {
  BEARER: 'bearer',   // Authorization: Bearer <token>
  HEADER: 'header',   // Custom header name + value
  NONE: 'none',       // No auth
} as const;

export type SiemAuthType = (typeof SiemAuthType)[keyof typeof SiemAuthType];

// ============================================================================
// Severity Mapping
// ============================================================================

export function mapSeverity(category: SiemEventCategory, eventType: string): number {
  // Fraud / blacklisted → critical (9-10)
  if (eventType === 'fraud' || eventType === 'blacklisted') return 10;
  if (eventType === 'threat_detected') return 9;

  // Violations / frozen → high (7-8)
  if (eventType === 'violation' || eventType === 'frozen') return 8;
  if (eventType === 'account_locked' || eventType === 'action_blocked') return 7;

  // Failures → medium (5-6)
  if (eventType === 'action_failure' || eventType === 'login_failed') return 6;
  if (eventType === '2fa_failed' || eventType === 'selective_reporting_penalty') return 5;

  // Warnings → low-medium (3-4)
  if (eventType === 'warning' || eventType === 'silence_warning') return 4;
  if (eventType === 'rejected') return 3;
  if (eventType === 'tool_denied' || eventType === 'auth_service_unavailable') return 4;

  // Success / info → low (1-2)
  if (eventType === 'action_success' || eventType === 'approved') return 2;
  if (eventType === 'login_success' || eventType === 'exonerated') return 1;
  if (eventType === 'skill_created' || eventType === 'skill_disabled') return 2;
  if (eventType === 'negotiation_initiated' || eventType === 'negotiation_accepted') return 2;
  if (eventType === 'negotiation_rejected' || eventType === 'negotiation_countered') return 3;
  if (eventType === 'negotiation_delegated') return 2;
  if (eventType === 'negotiation_expired') return 3;

  // Micropayment events (Phase 3C)
  if (eventType === 'micropayment_held' || eventType === 'micropayment_settled') return 2;
  if (eventType === 'micropayment_refunded' || eventType === 'micropayment_seeded') return 3;
  if (eventType === 'micropayment_hold_failed') return 5;
  if (eventType === 'micropayment_settle_failed') return 6;

  // User action events (low severity — audit trail)
  if (category === SiemEventCategory.USER_ACTION) {
    if (eventType.startsWith('delete_') || eventType.startsWith('post_team')) return 4;
    if (eventType.startsWith('post_') || eventType.startsWith('put_') || eventType.startsWith('patch_')) return 3;
    return 2; // GET requests, general reads
  }

  // Shadow agent events
  if (eventType === 'shadow_agent_detected') return 5;
  if (eventType === 'shadow_agent_blocked') return 7;
  if (eventType === 'shadow_agent_registered') return 4;

  // Category-based fallback
  switch (category) {
    case SiemEventCategory.SECURITY_EVENT: return 6;
    case SiemEventCategory.INVESTIGATION: return 5;
    case SiemEventCategory.APPROVAL: return 3;
    case SiemEventCategory.TRUST_SIGNAL: return 3;
    case SiemEventCategory.COMPLIANCE_REPORT: return 2;
    case SiemEventCategory.SHADOW_AGENT: return 5;
    default: return 3;
  }
}

// ============================================================================
// Zod Schemas for Config Validation
// ============================================================================

const siemUrlSchema = z.string().url().refine((url) => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}, {
  message: 'SIEM endpoint URL must be HTTP(S) and cannot point to localhost',
});

export const createSiemConfigSchema = z.object({
  endpointUrl: siemUrlSchema,
  authType: z.enum(['bearer', 'header', 'none']).default('bearer'),
  authToken: z.string().max(2000).optional(),
  authHeaderName: z.string().max(100).optional(),
  eventTypes: z.array(z.enum(['trust_signal', 'security_event', 'investigation', 'approval', 'user_action', 'compliance_report', 'shadow_agent']))
    .min(1, 'At least one event type is required'),
  enabled: z.boolean().default(true),
});

export const updateSiemConfigSchema = createSiemConfigSchema;

// ============================================================================
// Internal Intake Schema (from source services)
// ============================================================================

export const siemEventIntakeSchema = z.object({
  orgDid: z.string().optional(),      // Provide orgDid OR agentDid (org looked up from agent)
  eventCategory: z.enum(['trust_signal', 'security_event', 'investigation', 'approval', 'user_action', 'compliance_report', 'shadow_agent']),
  eventType: z.string().min(1).max(100),
  agentDid: z.string().optional(),
  data: z.record(z.any()).default({}),
}).refine(d => d.orgDid || d.agentDid, {
  message: 'Either orgDid or agentDid must be provided',
});

// ============================================================================
// Constants
// ============================================================================

export const SIEM_MAX_CONSECUTIVE_FAILURES = 10;
export const SIEM_DELIVERY_TIMEOUT_MS = 5000;
export const SIEM_REDIS_CACHE_PREFIX = 'dat:siem:config:';
export const SIEM_REDIS_CACHE_TTL = 300; // 5 minutes
