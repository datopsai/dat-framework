// ============================================================================
// Anomaly Detection Service
// Behavioral Analysis and Risk Scoring
// ============================================================================

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
import { logger } from '../index.js';

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

// ============================================================================
// Types
// ============================================================================

export interface AgentEvent {
  eventId: string;
  timestamp: string;
  agentDid: string;
  humanDid?: string;
  sessionId?: string;
  action: {
    type: string;
    name: string;
    target?: string;
    parameters?: Record<string, unknown>;
  };
  context: {
    ipAddress?: string;
    userAgent?: string;
    geolocation?: { latitude: number; longitude: number; country?: string };
    deviceFingerprint?: string;
  };
  result: {
    status: string;
    responseTime: number;
    errorCode?: string;
  };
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
  riskFactors: Array<{ factor: string; score: number; weight: number; details: string }>;
  recommendation: 'allow' | 'monitor' | 'step_up' | 'block';
  assessedAt: Date;
}

// ============================================================================
// Risk Weights
// ============================================================================

const RISK_WEIGHTS = {
  velocity: 0.25,
  geoAnomaly: 0.2,
  behavior: 0.3,
  network: 0.15,
  history: 0.1,
};

// ============================================================================
// Calculate Risk Signals
// ============================================================================

export async function calculateRiskSignals(event: AgentEvent): Promise<RiskSignals> {
  const [velocityScore, geoAnomalyScore, behaviorScore, networkScore] = await Promise.all([
    calculateVelocityScore(event),
    calculateGeoAnomalyScore(event),
    calculateBehaviorScore(event),
    calculateNetworkScore(event),
  ]);

  const aggregateRisk =
    velocityScore * RISK_WEIGHTS.velocity +
    geoAnomalyScore * RISK_WEIGHTS.geoAnomaly +
    behaviorScore * RISK_WEIGHTS.behavior +
    networkScore * RISK_WEIGHTS.network;

  return {
    velocityScore,
    geoAnomalyScore,
    behaviorScore,
    networkScore,
    aggregateRisk: Math.min(1, aggregateRisk),
  };
}

// ============================================================================
// Velocity Analysis (Actions per minute)
// ============================================================================

async function calculateVelocityScore(event: AgentEvent): Promise<number> {
  const key = `velocity:${event.agentDid}`;
  const now = Date.now();
  const windowMs = 60000; // 1 minute

  // Add current event timestamp
  await redis.zadd(key, now, `${now}:${event.eventId}`);

  // Remove old entries
  await redis.zremrangebyscore(key, 0, now - windowMs);

  // Count events in window
  const count = await redis.zcard(key);

  // Set expiry
  await redis.expire(key, 120);

  // Normal: 0-10/min, Warning: 10-30/min, High: 30+/min
  if (count <= 10) return 0;
  if (count <= 30) return (count - 10) / 20 * 0.5;
  return Math.min(1, 0.5 + (count - 30) / 60 * 0.5);
}

// ============================================================================
// Geolocation Anomaly Detection
// ============================================================================

async function calculateGeoAnomalyScore(event: AgentEvent): Promise<number> {
  if (!event.context.geolocation) return 0;

  const key = `geo:${event.agentDid}`;
  const { latitude, longitude, country } = event.context.geolocation;

  // Get last known location
  const lastLocation = await redis.get(key);

  if (!lastLocation) {
    // First location, save and return low risk
    await redis.setex(key, 86400, JSON.stringify({ latitude, longitude, country, timestamp: Date.now() }));
    return 0;
  }

  const last = JSON.parse(lastLocation);
  const timeDiff = (Date.now() - last.timestamp) / 1000; // seconds

  // Calculate distance (Haversine formula simplified)
  const distance = calculateDistance(
    last.latitude, last.longitude,
    latitude, longitude
  );

  // Check if travel is physically possible (speed check)
  const maxPossibleSpeed = 1000; // km/h (faster than any commercial flight)
  const travelSpeed = distance / (timeDiff / 3600); // km/h

  // Update location
  await redis.setex(key, 86400, JSON.stringify({ latitude, longitude, country, timestamp: Date.now() }));

  if (travelSpeed > maxPossibleSpeed) {
    // Impossible travel detected
    return 1;
  }

  if (last.country && country && last.country !== country) {
    // Country changed - medium risk
    return 0.5;
  }

  return 0;
}

function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth's radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ============================================================================
// Behavior Analysis
// ============================================================================

