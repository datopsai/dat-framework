// ============================================================================
// Negotiation Service — Agent-to-agent price/term negotiations (Phase 3B)
// Deterministic offer generation on responder side (no LLM calls)
// State machine: INITIATED → OFFERED → ACCEPTED/REJECTED/COUNTERED → DELEGATED/EXPIRED
// ============================================================================

import { v4 as uuidv4 } from 'uuid';
import { logger } from '../index';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { DATFrameworkAgent } from './datAgentIdentity';
import { DelegationService } from './delegationService';
import { MicropaymentService } from './micropaymentService';
import {
  ServiceRequest,
  ServiceOffer,
  NegotiationSessionInfo,
  NegotiationStatus,
  DelegationResult,
  TaskContext,
  NEGOTIATION_MAX_ROUNDS,
  NEGOTIATION_TIMEOUT_MS,
  NEGOTIATION_SESSION_TTL,
  TRUST_DISCOUNT_THRESHOLD_HIGH,
  TRUST_DISCOUNT_THRESHOLD_MED,
  COUNTER_ACCEPT_RATIO,
  COUNTER_OFFER_RATIO,
} from '../types';
import { getGovernanceOverrides } from '../routes/autotuneAdmin';

const NEGOTIATION_CACHE_PREFIX = 'dat:agent:negotiation:';
const ORG_WEBHOOK_URL = process.env.ORG_WEBHOOK_URL || '';
const SIEM_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

