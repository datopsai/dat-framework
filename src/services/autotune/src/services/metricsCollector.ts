// ============================================================================
// Metrics Collector — Fetches proxy metrics from target services
// ============================================================================

import { logger } from '../index.js';

const ANOMALY_DETECTION_URL = process.env.ANOMALY_DETECTION_URL || 'http://anomaly-detection-service:3008';
const REPUTATION_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const DAT_AGENT_URL = process.env.DAT_AGENT_URL || 'http://dat-agent-service:3018';
const ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

// ============================================================================
// Anomaly Detection Metrics
// ============================================================================

export async function fetchAnomalyMetrics(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${ANOMALY_DETECTION_URL}/api/v1/anomaly/metrics`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      logger.warn(`Anomaly metrics endpoint returned ${res.status}`);
      return getDefaultAnomalyMetrics();
    }

    const data = await res.json() as any;
    return {
      falsePositiveRate: data.falsePositiveRate ?? 0,
      detectionRate: data.detectionRate ?? 0,
      alertFatigue: data.alertFatigue ?? 0,
      modelAgreement: data.modelAgreement ?? 0,
    };
  } catch (err: any) {
    logger.warn(`Failed to fetch anomaly metrics: ${err.message}`);
    return getDefaultAnomalyMetrics();
  }
}

export async function fetchAnomalyConfig(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${ANOMALY_DETECTION_URL}/api/v1/anomaly/config`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      logger.warn(`Anomaly config endpoint returned ${res.status}`);
      return {};
    }

    const data = await res.json() as any;
    return data.config || data;
  } catch (err: any) {
    logger.warn(`Failed to fetch anomaly config: ${err.message}`);
    return {};
  }
}

function getDefaultAnomalyMetrics(): Record<string, number> {
  return {
    falsePositiveRate: 0.10,
    detectionRate: 0.50,
    alertFatigue: 50,
    modelAgreement: 0.40,
  };
}

// ============================================================================
// Trust/Reputation Metrics (for trust param tuner — Phase 3)
// ============================================================================

export async function fetchReputationMetrics(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${REPUTATION_URL}/api/v1/reputation/admin/metrics`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      return getDefaultReputationMetrics();
    }

    return await res.json() as Record<string, number>;
  } catch (err: any) {
    logger.warn(`Failed to fetch reputation metrics: ${err.message}`);
    return getDefaultReputationMetrics();
  }
}

function getDefaultReputationMetrics(): Record<string, number> {
  return {
    scoreDistributionEntropy: 0,
    goodBadSeparation: 0,
    scoreStability: 5,
    antiFarmingResistance: 10,
    recoveryRate: 20,
  };
}

// ============================================================================
// Skill Metrics (for skill optimizer — Phase 2)
// ============================================================================

export async function fetchSkillMetrics(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${DAT_AGENT_URL}/api/v1/agent/skills/metrics`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      return getDefaultSkillMetrics();
    }

    const body = await res.json() as any;
    // dat-agent returns { success, data: {...}, meta: {...} } — unwrap to flat metrics
    return body.data || body;
  } catch (err: any) {
    logger.warn(`Failed to fetch skill metrics: ${err.message}`);
    return getDefaultSkillMetrics();
  }
}

function getDefaultSkillMetrics(): Record<string, number> {
  return {
    resultCompleteness: 0,
    executionLatencyP50: 0,
    executionLatencyP95: 0,
    llmRetryRate: 0,
    taskCompletionRate: 0,
  };
}

// ============================================================================
// Reputation Config (for trust param tuner)
// ============================================================================

export async function fetchReputationConfig(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${REPUTATION_URL}/api/v1/reputation/admin/config`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      logger.warn(`Reputation config endpoint returned ${res.status}`);
      return {};
    }

    const data = await res.json() as any;
    return data.config || data;
  } catch (err: any) {
    logger.warn(`Failed to fetch reputation config: ${err.message}`);
    return {};
  }
}

// ============================================================================
// Skill Config (for skill optimizer)
// ============================================================================

export async function fetchSkillConfig(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${DAT_AGENT_URL}/api/v1/agent/skills/config`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      logger.warn(`Skill config endpoint returned ${res.status}`);
      return {};
    }

    const data = await res.json() as any;
    return data.config || data;
  } catch (err: any) {
    logger.warn(`Failed to fetch skill config: ${err.message}`);
    return {};
  }
}

// ============================================================================
// Governance Metrics (for gov calibrator)
// ============================================================================

export async function fetchGovernanceMetrics(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${DAT_AGENT_URL}/api/v1/agent/governance/metrics`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      return getDefaultGovernanceMetrics();
    }

    const body = await res.json() as any;
    // dat-agent returns { success, data: {...}, meta: {...} } — unwrap to flat metrics
    return body.data || body;
  } catch (err: any) {
    logger.warn(`Failed to fetch governance metrics: ${err.message}`);
    return getDefaultGovernanceMetrics();
  }
}

function getDefaultGovernanceMetrics(): Record<string, number> {
  return {
    approvalResolutionRate: 0,
    approvalAvgResponseMs: 0,
    delegationSuccessRate: 0,
    negotiationCompletionRate: 0,
    taskCompletionRate: 0,
  };
}

// ============================================================================
// Governance Config (for gov calibrator)
// ============================================================================

export async function fetchGovernanceConfig(): Promise<Record<string, number>> {
  try {
    const res = await fetchWithTimeout(`${DAT_AGENT_URL}/api/v1/agent/governance/config`, {
      headers: { 'X-Admin-Secret': ADMIN_SECRET },
    });

    if (!res.ok) {
      logger.warn(`Governance config endpoint returned ${res.status}`);
      return {};
    }

    const data = await res.json() as any;
    return data.config || data;
  } catch (err: any) {
    logger.warn(`Failed to fetch governance config: ${err.message}`);
    return {};
  }
}

// ============================================================================
// Helpers
// ============================================================================

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs: number = 5000): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}