async function calculateBehaviorScore(event: AgentEvent): Promise<number> {
  const key = `behavior:${event.agentDid}`;

  // Get behavior profile
  const profileData = await redis.get(key);
  const profile = profileData ? JSON.parse(profileData) : { actions: {}, total: 0 };

  // Update profile
  const actionKey = `${event.action.type}:${event.action.name}`;
  profile.actions[actionKey] = (profile.actions[actionKey] || 0) + 1;
  profile.total++;

  // Check for unusual action
  const expectedFrequency = profile.actions[actionKey] / profile.total;
  let score = 0;

  // New action type = higher risk
  if (profile.total > 10 && expectedFrequency < 0.01) {
    score = 0.6;
  } else if (profile.total > 100 && expectedFrequency < 0.001) {
    score = 0.8;
  }

  // Check for suspicious patterns
  if (event.action.type === 'transaction' && event.action.name.includes('transfer')) {
    score = Math.max(score, 0.4);
  }

  // Save profile
  await redis.setex(key, 86400 * 7, JSON.stringify(profile));

  return score;
}

// ============================================================================
// Network Analysis (IP reputation)
// ============================================================================

async function calculateNetworkScore(event: AgentEvent): Promise<number> {
  if (!event.context.ipAddress) return 0;

  const ip = event.context.ipAddress;

  // Check if IP is in known bad list (simplified)
  const isBadIp = await redis.sismember('bad_ips', ip);
  if (isBadIp) return 1;

  // Check if using known proxy/VPN (simplified check)
  const isProxy = await redis.sismember('proxy_ips', ip);
  if (isProxy) return 0.5;

  // Check IP reputation from cache
  const reputation = await redis.get(`ip:${ip}`);
  if (reputation) {
    return 1 - parseFloat(reputation);
  }

  return 0;
}

// ============================================================================
// Full Risk Assessment
// ============================================================================

export async function assessRisk(agentDid: string): Promise<RiskAssessment> {
  // Get recent events
  const recentEvents = await getRecentEvents(agentDid, 100);

  if (recentEvents.length === 0) {
    return {
      agentDid,
      riskScore: 0,
      riskFactors: [],
      recommendation: 'allow',
      assessedAt: new Date(),
    };
  }

  // Calculate aggregate signals
  const signals = await Promise.all(recentEvents.map(calculateRiskSignals));

  // Average scores
  const avgVelocity = signals.reduce((a, s) => a + s.velocityScore, 0) / signals.length;
  const avgGeo = signals.reduce((a, s) => a + s.geoAnomalyScore, 0) / signals.length;
  const avgBehavior = signals.reduce((a, s) => a + s.behaviorScore, 0) / signals.length;
  const avgNetwork = signals.reduce((a, s) => a + s.networkScore, 0) / signals.length;

  const riskScore =
    avgVelocity * RISK_WEIGHTS.velocity +
    avgGeo * RISK_WEIGHTS.geoAnomaly +
    avgBehavior * RISK_WEIGHTS.behavior +
    avgNetwork * RISK_WEIGHTS.network;

  const riskFactors = [
    { factor: 'velocity', score: avgVelocity, weight: RISK_WEIGHTS.velocity, details: `${recentEvents.length} events analyzed` },
    { factor: 'geoAnomaly', score: avgGeo, weight: RISK_WEIGHTS.geoAnomaly, details: 'Location consistency check' },
    { factor: 'behavior', score: avgBehavior, weight: RISK_WEIGHTS.behavior, details: 'Action pattern analysis' },
    { factor: 'network', score: avgNetwork, weight: RISK_WEIGHTS.network, details: 'IP reputation check' },
  ];

  let recommendation: RiskAssessment['recommendation'] = 'allow';
  if (riskScore > 0.8) recommendation = 'block';
  else if (riskScore > 0.6) recommendation = 'step_up';
  else if (riskScore > 0.3) recommendation = 'monitor';

  return {
    agentDid,
    riskScore: Math.min(1, riskScore),
    riskFactors,
    recommendation,
    assessedAt: new Date(),
  };
}

// ============================================================================
// Kill Switch
// ============================================================================

export async function activateKillSwitch(agentDid: string, reason: string): Promise<void> {
  await redis.set(`killswitch:${agentDid}`, JSON.stringify({
    activated: true,
    reason,
    timestamp: new Date().toISOString(),
  }));

  logger.warn('Kill switch activated', { agentDid, reason });
}

export async function isKillSwitchActive(agentDid: string): Promise<boolean> {
  const status = await redis.get(`killswitch:${agentDid}`);
  if (!status) return false;
  return JSON.parse(status).activated;
}

export async function deactivateKillSwitch(agentDid: string): Promise<void> {
  await redis.del(`killswitch:${agentDid}`);
  logger.info('Kill switch deactivated', { agentDid });
}

// ============================================================================
// Helper Functions
// ============================================================================

async function getRecentEvents(agentDid: string, limit: number): Promise<AgentEvent[]> {
  const events = await redis.lrange(`events:${agentDid}`, 0, limit - 1);
  return events.map((e) => JSON.parse(e));
}

export async function storeEvent(event: AgentEvent): Promise<void> {
  const key = `events:${event.agentDid}`;
  await redis.lpush(key, JSON.stringify(event));
  await redis.ltrim(key, 0, 999); // Keep last 1000 events
  await redis.expire(key, 86400 * 7); // 7 days
}
