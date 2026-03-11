// ============================================================================
// Abstract Escrow Provider Interface
// Allows swapping between internal (DB-backed) and on-chain (EVM) providers
// ============================================================================

export interface DepositResult {
  ref: string;       // Internal: bondId, EVM: transaction hash
  confirmed: boolean;
}

export interface BalanceResult {
  total: number;
  locked: number;
  available: number;
}

export interface SlashResult {
  ref: string;
  slashedAmount: number;
}

export interface EscrowProvider {
  readonly providerType: string;

  /**
   * Deposit funds into a bond
   */
  deposit(
    orgDid: string,
    amount: number,
    currency: string
  ): Promise<DepositResult>;

  /**
   * Lock a portion of a bond for an escrow
   */
  lock(
    bondRef: string,
    amount: number
  ): Promise<boolean>;

  /**
   * Unlock funds (release escrow back to available balance)
   */
  unlock(
    bondRef: string,
    amount: number
  ): Promise<boolean>;

  /**
   * Slash a bond (permanently remove funds)
   */
  slash(
    bondRef: string,
    amount: number,
    evidenceHash: string
  ): Promise<SlashResult>;

  /**
   * Release entire bond back to org
   */
  release(
    bondRef: string
  ): Promise<boolean>;

  /**
   * Get current balance of a bond
   */
  getBalance(
    bondRef: string
  ): Promise<BalanceResult>;
}
