/**
 * ERC-8004 Bridge API Resource
 *
 * Interact with the ERC-8004 bridge service for on-chain reputation.
 */

import type { DATClient } from '../client';

/**
 * Bridge mapping between a DAT agent DID and an ERC-8004 on-chain identity.
 */
export interface BridgeMapping {
  id: string;
  agentDid: string;
  nftTokenId?: string;
  ethAddress?: string;
  registryAddress: string;
  chainId: number;
  syncStatus: string;
  lastSyncedScore?: number;
  lastSyncedAt?: string;
  syncErrorCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Bridge transaction record for an on-chain operation.
 */
export interface BridgeTransaction {
  txHash?: string;
  txType: string;
  status: string;
  trustScore?: number;
  gasUsed?: string;
  gasPrice?: string;
  createdAt: string;
}

/**
 * Bridge status information.
 */
export interface BridgeStatus {
  ethereumConfigured: boolean;
  chainId?: number;
  registryAddress?: string;
  walletBalance?: string;
  totalMappings: number;
  pendingMappings: number;
  syncedMappings: number;
  failedMappings: number;
  recentTransactions: BridgeTransaction[];
}

/**
 * Gas estimation information.
 */
export interface GasEstimate {
  configured: boolean;
  currentGas?: {
    gasPrice: string;
    maxFeePerGas?: string;
    maxPriorityFeePerGas?: string;
  };
  estimatedCosts?: {
    registerAgent: string;
    updateScore: string;
    batchUpdate10: string;
    batchUpdate50: string;
  };
  message?: string;
}

/**
 * ERC-8004 Bridge API resource.
 *
 * Provides methods for managing DID-to-NFT bridge mappings
 * and monitoring on-chain synchronization.
 *
 * @example
 * ```typescript
 * // Get bridge status
 * const status = await client.bridge.getStatus();
 * console.log(`Bridge configured: ${status.ethereumConfigured}`);
 * console.log(`Synced mappings: ${status.syncedMappings}`);
 *
 * // Get mapping for an agent
 * const mapping = await client.bridge.getMapping('did:dat:testnet:agent_abc');
 * console.log(`On-chain token: ${mapping.nftTokenId}`);
 * ```
 */
export class BridgeResource {
  constructor(private readonly client: DATClient) {}

  /**
   * Get bridge service status and sync stats.
   *
   * @returns Bridge status including Ethereum config, mapping counts, and recent transactions
   */
  async getStatus(): Promise<BridgeStatus> {
    const response = await this.client.request<{ success: boolean; data: BridgeStatus }>({
      method: 'GET',
      endpoint: '/api/v1/bridge/status',
    });
    return (response as any).data || response;
  }

  /**
   * Get current gas estimates for bridge operations.
   *
   * @returns Gas price and estimated costs for various operations
   */
  async getGasEstimate(): Promise<GasEstimate> {
    const response = await this.client.request<{ success: boolean; data: GasEstimate }>({
      method: 'GET',
      endpoint: '/api/v1/bridge/gas',
    });
    return (response as any).data || response;
  }

  /**
   * Get bridge mapping for a specific agent.
   *
   * @param agentDid - Agent DID
   * @returns Bridge mapping with recent transactions
   */
  async getMapping(agentDid: string): Promise<BridgeMapping & { transactions: BridgeTransaction[] }> {
    const response = await this.client.request<{
      success: boolean;
      data: BridgeMapping & { transactions: BridgeTransaction[] };
    }>({
      method: 'GET',
      endpoint: `/api/v1/bridge/mappings/${encodeURIComponent(agentDid)}`,
    });
    return (response as any).data || response;
  }

  /**
   * List all bridge mappings (admin only).
   *
   * @param params - Pagination and filter options
   * @returns Paginated list of mappings
   */
  async listMappings(params: {
    page?: number;
    limit?: number;
    status?: 'pending' | 'synced' | 'failed' | 'paused';
  } = {}): Promise<{
    data: BridgeMapping[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const response = await this.client.request<{
      success: boolean;
      data: BridgeMapping[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>({
      method: 'GET',
      endpoint: '/api/v1/bridge/mappings',
      params: {
        page: params.page || 1,
        limit: params.limit || 20,
        status: params.status,
      },
    });
    return {
      data: (response as any).data || [],
      pagination: (response as any).pagination || { page: 1, limit: 20, total: 0, totalPages: 0 },
    };
  }

  /**
   * List bridge transactions (admin only).
   *
   * @param params - Pagination and filter options
   * @returns Paginated list of transactions
   */
  async listTransactions(params: {
    page?: number;
    limit?: number;
    status?: string;
    txType?: string;
  } = {}): Promise<{
    data: BridgeTransaction[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const response = await this.client.request<{
      success: boolean;
      data: BridgeTransaction[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>({
      method: 'GET',
      endpoint: '/api/v1/bridge/transactions',
      params: {
        page: params.page || 1,
        limit: params.limit || 20,
        status: params.status,
        txType: params.txType,
      },
    });
    return {
      data: (response as any).data || [],
      pagination: (response as any).pagination || { page: 1, limit: 20, total: 0, totalPages: 0 },
    };
  }

  /**
   * Get a transaction by hash (admin only).
   *
   * @param txHash - Ethereum transaction hash
   * @returns Transaction details
   */
  async getTransaction(txHash: string): Promise<BridgeTransaction> {
    const response = await this.client.request<{ success: boolean; data: BridgeTransaction }>({
      method: 'GET',
      endpoint: `/api/v1/bridge/transactions/${encodeURIComponent(txHash)}`,
    });
    return (response as any).data || response;
  }
}
