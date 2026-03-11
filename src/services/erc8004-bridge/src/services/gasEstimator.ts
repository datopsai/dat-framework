// ============================================================================
// Gas Estimator — Gas price oracle and cost estimation
// Redis-cached gas prices (30s TTL) to reduce RPC calls
// ============================================================================

import { isEthereumConfigured, getCurrentGasPrice, getWalletBalance } from '../lib/ethereum.js';
import { redis } from '../lib/redis.js';

// ============================================================================
// Constants
// ============================================================================

const GAS_CACHE_KEY = 'dat:bridge:gas';
const GAS_CACHE_TTL = 30; // seconds

// Estimated gas per operation (conservative estimates)
const GAS_ESTIMATES = {
  register: 150000n,
  updateScore: 80000n,
  batchUpdatePer: 50000n, // per agent in batch
  batchOverhead: 30000n,  // fixed overhead for batch tx
};

// ============================================================================
// Gas Price
// ============================================================================

export interface GasEstimate {
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  gasPrice: string;
  walletBalance: string;
  cached: boolean;
}

/**
 * Get current gas price (cached in Redis for 30s).
 */
export async function getGasEstimate(): Promise<GasEstimate | null> {
  if (!isEthereumConfigured()) {
    return null;
  }

  // Check Redis cache
  const cached = await redis.get(GAS_CACHE_KEY);
  if (cached) {
    return { ...JSON.parse(cached), cached: true };
  }

  // Fetch fresh gas data
  const gasData = await getCurrentGasPrice();
  if (!gasData) return null;

  const balance = await getWalletBalance();

  const estimate: GasEstimate = {
    ...gasData,
    walletBalance: balance,
    cached: false,
  };

  // Cache for 30 seconds
  await redis.setex(GAS_CACHE_KEY, GAS_CACHE_TTL, JSON.stringify(estimate));

  return estimate;
}

// ============================================================================
// Cost Estimation
// ============================================================================

/**
 * Estimate gas cost for syncing N agents.
 */
export function estimateSyncCost(
  agentCount: number,
  gasPrice: bigint
): { totalGas: bigint; costWei: bigint; costEth: string } {
  let totalGas: bigint;

  if (agentCount === 1) {
    totalGas = GAS_ESTIMATES.updateScore;
  } else {
    // Batch: overhead + per-agent cost
    totalGas = GAS_ESTIMATES.batchOverhead + (GAS_ESTIMATES.batchUpdatePer * BigInt(agentCount));
  }

  const costWei = totalGas * gasPrice;
  const costEth = (Number(costWei) / 1e18).toFixed(6);

  return { totalGas, costWei, costEth };
}

/**
 * Get gas estimates for various operations.
 */
export async function getOperationCosts(): Promise<Record<string, string> | null> {
  const gasEstimate = await getGasEstimate();
  if (!gasEstimate) return null;

  const gasPrice = BigInt(gasEstimate.gasPrice || '0');
  if (gasPrice === 0n) return null;

  return {
    register: estimateSyncCost(0, gasPrice).costEth + ' ETH (register)',
    singleUpdate: estimateSyncCost(1, gasPrice).costEth + ' ETH',
    batch10: estimateSyncCost(10, gasPrice).costEth + ' ETH',
    batch50: estimateSyncCost(50, gasPrice).costEth + ' ETH',
    walletBalance: gasEstimate.walletBalance + ' ETH',
  };
}
