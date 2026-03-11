// ============================================================================
// EVM Escrow Provider (Stub for future blockchain integration)
// Will connect to Solidity escrow contracts on Ethereum/Polygon/Base
// ============================================================================

import {
  EscrowProvider,
  DepositResult,
  BalanceResult,
  SlashResult,
} from './escrowProvider.js';

/**
 * Stub implementation for future EVM smart contract integration.
 * All methods throw NotImplemented errors.
 *
 * When implemented, this will use ethers.js v6 to interact with:
 * - DATEscrow.sol: Main escrow contract
 * - DATBond.sol: Bond staking contract
 * - DATSlashing.sol: Slashing mechanics contract
 */
export class EVMEscrowProvider implements EscrowProvider {
  readonly providerType = 'evm';

  constructor(
    private config: {
      rpcUrl?: string;
      contractAddress?: string;
      chainId?: number;
    } = {}
  ) {}

  async deposit(
    orgDid: string,
    amount: number,
    currency: string
  ): Promise<DepositResult> {
    throw new Error(
      'EVM Escrow Provider is not yet implemented. Configure internal provider instead.'
    );
  }

  async lock(bondRef: string, amount: number): Promise<boolean> {
    throw new Error('EVM Escrow Provider is not yet implemented.');
  }

  async unlock(bondRef: string, amount: number): Promise<boolean> {
    throw new Error('EVM Escrow Provider is not yet implemented.');
  }

  async slash(
    bondRef: string,
    amount: number,
    evidenceHash: string
  ): Promise<SlashResult> {
    throw new Error('EVM Escrow Provider is not yet implemented.');
  }

  async release(bondRef: string): Promise<boolean> {
    throw new Error('EVM Escrow Provider is not yet implemented.');
  }

  async getBalance(bondRef: string): Promise<BalanceResult> {
    throw new Error('EVM Escrow Provider is not yet implemented.');
  }
}
