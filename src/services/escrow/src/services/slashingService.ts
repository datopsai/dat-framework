// ============================================================================
// Slashing Service - Slash proposal, voting, and execution
// ============================================================================

import { Prisma } from '../lib/prisma.js';
import type { PrismaClientType } from '../lib/prisma.js';
import { DATError, EscrowErrorCodes } from '@dat/types';
import { BondService } from './bondService.js';
import { EscrowService } from './escrowService.js';
import { logger } from '../index.js';
import { slashEventsTotal } from '../middleware/metrics.js';
import axios from 'axios';

export class SlashingService {
  constructor(
    private prisma: PrismaClientType,
    private bondService: BondService,
    private escrowService: EscrowService
  ) {}

  /**
   * Propose a slashing event
   */
  async proposeSlash(params: {
    bondId: string;
    agentDid: string;
    proposerDid: string;
    reason: string;
    evidenceHash: string;
    evidencePath?: string;
    slashPercentage: number;
    metadata?: Record<string, unknown>;
  }) {
    // Validate bond exists
    const bond = await this.bondService.getBond(params.bondId);

    // Check for existing pending slash on this bond+agent
    const existing = await this.prisma.slashEvent.findFirst({
      where: {
        bondId: params.bondId,
        agentDid: params.agentDid,
        status: { in: ['proposed', 'voting'] },
      },
    });

    if (existing) {
      throw new DATError(
        EscrowErrorCodes.SLASH_ALREADY_PROPOSED,
        `Slash already proposed for agent ${params.agentDid} on bond ${params.bondId}`,
        400,
        { existingSlashId: existing.id }
      );
    }

    // Calculate slash amount using Decimal for precision
    const slashAmount = new Prisma.Decimal(bond.amount).mul(new Prisma.Decimal(params.slashPercentage)).div(100);

    const slashEvent = await this.prisma.slashEvent.create({
      data: {
        bondId: params.bondId,
        agentDid: params.agentDid,
        proposerDid: params.proposerDid,
        proposalReason: params.reason,
        evidenceHash: params.evidenceHash,
        evidencePath: params.evidencePath,
        slashAmount,
        slashPercentage: new Prisma.Decimal(params.slashPercentage),
        status: 'proposed',
        metadata: (params.metadata || {}) as Prisma.InputJsonValue,
      },
    });

    slashEventsTotal.inc({ status: 'proposed' });
    logger.warn(`Slash proposed: ${slashEvent.id}`, {
      slashEventId: slashEvent.id,
      bondId: params.bondId,
      agentDid: params.agentDid,
      slashAmount,
      slashPercentage: params.slashPercentage,
    });

    // If DVN is enabled, create a verification round for the slash vote
    await this.requestDVNVote(slashEvent.id, params);

    // Freeze agent trust at 30 — suspected fraud containment
    await this.notifyReputationHardReset(
      params.agentDid, 'freeze', params.reason, slashEvent.id
    );

    return slashEvent;
  }

  /**
   * Get a slash event by ID
   */
  async getSlashEvent(slashEventId: string) {
    const event = await this.prisma.slashEvent.findUnique({
      where: { id: slashEventId },
      include: { bond: true },
    });

    if (!event) {
      throw new DATError(
        EscrowErrorCodes.ESCROW_NOT_FOUND,
        `Slash event not found: ${slashEventId}`,
        404
      );
    }

    return event;
  }

