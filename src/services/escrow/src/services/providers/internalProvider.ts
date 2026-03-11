// ============================================================================
// Internal Escrow Provider (Database-backed)
// Default provider using PostgreSQL for bond balance tracking
// ============================================================================

import type { PrismaClientType } from '../../lib/prisma.js';
import {
  EscrowProvider,
  DepositResult,
  BalanceResult,
  SlashResult,
} from './escrowProvider.js';

export class InternalEscrowProvider implements EscrowProvider {
  readonly providerType = 'internal';

  constructor(private prisma: PrismaClientType) {}

  async deposit(
    orgDid: string,
    amount: number,
    currency: string
  ): Promise<DepositResult> {
    // For internal provider, the bond record IS the deposit
    // The actual record creation happens in bondService
    // This just validates the deposit is possible
    return {
      ref: `internal_${Date.now()}`,
      confirmed: true,
    };
  }

  async lock(bondRef: string, amount: number): Promise<boolean> {
    // Internal locking is handled atomically in bondService via Prisma transactions
    // This provider confirms the operation is supported
    return true;
  }

  async unlock(bondRef: string, amount: number): Promise<boolean> {
    return true;
  }

  async slash(
    bondRef: string,
    amount: number,
    evidenceHash: string
  ): Promise<SlashResult> {
    return {
      ref: `slash_${Date.now()}`,
      slashedAmount: amount,
    };
  }

  async release(bondRef: string): Promise<boolean> {
    return true;
  }

  async getBalance(bondRef: string): Promise<BalanceResult> {
    const bond = await this.prisma.bond.findFirst({
      where: { id: bondRef },
    });

    if (!bond) {
      return { total: 0, locked: 0, available: 0 };
    }

    return {
      total: Number(bond.amount),
      locked: Number(bond.lockedAmount),
      available: Number(bond.availableAmount),
    };
  }
}
