// ============================================================================
// Okta Event Mapper
// Maps Okta System Log events to DAT trust signal updates
// ============================================================================

import { logger } from '../index';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006';

// ============================================================================
// Okta Event Type → DAT Signal Mapping
// Reference: docs/COMPETITIVE-STRATEGY.md Appendix A
// ============================================================================

interface DATSignalMapping {
  event: string;
  pillar?: string;
  impact?: string;
}

const OKTA_EVENT_MAP: Record<string, DATSignalMapping> = {
  'user.session.start':                     { event: 'action_success', pillar: 'reliability' },
  'user.authentication.auth_via_mfa':       { event: 'action_success', pillar: 'security' },
  'user.authentication.sso':                { event: 'action_success', pillar: 'reliability' },
  'policy.evaluate_sign_on.fail':           { event: 'action_failure', pillar: 'compliance' },
  'user.account.lock':                      { event: 'violation', pillar: 'security', impact: 'high' },
  'app.oauth2.token.grant.revoke':          { event: 'action_failure', pillar: 'security' },
  'security.threat.detected':               { event: 'fraud', pillar: 'security', impact: 'critical' },
  'user.lifecycle.deactivate':              { event: 'action_blocked', pillar: 'compliance' },
  'app.generic.unauth_app_access_attempt':  { event: 'violation', pillar: 'security', impact: 'high' },
};

// ============================================================================
// Okta Event Types
// ============================================================================

interface OktaEvent {
  uuid: string;
  published: string;
  eventType: string;
  severity: string;
  actor: {
    id: string;
    type: string;
    alternateId?: string;
    displayName?: string;
  };
  outcome: {
    result: string;
    reason?: string;
  };
  target?: Array<{
    id: string;
    type: string;
    displayName?: string;
  }>;
}

interface MappedSignal {
  agentDid: string;
  event: string;
  details: {
    source: string;
    oktaEventType: string;
    oktaEventId: string;
    oktaSeverity: string;
    oktaOutcome: string;
    pillar?: string;
    impact?: string;
    target?: string;
    actorDisplayName?: string;
    timestamp: string;
  };
}

// ============================================================================
// DID Resolution
// ============================================================================

/**
 * Look up the DAT agent DID for an Okta actor ID.
 * Redis key: dat:okta:mapping:{oktaActorId}
 */
export async function resolveAgentDid(oktaActorId: string): Promise<string | null> {
  let redis;
  try {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    const did = await redis.get(`dat:okta:mapping:${oktaActorId}`);
    return did;
  } catch (error) {
    logger.debug('Redis lookup failed for Okta actor', {
      oktaActorId,
      error: (error as Error).message,
    });
    return null;
  } finally {
    if (redis) await redis.quit();
  }
}

// ============================================================================
// Event Mapping
// ============================================================================

/**
 * Transform an Okta System Log event into a DAT signal.
 * Returns null if the event type is unknown or the actor has no DID mapping.
 */
export async function mapOktaEvent(oktaEvent: OktaEvent): Promise<MappedSignal | null> {
  // Look up signal mapping
  const mapping = OKTA_EVENT_MAP[oktaEvent.eventType];
  if (!mapping) {
    logger.debug('Unmapped Okta event type', { eventType: oktaEvent.eventType });
    return null;
  }

  // Resolve Okta actor to DAT DID
  const agentDid = await resolveAgentDid(oktaEvent.actor.id);
  if (!agentDid) {
    return null;
  }

  // Adjust event based on outcome — failed outcomes on success-type events
  // become failures
  let event = mapping.event;
  if (oktaEvent.outcome.result === 'FAILURE' && event === 'action_success') {
    event = 'action_failure';
  }

  return {
    agentDid,
    event,
    details: {
      source: 'okta_event_hook',
      oktaEventType: oktaEvent.eventType,
      oktaEventId: oktaEvent.uuid,
      oktaSeverity: oktaEvent.severity,
      oktaOutcome: oktaEvent.outcome.result,
      pillar: mapping.pillar,
      impact: mapping.impact,
      target: oktaEvent.target?.[0]?.displayName,
      actorDisplayName: oktaEvent.actor.displayName,
      timestamp: oktaEvent.published,
    },
  };
}

// ============================================================================
// Reputation Forwarding
// ============================================================================

/**
 * Forward a mapped signal to the reputation service.
 * Fire-and-forget with 2s timeout — never blocks the response.
 * Follows the monitoring → anomaly-detection forwarding pattern.
 */
export async function forwardToReputation(signal: MappedSignal): Promise<void> {
  try {
    await fetch(`${REPUTATION_SERVICE_URL}/api/v1/reputation/${signal.agentDid}/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: signal.event,
        details: signal.details,
      }),
      signal: AbortSignal.timeout(2000),
    });
    logger.debug('Forwarded Okta signal to reputation', {
      agentDid: signal.agentDid,
      event: signal.event,
    });
  } catch (err) {
    logger.debug('Reputation forwarding failed (best effort)', {
      error: (err as Error).message,
      agentDid: signal.agentDid,
    });
  }
}

// ============================================================================
// DID Mapping Management
// ============================================================================

/**
 * Register an Okta ID → DAT DID mapping in Redis.
 * Stores bidirectional mapping for reverse lookups.
 */
export async function registerMapping(oktaUserId: string, agentDid: string): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    await redis.set(`dat:okta:mapping:${oktaUserId}`, agentDid);
    await redis.set(`dat:okta:reverse:${agentDid}`, oktaUserId);
  } finally {
    await redis.quit();
  }
}

/**
 * Remove an Okta ID → DAT DID mapping from Redis.
 */
export async function removeMapping(oktaUserId: string): Promise<boolean> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const agentDid = await redis.get(`dat:okta:mapping:${oktaUserId}`);
    if (!agentDid) return false;

    await redis.del(`dat:okta:mapping:${oktaUserId}`);
    await redis.del(`dat:okta:reverse:${agentDid}`);
    return true;
  } finally {
    await redis.quit();
  }
}

/**
 * List all Okta ID → DAT DID mappings.
 * Scans Redis for dat:okta:mapping:* keys.
 */
export async function listMappings(): Promise<Array<{ oktaUserId: string; agentDid: string }>> {
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  try {
    const mappings: Array<{ oktaUserId: string; agentDid: string }> = [];
    let cursor = '0';

    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'dat:okta:mapping:*', 'COUNT', 100);
      cursor = nextCursor;

      for (const key of keys) {
        const oktaUserId = key.replace('dat:okta:mapping:', '');
        const agentDid = await redis.get(key);
        if (agentDid) {
          mappings.push({ oktaUserId, agentDid });
        }
      }
    } while (cursor !== '0');

    return mappings;
  } finally {
    await redis.quit();
  }
}

// ============================================================================
// Trust Tier Calculation
// ============================================================================

/**
 * Map a trust score to an Okta-friendly tier recommendation.
 * Used in trust query API responses.
 */
export function getTrustTier(trustScore: number): string {
  if (trustScore >= 80) return 'allow';
  if (trustScore >= 50) return 'allow_with_monitoring';
  if (trustScore >= 30) return 'step_up_authentication';
  return 'deny';
}