  /**
   * List slash events with filters
   */
  async listSlashEvents(params: {
    bondId?: string;
    agentDid?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.SlashEventWhereInput = {};
    if (params.bondId) where.bondId = params.bondId;
    if (params.agentDid) where.agentDid = params.agentDid;
    if (params.status) where.status = params.status;

    const [events, total] = await Promise.all([
      this.prisma.slashEvent.findMany({
        where,
        include: { bond: true },
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.slashEvent.count({ where }),
    ]);

    return { events, total };
  }

  /**
   * Execute an approved slash
   */
  async executeSlash(slashEventId: string, executedBy?: string) {
    const event = await this.getSlashEvent(slashEventId);

    if (event.status !== 'approved' && event.status !== 'proposed') {
      throw new DATError(
        EscrowErrorCodes.SLASH_NOT_APPROVED,
        `Slash event is ${event.status}, expected approved or proposed`,
        400
      );
    }

    const slashAmount = Number(event.slashAmount);

    // Slash the bond
    await this.bondService.slashFunds(event.bondId, slashAmount, slashEventId);

    // Update slash event
    const updated = await this.prisma.slashEvent.update({
      where: { id: slashEventId },
      data: {
        status: 'executed',
        executedAt: new Date(),
        executedBy: executedBy || 'system',
      },
    });

    slashEventsTotal.inc({ status: 'executed' });
    logger.warn(`Slash executed: ${slashEventId}, amount: ${slashAmount}`, {
      slashEventId,
      bondId: event.bondId,
      agentDid: event.agentDid,
      slashAmount,
    });

    // Hard reset: blacklist agent with trust = 0 (confirmed fraud)
    await this.notifyReputationHardReset(
      event.agentDid, 'blacklist', event.proposalReason, slashEventId, slashAmount
    );

    // Notify reputation service about the slash (trust signal)
    await this.notifyReputationService(event.agentDid, slashAmount, slashEventId);

    // Store evidence in audit storage
    await this.storeAuditEvidence(event, slashAmount);

    return updated;
  }

  /**
   * Update slash status from DVN vote result
   */
  async updateSlashStatus(
    slashEventId: string,
    dvnRoundId: string,
    decision: 'approved' | 'rejected'
  ) {
    const slashEvent = await this.prisma.slashEvent.update({
      where: { id: slashEventId },
      data: {
        status: decision,
        dvnRoundId,
      },
    });

    // If rejected, unfreeze the agent (slash was not confirmed)
    if (decision === 'rejected') {
      await this.notifyReputationHardReset(
        slashEvent.agentDid,
        'unfreeze',
        `Slash proposal rejected (DVN round: ${dvnRoundId})`,
        slashEventId
      );
    }

    return slashEvent;
  }

  /**
   * Request DVN vote for a slash proposal (fire-and-forget)
   */
  private async requestDVNVote(
    slashEventId: string,
    params: { bondId: string; agentDid: string; reason: string; evidenceHash: string }
  ) {
    const verifierServiceUrl = process.env.VERIFIER_SERVICE_URL;
    if (!verifierServiceUrl) {
      logger.info('DVN not configured, slash will require manual approval');
      return;
    }

    try {
      await axios.post(`${verifierServiceUrl}/api/v1/rounds/create`, {
        agentDid: params.agentDid,
        requestedLevel: 'standard',
        requesterDid: 'system',
        metadata: {
          type: 'slash_vote',
          slashEventId,
          bondId: params.bondId,
          reason: params.reason,
          evidenceHash: params.evidenceHash,
        },
      }, { timeout: 5000 });

      await this.prisma.slashEvent.update({
        where: { id: slashEventId },
        data: { status: 'voting' },
      });
    } catch (err) {
      logger.warn('Failed to request DVN vote for slash, will require manual approval', {
        slashEventId,
        error: (err as Error).message,
      });
    }
  }

  /**
   * Notify reputation service about a slash (fire-and-forget)
   */
  private async notifyReputationService(
    agentDid: string,
    slashAmount: number,
    slashEventId: string
  ) {
    const reputationUrl = process.env.REPUTATION_SERVICE_URL;
    if (!reputationUrl) return;

    try {
      await axios.post(`${reputationUrl}/api/v1/signals`, {
        agentDid,
        type: 'negative',
        category: 'fraud',
        source: 'system',
        signal: 'bond_slashed',
        weight: -1.0,
        evidence: slashEventId,
        metadata: { slashAmount },
      }, { timeout: 5000 });
    } catch (err) {
      logger.warn('Failed to notify reputation service of slash', {
        agentDid,
        slashEventId,
        error: (err as Error).message,
      });
    }
  }

  /**
   * Notify reputation service of escrow hard reset action (fire-and-forget).
   * freeze: slash proposed → lock trust at 30
   * blacklist: slash executed → reset trust to 0
   * unfreeze: slash rejected → restore to active
   */
  private async notifyReputationHardReset(
    agentDid: string,
    action: 'freeze' | 'blacklist' | 'unfreeze',
    reason: string,
    slashEventId: string,
    slashAmount?: number,
  ) {
    const reputationUrl = process.env.REPUTATION_SERVICE_URL;
    const adminSecret = process.env.REPUTATION_ADMIN_SECRET;
    if (!reputationUrl || !adminSecret) return;

    try {
      await axios.post(
        `${reputationUrl}/api/v1/reputation/${agentDid}/escrow-action`,
        { action, reason, slashEventId, slashAmount },
        {
          timeout: 5000,
          headers: { 'X-Admin-Secret': adminSecret },
        }
      );
    } catch (err) {
      logger.warn('Failed to notify reputation service of hard reset', {
        agentDid,
        action,
        slashEventId,
        error: (err as Error).message,
      });
    }
  }

  /**
   * Store slash evidence in audit storage (fire-and-forget)
   */
  private async storeAuditEvidence(
    event: any,
    slashAmount: number
  ) {
    const auditUrl = process.env.AUDIT_STORAGE_SERVICE_URL;
    if (!auditUrl) return;

    try {
      await axios.post(`${auditUrl}/api/v1/audit/logs`, {
        eventType: 'slash_executed',
        agentDid: event.agentDid,
        data: {
          slashEventId: event.id,
          bondId: event.bondId,
          slashAmount,
          slashPercentage: Number(event.slashPercentage),
          reason: event.proposalReason,
          evidenceHash: event.evidenceHash,
          proposerDid: event.proposerDid,
          executedAt: new Date().toISOString(),
        },
      }, { timeout: 5000 });
    } catch (err) {
      logger.warn('Failed to store slash evidence in audit', {
        slashEventId: event.id,
        error: (err as Error).message,
      });
    }
  }
}
