// ============================================================================
// Authorization Service - Core Business Logic
// OPA Integration and Policy Evaluation
// ============================================================================

import axios from 'axios';
import { logger } from '../index.js';

const OPA_URL = process.env.OPA_URL || 'http://localhost:8181';
const ENABLE_DVN = process.env.ENABLE_DVN === 'true';
const ENABLE_ZK = process.env.ENABLE_ZK === 'true';
const ENABLE_TEE = process.env.ENABLE_TEE === 'true';
const ENABLE_ESCROW = process.env.ENABLE_ESCROW === 'true';

// ============================================================================
// Types
// ============================================================================

export interface AuthorizationRequest {
  agentDid: string;
  action: {
    type: 'tool_call' | 'message' | 'transaction' | 'data_access';
    name: string;
    target?: string;
    parameters?: Record<string, unknown>;
    amount?: number;
    currency?: string;
    metadata?: Record<string, unknown>;
  };
  context: {
    humanDid?: string;
    sessionId?: string;
    bindingId?: string;
    scopes?: string[];
    spendingLimits?: {
      maxAmount: number;
      currency: string;
      period: string;
      currentSpend?: number;
    };
    ipAddress?: string;
    userAgent?: string;
    riskScore?: number;
    // Phase 4: ZK proof context
    zkBindingProof?: {
      verified: boolean;
      circuitId?: string;
      publicSignals?: string[];
    };
    zkTrustProof?: {
      verified: boolean;
      publicSignals?: string[];
    };
    // Phase 4: Escrow check context
    escrowCheck?: {
      sufficient: boolean;
      availableBond?: number;
      requiredBond?: number;
      bondId?: string;
    };
    escrowId?: string;
  };
  agent?: {
    verificationStatus: string;
    verificationLevel?: string;
    trustScore: number;
    capabilities?: {
      actions: Array<{ name: string; riskLevel: string }>;
    };
    // Phase 4: TEE attestation status
    teeAttestation?: {
      status: string;
      platform?: string;
      tcbLevel?: string;
    };
  };
}

export interface AuthorizationResult {
  allowed: boolean;
  reason: string;
  requiresStepUp: boolean;
  stepUpMethod?: 'sms' | 'totp' | 'biometric' | 'email' | 'push';
  riskScore?: number;
  policyId?: string;
  evaluationTime?: number;
}

// ============================================================================
// Authorization Check
// ============================================================================

export async function checkAuthorization(request: AuthorizationRequest): Promise<AuthorizationResult> {
  const startTime = Date.now();

  try {
    // Build OPA input (includes Phase 4 feature flags and context)
    const opaInput = {
      agent: {
        did: request.agentDid,
        verification: request.agent || { verificationStatus: 'unknown', trustScore: 0 },
        teeAttestation: request.agent?.teeAttestation,
      },
      action: request.action,
      context: request.context,
      config: {
        enableDVN: ENABLE_DVN,
        enableZK: ENABLE_ZK,
        enableTEE: ENABLE_TEE,
        enableEscrow: ENABLE_ESCROW,
      },
      timestamp: new Date().toISOString(),
    };

    // Call OPA
    const response = await axios.post(`${OPA_URL}/v1/data/dat/authorization/allow`, {
      input: opaInput,
    });

    const allowed = response.data.result === true;

    // If denied, get the reason
    let reason = 'Authorized';
    let requiresStepUp = false;
    let stepUpMethod: AuthorizationResult['stepUpMethod'];

    if (!allowed) {
      // Get denial reasons from OPA
      const reasonsResponse = await axios.post(`${OPA_URL}/v1/data/dat/authorization/denial_reasons`, {
        input: opaInput,
      });

      reason = reasonsResponse.data.result?.[0] || 'Policy denied';

      // Check if step-up auth is needed
      const stepUpResponse = await axios.post(`${OPA_URL}/v1/data/dat/authorization/requires_step_up`, {
        input: opaInput,
      });

      if (stepUpResponse.data.result) {
        requiresStepUp = true;
        stepUpMethod = determineStepUpMethod(request);
      }
    }

    const evaluationTime = Date.now() - startTime;

    logger.info('Authorization check completed', {
      agentDid: request.agentDid,
      action: request.action.name,
      allowed,
      evaluationTime,
    });

    return {
      allowed,
      reason,
      requiresStepUp,
      stepUpMethod,
      riskScore: request.context.riskScore,
      evaluationTime,
    };
  } catch (error) {
    logger.error('OPA evaluation failed, using fallback', { error });
    return fallbackAuthorization(request, Date.now() - startTime);
  }
}

// ============================================================================
// Fallback Authorization (when OPA is unavailable)
// ============================================================================

function fallbackAuthorization(request: AuthorizationRequest, evaluationTime: number): AuthorizationResult {
  // Basic fallback rules
  const agent = request.agent;
  const context = request.context;
  const action = request.action;

  // Deny if agent not verified
  if (!agent || agent.verificationStatus !== 'verified') {
    return {
      allowed: false,
      reason: 'Agent not verified',
      requiresStepUp: false,
      evaluationTime,
    };
  }

  // Check scope
  if (context.scopes && !context.scopes.includes(action.name) && !context.scopes.includes('*')) {
    return {
      allowed: false,
      reason: 'Action not in scope',
      requiresStepUp: false,
      evaluationTime,
    };
  }

  // Check spending limits for transactions
  if (action.type === 'transaction' && action.amount && context.spendingLimits) {
    const { maxAmount, currentSpend = 0 } = context.spendingLimits;
    if (currentSpend + action.amount > maxAmount) {
      return {
        allowed: false,
        reason: 'Spending limit exceeded',
        requiresStepUp: true,
        stepUpMethod: 'biometric',
        evaluationTime,
      };
    }
  }

  // Check trust score (agent must maintain minimum trust)
  if (agent.trustScore !== undefined && agent.trustScore < 30) {
    return {
      allowed: false,
      reason: 'Agent trust score below acceptable threshold',
      requiresStepUp: false,
      evaluationTime,
    };
  }

  // Check risk score
  if (context.riskScore && context.riskScore > 0.7) {
    return {
      allowed: false,
      reason: 'Risk score too high',
      requiresStepUp: true,
      stepUpMethod: 'biometric',
      riskScore: context.riskScore,
      evaluationTime,
    };
  }

  return {
    allowed: true,
    reason: 'Fallback authorization passed',
    requiresStepUp: false,
    evaluationTime,
  };
}

// ============================================================================
// Step-Up Method Determination
// ============================================================================

function determineStepUpMethod(request: AuthorizationRequest): AuthorizationResult['stepUpMethod'] {
  const action = request.action;
  const riskScore = request.context.riskScore || 0;

  // High-risk transactions require biometric
  if (action.type === 'transaction' && action.amount && action.amount > 100) {
    return 'biometric';
  }

  // High risk score requires biometric
  if (riskScore > 0.7) {
    return 'biometric';
  }

  // Medium risk can use TOTP
  if (riskScore > 0.5) {
    return 'totp';
  }

  // Default to SMS
  return 'sms';
}

// ============================================================================
// Batch Authorization
// ============================================================================

export async function checkBatchAuthorization(
  requests: AuthorizationRequest[]
): Promise<AuthorizationResult[]> {
  return Promise.all(requests.map((req) => checkAuthorization(req)));
}
