// ============================================================================
// Bond Service - Core business logic for bond management
// ============================================================================

import { Prisma } from '../lib/prisma.js';
import type { PrismaClientType } from '../lib/prisma.js';
import { DATError, EscrowErrorCodes } from '@dat/types';
import { logger } from '../index.js';
import { bondsTotal, bondBalance } from '../middleware/metrics.js';

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';

export class BondService {
  constructor(private prisma: PrismaClientType) {}

  /**
   * Notify the reputation service when an agent's bond balance changes.
   * This updates the Proof of Stake trust multiplier.
   * Fire-and-forget — never blocks the caller.
   */
  private async notifyReputationBondChange(agentDid: string): Promise<void> {
    if (!agentDid) return;

    try {
      // Sum all active bonds for this agent
      const activeBonds = await this.prisma.bond.findMany({
        where: { agentDid, status: { in: ['active', 'locked'] } },
        select: { availableAmount: true, lockedAmount: true, amount: true },
      });

      const totalActiveBond = activeBonds.reduce(
        (sum, b) => sum + Number(b.amount),
        0,
      );

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (REPUTATION_ADMIN_SECRET) {
        headers['X-Admin-Secret'] = REPUTATION_ADMIN_SECRET;
      }

      await fetch(
        `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}/bond-update`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ totalActiveBond }),
          signal: AbortSignal.timeout(3000),
        },
      );
    } catch (err) {
      logger.warn('Failed to notify reputation of bond change (best effort)', {
        agentDid,
        error: (err as Error).message,
      });
    }
  }

  /**
   * Deposit a new bond for an organization
   */
  async deposit(params: {
    organizationDid: string;
    agentDid?: string;
    amount: number;
    currency?: string;
    providerType?: string;
    providerRef?: string;
    metadata?: Record<string, unknown>;
  }) {
    const currency = params.currency || 'DAT_CREDIT';
    const providerType = params.providerType || 'internal';

    const bond = await this.prisma.$transaction(async (tx) => {
      const newBond = await tx.bond.create({
        data: {
          organizationDid: params.organizationDid,
          agentDid: params.agentDid,
          amount: new Prisma.Decimal(params.amount),
          currency,
          status: 'active',
          lockedAmount: new Prisma.Decimal(0),
          availableAmount: new Prisma.Decimal(params.amount),
          providerType,
          providerRef: params.providerRef,
          metadata: (params.metadata || {}) as Prisma.InputJsonValue,
        },
      });

      // Record the deposit transaction
      await tx.bondTransaction.create({
        data: {
          bondId: newBond.id,
          type: 'deposit',
          amount: new Prisma.Decimal(params.amount),
          currency,
          balanceAfter: new Prisma.Decimal(params.amount),
          lockedAfter: new Prisma.Decimal(0),
          description: `Initial bond deposit of ${params.amount} ${currency}`,
        },
      });

      return newBond;
    });

    bondsTotal.inc({ provider_type: providerType, currency });
    logger.info(`Bond deposited: ${bond.id} for org ${params.organizationDid}`, {
      bondId: bond.id,
      amount: params.amount,
      currency,
    });

    // Notify reputation service of bond change (Proof of Stake multiplier)
    if (params.agentDid) {
      this.notifyReputationBondChange(params.agentDid).catch(() => {});
    }

    return bond;
  }

  /**
   * Get a bond by ID
   */
  async getBond(bondId: string) {
    const bond = await this.prisma.bond.findUnique({
      where: { id: bondId },
      include: {
        escrows: {
          where: { status: { in: ['created', 'locked', 'releasing'] } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!bond) {
      throw new DATError(
        EscrowErrorCodes.BOND_NOT_FOUND,
        `Bond not found: ${bondId}`,
        404
      );
    }

    return bond;
  }

  /**
   * List bonds with filters
   */
  async listBonds(params: {
    organizationDid?: string;
    agentDid?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.BondWhereInput = {};
    if (params.organizationDid) where.organizationDid = params.organizationDid;
    if (params.agentDid) where.agentDid = params.agentDid;
    if (params.status) where.status = params.status;

    const [bonds, total] = await Promise.all([
      this.prisma.bond.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: params.limit || 50,
        skip: params.offset || 0,
      }),
      this.prisma.bond.count({ where }),
    ]);

    return { bonds, total };
  }

  /**
   * Lock funds from a bond for an escrow
   */
  async lockFunds(bondId: string, amount: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const bond = await tx.bond.findUnique({ where: { id: bondId } });

      if (!bond) {
        throw new DATError(EscrowErrorCodes.BOND_NOT_FOUND, `Bond not found: ${bondId}`, 404);
      }

      if (bond.status !== 'active' && bond.status !== 'locked') {
        throw new DATError(EscrowErrorCodes.BOND_DEPLETED, `Bond is ${bond.status}`, 400);
      }

      const available = Number(bond.availableAmount);
      if (available < amount) {
        throw new DATError(
          EscrowErrorCodes.INSUFFICIENT_BOND,
          `Insufficient bond: available ${available}, requested ${amount}`,
          400,
          { available, requested: amount }
        );
      }

      const newLocked = Number(bond.lockedAmount) + amount;
      const newAvailable = available - amount;
      const newStatus = newAvailable <= 0 ? 'locked' : bond.status;

      await tx.bond.update({
        where: { id: bondId },
        data: {
          lockedAmount: new Prisma.Decimal(newLocked),
          availableAmount: new Prisma.Decimal(newAvailable),
          status: newStatus,
        },
      });

      await tx.bondTransaction.create({
        data: {
          bondId,
          type: 'lock',
          amount: new Prisma.Decimal(amount),
          currency: bond.currency,
          balanceAfter: bond.amount,
          lockedAfter: new Prisma.Decimal(newLocked),
          description: `Locked ${amount} ${bond.currency} for escrow`,
        },
      });
    });
  }

  /**
   * Unlock funds (release escrow back to available balance)
   */
  async unlockFunds(bondId: string, amount: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const bond = await tx.bond.findUnique({ where: { id: bondId } });

      if (!bond) {
        throw new DATError(EscrowErrorCodes.BOND_NOT_FOUND, `Bond not found: ${bondId}`, 404);
      }

      const newLocked = Math.max(0, Number(bond.lockedAmount) - amount);
      const newAvailable = Number(bond.availableAmount) + amount;

      await tx.bond.update({
        where: { id: bondId },
        data: {
          lockedAmount: new Prisma.Decimal(newLocked),
          availableAmount: new Prisma.Decimal(newAvailable),
          status: newAvailable > 0 ? 'active' : bond.status,
        },
      });

      await tx.bondTransaction.create({
        data: {
          bondId,
          type: 'unlock',
          amount: new Prisma.Decimal(amount),
          currency: bond.currency,
          balanceAfter: bond.amount,
          lockedAfter: new Prisma.Decimal(newLocked),
          description: `Unlocked ${amount} ${bond.currency} from escrow`,
        },
      });

      // Notify reputation of bond change after unlock
      if (bond.agentDid) {
        this.notifyReputationBondChange(bond.agentDid).catch(() => {});
      }
    });
  }

  /**
   * Slash funds from a bond (permanently remove)
   */
  async slashFunds(
    bondId: string,
    amount: number,
    slashEventId: string
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const bond = await tx.bond.findUnique({ where: { id: bondId } });

      if (!bond) {
        throw new DATError(EscrowErrorCodes.BOND_NOT_FOUND, `Bond not found: ${bondId}`, 404);
      }

      const newTotal = Math.max(0, Number(bond.amount) - amount);
      const newLocked = Math.max(0, Number(bond.lockedAmount) - amount);
      const newAvailable = Math.max(0, newTotal - newLocked);
      const newStatus = newTotal <= 0 ? 'depleted' : bond.status;

      await tx.bond.update({
        where: { id: bondId },
        data: {
          amount: new Prisma.Decimal(newTotal),
          lockedAmount: new Prisma.Decimal(newLocked),
          availableAmount: new Prisma.Decimal(newAvailable),
          status: newStatus,
        },
      });

      await tx.bondTransaction.create({
        data: {
          bondId,
          type: 'slash',
          amount: new Prisma.Decimal(amount),
          currency: bond.currency,
          slashEventId,
          balanceAfter: new Prisma.Decimal(newTotal),
          lockedAfter: new Prisma.Decimal(newLocked),
          description: `Slashed ${amount} ${bond.currency} (event: ${slashEventId})`,
        },
      });
    });

    logger.warn(`Bond slashed: ${bondId}, amount: ${amount}`, { bondId, amount, slashEventId });

    // Notify reputation of bond change after slash
    const slashedBond = await this.prisma.bond.findUnique({ where: { id: bondId } });
    if (slashedBond?.agentDid) {
      this.notifyReputationBondChange(slashedBond.agentDid).catch(() => {});
    }
  }

  /**
   * Release an entire bond back to org
   */
  async releaseBond(bondId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const bond = await tx.bond.findUnique({
        where: { id: bondId },
        include: {
          escrows: { where: { status: { in: ['created', 'locked'] } } },
        },
      });

      if (!bond) {
        throw new DATError(EscrowErrorCodes.BOND_NOT_FOUND, `Bond not found: ${bondId}`, 404);
      }

      if (bond.escrows.length > 0) {
        throw new DATError(
          EscrowErrorCodes.ESCROW_NOT_RELEASABLE,
          `Bond has ${bond.escrows.length} active escrows. Release them first.`,
          400
        );
      }

      await tx.bond.update({
        where: { id: bondId },
        data: {
          status: 'released',
          releasedAt: new Date(),
          lockedAmount: new Prisma.Decimal(0),
          availableAmount: new Prisma.Decimal(0),
        },
      });

      await tx.bondTransaction.create({
        data: {
          bondId,
          type: 'release',
          amount: bond.amount,
          currency: bond.currency,
          balanceAfter: new Prisma.Decimal(0),
          lockedAfter: new Prisma.Decimal(0),
          description: `Bond released: ${Number(bond.amount)} ${bond.currency} returned to org`,
        },
      });
    });

    // Notify reputation of bond change after release
    const releasedBond = await this.prisma.bond.findUnique({ where: { id: bondId } });
    if (releasedBond?.agentDid) {
      this.notifyReputationBondChange(releasedBond.agentDid).catch(() => {});
    }

    logger.info(`Bond released: ${bondId}`);
  }

  /**
   * Get transaction history for a bond
   */
  async getTransactions(bondId: string, limit = 50, offset = 0) {
    return this.prisma.bondTransaction.findMany({
      where: { bondId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
  }

  /**
   * Check if an agent/org has sufficient bond for an action
   */
  async checkSufficiency(params: {
    agentDid: string;
    actionType: string;
    actionAmount?: number;
  }) {
    // Find active bonds for this agent or its org
    const bonds = await this.prisma.bond.findMany({
      where: {
        OR: [
          { agentDid: params.agentDid, status: 'active' },
          { agentDid: null, status: 'active' }, // Org-wide bonds
        ],
      },
      orderBy: { availableAmount: 'desc' },
    });

    const totalAvailable = bonds.reduce(
      (sum, b) => sum + Number(b.availableAmount),
      0
    );

    // Required bond: 10% of action amount, minimum 1.0 DAT_CREDIT
    const requiredBond = Math.max(
      1.0,
      (params.actionAmount || 0) * 0.1
    );

    return {
      sufficient: totalAvailable >= requiredBond,
      availableBond: totalAvailable,
      requiredBond,
      bondId: bonds[0]?.id,
    };
  }
}
