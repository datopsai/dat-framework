// ============================================================================
// Escrow Service - Escrow lifecycle management
// ============================================================================

import { Prisma } from '../lib/prisma.js';
import type { PrismaClientType } from '../lib/prisma.js';
import { DATError, EscrowErrorCodes } from '@dat/types';
import { BondService } from './bondService.js';
import { logger } from '../index.js';
import { escrowsTotal } from '../middleware/metrics.js';

export class EscrowService {
  constructor(
    private prisma: PrismaClientType,
    private bondService: BondService
  ) {}

  /**
   * Lock an escrow for a high-risk action
   */
  async lockEscrow(params: {
    bondId: string;
    agentDid: string;
    actionType: string;
    actionName: string;
    actionAmount?: number;
    actionCurrency?: string;
    escrowAmount: number;
    cooldownPeriod: number;
    authorizationId?: string;
    metadata?: Record<string, unknown>;
  }) {
    // Lock funds on the bond first
    await this.bondService.lockFunds(params.bondId, params.escrowAmount);

    try {
      const lockExpiresAt = new Date(
        Date.now() + params.cooldownPeriod * 1000
      );

      const escrow = await this.prisma.escrow.create({
        data: {
          bondId: params.bondId,
          agentDid: params.agentDid,
          actionType: params.actionType,
          actionName: params.actionName,
          actionAmount: params.actionAmount
            ? new Prisma.Decimal(params.actionAmount)
            : null,
          actionCurrency: params.actionCurrency,
          escrowAmount: new Prisma.Decimal(params.escrowAmount),
          status: 'locked',
          cooldownPeriod: params.cooldownPeriod,
          lockExpiresAt,
          authorizationId: params.authorizationId,
          metadata: (params.metadata || {}) as any,
        },
      });

      escrowsTotal.inc({ action_type: params.actionType, status: 'locked' });
      logger.info(`Escrow locked: ${escrow.id}`, {
        escrowId: escrow.id,
        bondId: params.bondId,
        agentDid: params.agentDid,
        amount: params.escrowAmount,
        cooldown: params.cooldownPeriod,
      });

      return escrow;
    } catch (err) {
      // If escrow creation fails, unlock the funds
      await this.bondService.unlockFunds(params.bondId, params.escrowAmount);
      throw err;
    }
  }

  /**
   * Get an escrow by ID
   */
  async getEscrow(escrowId: string) {
    const escrow = await this.prisma.escrow.findUnique({
      where: { id: escrowId },
      include: { bond: true },
    });

    if (!escrow) {
      throw new DATError(
        EscrowErrorCodes.ESCROW_NOT_FOUND,
        `Escrow not found: ${escrowId}`,
        404
      );
    }

    return escrow;
  }

  /**
   * Release an escrow after cooldown period
   */
  async releaseEscrow(escrowId: string) {
    const escrow = await this.getEscrow(escrowId);

    if (escrow.status !== 'locked' && escrow.status !== 'releasing') {
      throw new DATError(
        EscrowErrorCodes.ESCROW_NOT_RELEASABLE,
        `Escrow is ${escrow.status}, cannot release`,
        400
      );
    }

    // Check if cooldown has expired
    if (escrow.lockExpiresAt && new Date() < escrow.lockExpiresAt) {
      throw new DATError(
        EscrowErrorCodes.COOLDOWN_NOT_EXPIRED,
        `Cooldown expires at ${escrow.lockExpiresAt.toISOString()}`,
        400,
        { expiresAt: escrow.lockExpiresAt.toISOString() }
      );
    }

    // Check for pending slash events
    const pendingSlash = await this.prisma.slashEvent.findFirst({
      where: {
        bondId: escrow.bondId,
        agentDid: escrow.agentDid,
        status: { in: ['proposed', 'voting'] },
      },
    });

    if (pendingSlash) {
      throw new DATError(
        EscrowErrorCodes.ESCROW_NOT_RELEASABLE,
        `Cannot release: pending slash event ${pendingSlash.id}`,
        400,
        { slashEventId: pendingSlash.id }
      );
    }

    // Release: unlock funds on bond
    await this.bondService.unlockFunds(escrow.bondId, Number(escrow.escrowAmount));

    const updated = await this.prisma.escrow.update({
      where: { id: escrowId },
      data: {
        status: 'released',
        releasedAt: new Date(),
      },
    });

    escrowsTotal.inc({ action_type: escrow.actionType, status: 'released' });
    logger.info(`Escrow released: ${escrowId}`, { escrowId, bondId: escrow.bondId });

    return updated;
  }

  /**
   * Mark an escrow as slashed
   */
  async slashEscrow(escrowId: string, slashEventId: string) {
    const escrow = await this.getEscrow(escrowId);

    const updated = await this.prisma.escrow.update({
      where: { id: escrowId },
      data: {
        status: 'slashed',
        slashedAt: new Date(),
        slashEventId,
      },
    });

    escrowsTotal.inc({ action_type: escrow.actionType, status: 'slashed' });
    logger.warn(`Escrow slashed: ${escrowId}`, { escrowId, slashEventId });

    return updated;
  }

  /**
   * List escrows with filters
   */
  async listEscrows(params: {
    bondId?: string;
    agentDid?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.EscrowWhereInput = {};
    if (params.bondId) where.bondId = params.bondId;
    if (params.agentDid) where.agentDid = params.agentDid;
    if (params.status) where.status = params.status;

    const [escrows, total] = await Promise.all([
      this.prisma.escrow.findMany({
        where,
        include: { bond: true },
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.escrow.count({ where }),
    ]);

    return { escrows, total };
  }

  /**
   * Process expired escrows (background task)
   * Moves escrows past cooldown from 'locked' to 'releasing'
   */
  async processExpiredEscrows() {
    const expired = await this.prisma.escrow.findMany({
      where: {
        status: 'locked',
        lockExpiresAt: { lte: new Date() },
      },
      take: 100,
    });

    for (const escrow of expired) {
      try {
        await this.prisma.escrow.update({
          where: { id: escrow.id },
          data: { status: 'releasing' },
        });
        logger.info(`Escrow ${escrow.id} moved to releasing (cooldown expired)`);
      } catch (err) {
        logger.error(`Failed to process expired escrow ${escrow.id}`, { error: err });
      }
    }

    return expired.length;
  }
}