function forwardToSiem(
  eventType: string,
  data: Record<string, unknown>,
  agentDid?: string,
): void {
  if (!ORG_WEBHOOK_URL || !SIEM_ADMIN_SECRET) return;
  fetch(`${ORG_WEBHOOK_URL}/api/v1/siem/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': SIEM_ADMIN_SECRET,
    },
    body: JSON.stringify({
      orgDid: process.env.DAT_ORG_DID,
      agentDid,
      eventCategory: 'trust_signal',
      eventType,
      data,
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {}); // Fire-and-forget
}

export class NegotiationService {
  private agent: DATFrameworkAgent;
  private delegationService: DelegationService | null = null;
  private micropaymentService: MicropaymentService | null = null;

  constructor() {
    this.agent = DATFrameworkAgent.getInstance();
  }

  /**
   * Wire DelegationService reference (set by index.ts after both are created).
   * Needed for marketplace lookups and delegateTaskAsync().
   */
  setDelegationService(ds: DelegationService): void {
    this.delegationService = ds;
  }

  /**
   * Wire MicropaymentService reference (set by index.ts after both are created).
   * Needed for escrow hold before delegation.
   */
  setMicropaymentService(service: MicropaymentService): void {
    this.micropaymentService = service;
  }

  // ==========================================================================
  // Initiator-side methods
  // ==========================================================================

  /**
   * Initiate a price negotiation with a marketplace agent.
   * Looks up the responder's service pricing, generates a deterministic offer.
   */
  async initiateNegotiation(params: {
    targetDid: string;
    serviceType: string;
    request: ServiceRequest;
    initiatorTrust: number;
  }): Promise<NegotiationSessionInfo> {
    if (!this.delegationService) {
      throw new Error('DelegationService not wired. Call setDelegationService() first.');
    }

    const { targetDid, serviceType, request, initiatorTrust } = params;

    // Look up responder marketplace profile
    const profile = await this.delegationService.getAgentMarketplaceProfile(targetDid);
    if (!profile) {
      throw new Error(`Agent ${targetDid} does not have a marketplace profile.`);
    }

    // Find the requested service
    const service = profile.services.find(s => s.name === serviceType);
    if (!service) {
      const available = profile.services.map(s => s.name).join(', ') || 'none';
      throw new Error(`Agent ${targetDid} does not offer service "${serviceType}". Available: ${available}`);
    }

    // Validate responder trust
    if (request.requiredTrust && profile.trustScore < request.requiredTrust) {
      throw new Error(
        `Agent ${targetDid} trust (${profile.trustScore}) below required minimum (${request.requiredTrust}).`
      );
    }

    const sessionId = uuidv4();
    const now = new Date();

    // Fetch governance overrides for negotiation parameters
    const govOverrides = await getGovernanceOverrides();
    const effectiveMaxRounds = govOverrides.negotiationMaxRounds ?? NEGOTIATION_MAX_ROUNDS;
    const effectiveTimeoutMs = govOverrides.negotiationTimeoutMs ?? NEGOTIATION_TIMEOUT_MS;
    const effectiveAcceptRatio = govOverrides.counterAcceptRatio ?? COUNTER_ACCEPT_RATIO;

    const expiresAt = new Date(now.getTime() + effectiveTimeoutMs * effectiveMaxRounds);

    // Same-service: generate offer immediately (deterministic, no LLM)
    const offer = this.generateOffer({
      serviceType,
      basePrice: service.priceUsd,
      initiatorTrust,
      request,
      counterAcceptRatio: effectiveAcceptRatio,
    });

    // Create NegotiationSession in DB
    const session = await prisma.negotiationSession.create({
      data: {
        id: sessionId,
        initiatorDid: this.agent.getDID(),
        responderDid: targetDid,
        serviceType,
        serviceName: service.displayName,
        status: 'offered',
        request: request as any,
        currentOffer: offer as any,
        rounds: 1,
        maxRounds: effectiveMaxRounds,
        timeoutMs: effectiveTimeoutMs,
        initiatorTrust,
        responderTrust: profile.trustScore,
        effectiveTrust: this.delegationService.computeEffectiveTrust(initiatorTrust, profile.trustScore),
        expiresAt,
      },
    });

    const sessionInfo = this.toSessionInfo(session);

    // Cache in Redis
    await this.cacheSession(sessionInfo);

    logger.info('Negotiation initiated', {
      negotiationId: sessionId,
      responder: targetDid,
      serviceType,
      offeredPrice: offer.price,
      basePrice: service.priceUsd,
      trustDiscount: offer.trustDiscount,
    });

    // Forward to SIEM
    forwardToSiem('negotiation_initiated', {
      source: 'negotiation_service',
      negotiationId: sessionId,
      initiatorDid: this.agent.getDID(),
      responderDid: targetDid,
      serviceType,
      offeredPrice: offer.price,
      basePrice: service.priceUsd,
      trustDiscount: offer.trustDiscount || 0,
      initiatorTrust,
      responderTrust: profile.trustScore,
    }, this.agent.getDID());

    return sessionInfo;
  }

  /**
   * Respond to a marketplace agent's offer (accept, reject, or counter).
   */
  async respondToOffer(params: {
    negotiationId: string;
    action: 'accept' | 'reject' | 'counter';
    counterPrice?: number;
  }): Promise<NegotiationSessionInfo> {
    const { negotiationId, action, counterPrice } = params;

    // Load session
    const session = await prisma.negotiationSession.findUnique({
      where: { id: negotiationId },
    });

    if (!session) {
      throw new Error(`Negotiation ${negotiationId} not found.`);
    }

    // Check expiry
    if (new Date() > session.expiresAt) {
      await prisma.negotiationSession.update({
        where: { id: negotiationId },
        data: { status: 'expired' },
      });
      await this.invalidateCache(negotiationId);

      forwardToSiem('negotiation_expired', {
        source: 'negotiation_service',
        negotiationId,
        initiatorDid: session.initiatorDid,
        responderDid: session.responderDid,
        serviceType: session.serviceType,
        rounds: session.rounds,
        lastStatus: session.status,
      }, session.initiatorDid);

      throw new Error(`Negotiation ${negotiationId} has expired.`);
    }

    // Validate status
    if (session.status !== 'offered' && session.status !== 'countered') {
      throw new Error(
        `Cannot respond to negotiation in status "${session.status}". Must be "offered" or "countered".`
      );
    }

    let updatedSession;

    switch (action) {
      case 'accept': {
        const currentOffer = session.currentOffer as any as ServiceOffer;
        updatedSession = await prisma.negotiationSession.update({
          where: { id: negotiationId },
          data: {
            status: 'accepted',
            agreedPrice: currentOffer.price,
            agreedTerms: currentOffer as any,
          },
        });

        logger.info('Negotiation accepted', {
          negotiationId,
          agreedPrice: currentOffer.price,
        });

        forwardToSiem('negotiation_accepted', {
          source: 'negotiation_service',
          negotiationId,
          initiatorDid: session.initiatorDid,
          responderDid: session.responderDid,
          serviceType: session.serviceType,
          agreedPrice: currentOffer.price,
          rounds: session.rounds,
        }, session.initiatorDid);
        break;
      }

      case 'reject': {
        updatedSession = await prisma.negotiationSession.update({
          where: { id: negotiationId },
          data: { status: 'rejected' },
        });

        logger.info('Negotiation rejected', { negotiationId });

        forwardToSiem('negotiation_rejected', {
          source: 'negotiation_service',
          negotiationId,
          initiatorDid: session.initiatorDid,
          responderDid: session.responderDid,
          serviceType: session.serviceType,
          lastOfferedPrice: (session.currentOffer as any)?.price,
          rounds: session.rounds,
        }, session.initiatorDid);
        break;
      }

      case 'counter': {
        if (counterPrice === undefined || counterPrice <= 0) {
          throw new Error('counter_price is required and must be positive when action is "counter".');
        }

        // Check round limit
        if (session.rounds >= session.maxRounds) {
          await prisma.negotiationSession.update({
            where: { id: negotiationId },
            data: { status: 'expired' },
          });
          await this.invalidateCache(negotiationId);
          throw new Error(
            `Maximum negotiation rounds (${session.maxRounds}) reached. Negotiation expired.`
          );
        }

        // Same-service: evaluate counter immediately (deterministic)
        const request = session.request as any as ServiceRequest;
        // Look up base price from marketplace profile
        const profile = await this.delegationService!.getAgentMarketplaceProfile(session.responderDid);
        const service = profile?.services.find(s => s.name === session.serviceType);
        const basePrice = service?.priceUsd || (session.currentOffer as any)?.price || counterPrice;

        // Fetch governance overrides for counter-offer evaluation ratios
        const govOverrides = await getGovernanceOverrides();

        const evaluation = this.evaluateCounter({
          basePrice,
          counterPrice,
          currentRound: session.rounds,
          maxRounds: session.maxRounds,
          counterAcceptRatio: govOverrides.counterAcceptRatio,
          counterOfferRatio: govOverrides.counterOfferRatio,
        });

        if (evaluation.action === 'accept') {
          // Responder accepts the counter
          const acceptedOffer: ServiceOffer = {
            price: counterPrice,
            estimatedTimeMs: (session.currentOffer as any)?.estimatedTimeMs || 60000,
            conditions: `Counter-offer accepted at round ${session.rounds + 1}`,
            trustDiscount: (session.currentOffer as any)?.trustDiscount,
          };

          updatedSession = await prisma.negotiationSession.update({
            where: { id: negotiationId },
            data: {
              status: 'accepted',
              rounds: session.rounds + 1,
              agreedPrice: counterPrice,
              agreedTerms: acceptedOffer as any,
              currentOffer: acceptedOffer as any,
            },
          });

          logger.info('Counter-offer accepted by responder', {
            negotiationId,
            counterPrice,
            agreedPrice: counterPrice,
          });

          forwardToSiem('negotiation_accepted', {
            source: 'negotiation_service',
            negotiationId,
            initiatorDid: session.initiatorDid,
            responderDid: session.responderDid,
            serviceType: session.serviceType,
            agreedPrice: counterPrice,
            rounds: session.rounds + 1,
            viaCounter: true,
          }, session.initiatorDid);
        } else if (evaluation.action === 'counter') {
          // Responder counters back
          const counterOffer: ServiceOffer = {
            price: evaluation.price,
            estimatedTimeMs: (session.currentOffer as any)?.estimatedTimeMs || 60000,
            conditions: `Responder counter-offer at round ${session.rounds + 1}`,
            trustDiscount: (session.currentOffer as any)?.trustDiscount,
          };

          updatedSession = await prisma.negotiationSession.update({
            where: { id: negotiationId },
            data: {
              status: 'offered',
              rounds: session.rounds + 1,
              currentOffer: counterOffer as any,
            },
          });

          logger.info('Responder counter-offered', {
            negotiationId,
            yourCounter: counterPrice,
            responderCounter: evaluation.price,
            round: session.rounds + 1,
          });

          forwardToSiem('negotiation_countered', {
            source: 'negotiation_service',
            negotiationId,
            initiatorDid: session.initiatorDid,
            responderDid: session.responderDid,
            serviceType: session.serviceType,
            initiatorCounterPrice: counterPrice,
            responderCounterPrice: evaluation.price,
            round: session.rounds + 1,
          }, session.initiatorDid);
        } else {
          // Responder rejects (final round, price too low)
          updatedSession = await prisma.negotiationSession.update({
            where: { id: negotiationId },
            data: {
              status: 'rejected',
              rounds: session.rounds + 1,
            },
          });

          logger.info('Counter-offer rejected by responder (price too low)', {
            negotiationId,
            counterPrice,
            basePrice,
          });

          forwardToSiem('negotiation_rejected', {
            source: 'negotiation_service',
            negotiationId,
            initiatorDid: session.initiatorDid,
            responderDid: session.responderDid,
            serviceType: session.serviceType,
            counterPrice,
            basePrice,
            reason: 'Counter-offer below minimum threshold on final round',
            round: session.rounds + 1,
          }, session.initiatorDid);
        }
        break;
      }

      default:
        throw new Error(`Invalid action: "${action}". Must be "accept", "reject", or "counter".`);
    }

    const sessionInfo = this.toSessionInfo(updatedSession!);
    await this.cacheSession(sessionInfo);
    return sessionInfo;
  }

  /**
   * Check the current status of a negotiation session.
   */
  async checkNegotiation(negotiationId: string): Promise<NegotiationSessionInfo | null> {
    // Check cache first
    try {
      const cached = await redis.get(`${NEGOTIATION_CACHE_PREFIX}${negotiationId}`);
      if (cached) {
        return JSON.parse(cached) as NegotiationSessionInfo;
      }
    } catch { /* cache miss */ }

    const session = await prisma.negotiationSession.findUnique({
      where: { id: negotiationId },
    });

    if (!session) return null;

    // Check lazy expiry
    if (session.status === 'initiated' || session.status === 'offered' || session.status === 'countered') {
      if (new Date() > session.expiresAt) {
        await prisma.negotiationSession.update({
          where: { id: negotiationId },
          data: { status: 'expired' },
        });
        const expired = { ...session, status: 'expired' as const };
        const info = this.toSessionInfo(expired);
        await this.cacheSession(info);
        return info;
      }
    }

    const info = this.toSessionInfo(session);
    await this.cacheSession(info);
    return info;
  }

  /**
   * Delegate a task using an accepted negotiation agreement.
   * Validates negotiation is accepted, then calls delegationService.delegateTaskAsync().
   */
  async delegateWithAgreement(params: {
    negotiationId: string;
    taskContext: TaskContext;
  }): Promise<DelegationResult> {
    if (!this.delegationService) {
      throw new Error('DelegationService not wired. Call setDelegationService() first.');
    }

    const { negotiationId, taskContext } = params;

    const session = await prisma.negotiationSession.findUnique({
      where: { id: negotiationId },
    });

    if (!session) {
      throw new Error(`Negotiation ${negotiationId} not found.`);
    }

    if (session.status !== 'accepted') {
      throw new Error(
        `Cannot delegate with negotiation in status "${session.status}". Must be "accepted".`
      );
    }

    const request = session.request as any as ServiceRequest;
    const agreedTerms = session.agreedTerms as any as ServiceOffer;

    // --- Phase 3C: Micropayment escrow hold ---
    const agreedPrice = Number(session.agreedPrice || 0);
    let micropaymentId: string | undefined;

    if (agreedPrice > 0 && this.micropaymentService) {
      const skipPayment = this.micropaymentService.shouldSkipPayment(
        session.initiatorDid, session.responderDid
      );

      if (!skipPayment) {
        try {
          const holdResult = await this.micropaymentService.holdFunds({
            payerDid: session.initiatorDid,
            payeeDid: session.responderDid,
            amount: agreedPrice,
            delegationId: 'pending', // Updated after delegation created
            negotiationId,
            metadata: {
              serviceType: session.serviceType,
              agreedTerms: session.agreedTerms as any,
              initiatorTrust: Number(session.initiatorTrust),
              responderTrust: Number(session.responderTrust),
            },
          });
          micropaymentId = holdResult.id;
        } catch (holdErr: any) {
          logger.error('Micropayment hold failed — aborting delegation', {
            negotiationId,
            error: holdErr.message,
          });
          throw new Error(`Insufficient balance or payment hold failed: ${holdErr.message}`);
        }
      }
    }

    // Delegate the task with negotiation context in metadata
    let result: DelegationResult;
    try {
      result = await this.delegationService.delegateTaskAsync(
        {
          targetDid: session.responderDid,
          goal: request.taskDescription,
          context: `Negotiated agreement: $${session.agreedPrice} for ${session.serviceType}. Terms: ${JSON.stringify(agreedTerms)}`,
        },
        taskContext,
      );
    } catch (delegateErr: any) {
      // Refund held funds on delegation dispatch failure
      if (micropaymentId && this.micropaymentService) {
        await this.micropaymentService.refundFunds(
          'pending',
          `Delegation dispatch failed: ${delegateErr.message}`,
        ).catch(() => {});
      }
      throw delegateErr;
    }

    // Update session to delegated status
    if (result.status !== 'rejected' && result.status !== 'failed') {
      // Link micropayment to delegation
      if (micropaymentId && result.delegationId) {
        try {
          await prisma.micropaymentTransaction.update({
            where: { id: micropaymentId },
            data: { delegationId: result.delegationId },
          });
          await prisma.delegationRecord.update({
            where: { id: result.delegationId },
            data: { micropaymentId },
          });
          // Update Redis held tx reference with real delegationId
          await redis.rename(
            `dat:micropay:held:pending`,
            `dat:micropay:held:${result.delegationId}`,
          ).catch(() => {});
        } catch (linkErr: any) {
          logger.warn('Failed to link micropayment to delegation (non-fatal)', {
            micropaymentId, delegationId: result.delegationId, error: linkErr.message,
          });
        }
      }

      await prisma.negotiationSession.update({
        where: { id: negotiationId },
        data: {
          status: 'delegated',
          delegationId: result.delegationId,
          taskChainId: taskContext.taskChainId || undefined,
        },
      });
      await this.invalidateCache(negotiationId);

      logger.info('Negotiation delegated', {
        negotiationId,
        delegationId: result.delegationId,
        agreedPrice: Number(session.agreedPrice),
        micropaymentId: micropaymentId || null,
      });

      forwardToSiem('negotiation_delegated', {
        source: 'negotiation_service',
        negotiationId,
        delegationId: result.delegationId,
        initiatorDid: session.initiatorDid,
        responderDid: session.responderDid,
        serviceType: session.serviceType,
        agreedPrice: Number(session.agreedPrice),
        rounds: session.rounds,
        micropaymentId: micropaymentId || null,
      }, session.initiatorDid);
    } else {
      // Delegation rejected/failed at dispatch — refund held funds
      if (micropaymentId && this.micropaymentService) {
        await this.micropaymentService.refundFunds(
          'pending',
          `Delegation ${result.status} at dispatch`,
        ).catch((refErr: any) => {
          logger.warn('Micropayment refund after delegation rejection failed', {
            negotiationId, micropaymentId, error: refErr.message,
          });
        });
      }
    }

    return result;
  }

  // ==========================================================================
  // Responder-side methods (deterministic, no LLM)
  // ==========================================================================

  /**
   * Generate a price offer based on marketplace pricing and initiator trust.
   * Deterministic — no Claude API call.
   *
   * Trust-based pricing:
   *   trust >= 85  → 20% discount
   *   trust >= 70  → 10% discount
   *   otherwise    → base price
   *
   * If maxPrice < offer, try to accommodate down to 80% of base.
   */
  generateOffer(params: {
    serviceType: string;
    basePrice: number;
    initiatorTrust: number;
    request: ServiceRequest;
    counterAcceptRatio?: number;
  }): ServiceOffer {
    const { basePrice, initiatorTrust, request } = params;
    const effectiveAcceptRatio = params.counterAcceptRatio ?? COUNTER_ACCEPT_RATIO;

    let trustMultiplier = 1.0;
    let trustDiscount = 0;

    if (initiatorTrust >= TRUST_DISCOUNT_THRESHOLD_HIGH) {
      trustMultiplier = 0.80;
      trustDiscount = 20;
    } else if (initiatorTrust >= TRUST_DISCOUNT_THRESHOLD_MED) {
      trustMultiplier = 0.90;
      trustDiscount = 10;
    }

    let offeredPrice = Math.round(basePrice * trustMultiplier * 1_000_000) / 1_000_000; // 6 decimal places

    // If initiator's maxPrice is below offer but still >= accept threshold of base, accommodate
    if (request.maxPrice < offeredPrice && request.maxPrice >= basePrice * effectiveAcceptRatio) {
      offeredPrice = request.maxPrice;
    }

    return {
      price: offeredPrice,
      estimatedTimeMs: 60000, // Default 60s estimate
      conditions: trustDiscount > 0
        ? `${trustDiscount}% trust discount applied (trust score: ${initiatorTrust})`
        : undefined,
      trustDiscount: trustDiscount > 0 ? trustDiscount : undefined,
    };
  }

  /**
   * Evaluate a counter-offer from the initiator.
   * Deterministic decision:
   *   - Accept if counterPrice >= basePrice * 0.80 (80%)
   *   - Counter at basePrice * 0.90 (90%) if rounds remain
   *   - Reject on final round if price still < 80%
   */
  evaluateCounter(params: {
    basePrice: number;
    counterPrice: number;
    currentRound: number;
    maxRounds: number;
    counterAcceptRatio?: number;
    counterOfferRatio?: number;
  }): { action: 'accept' | 'counter' | 'reject'; price: number } {
    const { basePrice, counterPrice, currentRound, maxRounds } = params;
    const acceptThreshold = basePrice * (params.counterAcceptRatio ?? COUNTER_ACCEPT_RATIO);
    const counterTarget = basePrice * (params.counterOfferRatio ?? COUNTER_OFFER_RATIO);
    const roundsRemaining = maxRounds - currentRound;

    if (counterPrice >= acceptThreshold) {
      return { action: 'accept', price: counterPrice };
    }

    if (roundsRemaining > 1) {
      // Counter at 90% of base, but no lower than current counter
      const counterOffer = Math.max(counterTarget, counterPrice);
      return { action: 'counter', price: Math.round(counterOffer * 1_000_000) / 1_000_000 };
    }

    // Final round and price too low — reject
    return { action: 'reject', price: counterPrice };
  }

  // ==========================================================================
  // A2A Handler (for incoming negotiation requests from external agents)
  // ==========================================================================

  /**
   * Handle an incoming negotiation request from an external agent via A2A.
   * For same-service v1, this is called internally. For cross-service, via HTTP.
   */
  async handleIncomingNegotiation(params: {
    initiatorDid: string;
    serviceType: string;
    request: ServiceRequest;
    initiatorTrust: number;
  }): Promise<NegotiationSessionInfo> {
    // Reuses the same flow as initiateNegotiation but from the responder's perspective
    // For v1 (same-service), this mirrors initiateNegotiation since we're both sides
    return this.initiateNegotiation({
      targetDid: this.agent.getDID(), // responder is self
      serviceType: params.serviceType,
      request: params.request,
      initiatorTrust: params.initiatorTrust,
    });
  }

  // ==========================================================================
  // Helpers
  // ==========================================================================

  private toSessionInfo(session: any): NegotiationSessionInfo {
    return {
      id: session.id,
      initiatorDid: session.initiatorDid,
      responderDid: session.responderDid,
      serviceType: session.serviceType,
      serviceName: session.serviceName || null,
      status: session.status as NegotiationStatus,
      request: session.request as any as ServiceRequest,
      currentOffer: session.currentOffer ? (session.currentOffer as any as ServiceOffer) : null,
      rounds: session.rounds,
      maxRounds: session.maxRounds,
      agreedPrice: session.agreedPrice ? Number(session.agreedPrice) : null,
      delegationId: session.delegationId || null,
      initiatorTrust: Number(session.initiatorTrust),
      responderTrust: session.responderTrust ? Number(session.responderTrust) : null,
      effectiveTrust: session.effectiveTrust ? Number(session.effectiveTrust) : null,
      expiresAt: session.expiresAt instanceof Date ? session.expiresAt.toISOString() : String(session.expiresAt),
      createdAt: session.createdAt instanceof Date ? session.createdAt.toISOString() : String(session.createdAt),
    };
  }

  private async cacheSession(info: NegotiationSessionInfo): Promise<void> {
    try {
      await redis.set(
        `${NEGOTIATION_CACHE_PREFIX}${info.id}`,
        JSON.stringify(info),
        'EX',
        NEGOTIATION_SESSION_TTL,
      );
    } catch { /* non-critical cache failure */ }
  }

  private async invalidateCache(negotiationId: string): Promise<void> {
    try {
      await redis.del(`${NEGOTIATION_CACHE_PREFIX}${negotiationId}`);
    } catch { /* non-critical */ }
  }
}
