// ============================================================================
// Bridge Service — Core business logic for DAT-to-ERC-8004 bridge
// Fetches trust scores, publishes to Ethereum, tracks transactions
// ============================================================================

import axios from 'axios';
import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import {
  isEthereumConfigured,
  getRegistryContract,
  getWalletBalance,
  getWalletAddress,
  didToBytes32,
  scoreToUint256,
  getEthereumConfig,
} from '../lib/ethereum.js';
import { redis } from '../lib/redis.js';
import { logger } from '../index.js';

// ============================================================================
// Types
// ============================================================================

interface TrustScoreData {
  agentDid: string;
  trustScore: number;
  reliability: number;
  performance: number;
  compliance: number;
  security: number;
}

interface SyncResult {
  agentDid: string;
  success: boolean;
  txHash?: string;
  error?: string;
}

// ============================================================================
// Configuration
// ============================================================================

const REPUTATION_SERVICE_URL = process.env.REPUTATION_SERVICE_URL || 'http://reputation-service:3006';
const REPUTATION_ADMIN_SECRET = process.env.REPUTATION_ADMIN_SECRET || '';
const BRIDGE_BATCH_SIZE = parseInt(process.env.BRIDGE_BATCH_SIZE || '50', 10);
const BRIDGE_SCORE_THRESHOLD = parseInt(process.env.BRIDGE_SCORE_THRESHOLD || '5', 10);
const BRIDGE_AUTO_MAP_ENABLED = (process.env.BRIDGE_AUTO_MAP_ENABLED || 'true') === 'true';
const BRIDGE_AUTO_MAP_THRESHOLD = parseInt(process.env.BRIDGE_AUTO_MAP_THRESHOLD || '70', 10);

// ============================================================================
// Trust Score Fetching
// ============================================================================

/**
 * Fetch current trust score from reputation service.
 */
export async function fetchTrustScore(agentDid: string): Promise<TrustScoreData | null> {
  try {
    const response = await axios.get(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}`,
      {
        headers: { 'X-Admin-Secret': REPUTATION_ADMIN_SECRET },
        timeout: 5000,
      }
    );

    const data = response.data?.data || response.data;
    if (!data || typeof data.trustScore !== 'number') {
      return null;
    }

    return {
      agentDid,
      trustScore: data.trustScore,
      reliability: data.reliability || 0,
      performance: data.performance || 0,
      compliance: data.compliance || 0,
      security: data.security || 0,
    };
  } catch (err: any) {
    logger.error(`[Bridge] Failed to fetch trust score for ${agentDid}:`, err.message);
    return null;
  }
}

// ============================================================================
// On-Chain Operations
// ============================================================================

/**
 * Register a new agent on the ERC-8004 registry.
 */
export async function registerOnChain(
  mappingId: string,
  agentDid: string,
  trustScore: number
): Promise<SyncResult> {
  if (!isEthereumConfigured()) {
    return { agentDid, success: false, error: 'Ethereum not configured' };
  }

  const tx = await prisma.bridgeTransaction.create({
    data: {
      mappingId,
      txType: 'register',
      status: 'pending',
      trustScore,
    },
  });

  try {
    const contract = getRegistryContract();
    const agentIdBytes = didToBytes32(agentDid);
    const scoreUint = scoreToUint256(trustScore);

    const ethTx = await contract.registerAgent(agentIdBytes, scoreUint);

    await prisma.bridgeTransaction.update({
      where: { id: tx.id },
      data: { txHash: ethTx.hash, status: 'submitted' },
    });

    // Wait for confirmation
    const receipt = await ethTx.wait();

    await prisma.bridgeTransaction.update({
      where: { id: tx.id },
      data: {
        status: 'confirmed',
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed.toString(),
        gasCostWei: (receipt.gasUsed * receipt.gasPrice).toString(),
        confirmedAt: new Date(),
      },
    });

    // Update mapping with NFT token ID (from event logs)
    const tokenId = parseTokenIdFromReceipt(receipt);
    await prisma.bridgeMapping.update({
      where: { id: mappingId },
      data: {
        nftTokenId: tokenId,
        lastSyncedScore: trustScore,
        lastSyncedAt: new Date(),
        syncStatus: 'synced',
        syncErrorCount: 0,
        lastError: null,
      },
    });

    return { agentDid, success: true, txHash: ethTx.hash };
  } catch (err: any) {
    await prisma.bridgeTransaction.update({
      where: { id: tx.id },
      data: { status: 'failed', errorMessage: err.message },
    });

    await incrementSyncError(mappingId, err.message);
    return { agentDid, success: false, error: err.message };
  }
}

/**
 * Update an agent's score on the ERC-8004 registry.
 */
export async function updateScoreOnChain(
  mappingId: string,
  agentDid: string,
  score: TrustScoreData
): Promise<SyncResult> {
  if (!isEthereumConfigured()) {
    return { agentDid, success: false, error: 'Ethereum not configured' };
  }

  const pillarScores = {
    reliability: score.reliability,
    performance: score.performance,
    compliance: score.compliance,
    security: score.security,
  };

  const tx = await prisma.bridgeTransaction.create({
    data: {
      mappingId,
      txType: 'update_score',
      status: 'pending',
      trustScore: score.trustScore,
      pillarScores,
    },
  });

  try {
    const contract = getRegistryContract();
    const agentIdBytes = didToBytes32(agentDid);
    const scoreUint = scoreToUint256(score.trustScore);
    const pillarsUint = [
      scoreToUint256(score.reliability),
      scoreToUint256(score.performance),
      scoreToUint256(score.compliance),
      scoreToUint256(score.security),
    ];

    const ethTx = await contract.updateScore(agentIdBytes, scoreUint, pillarsUint);

    await prisma.bridgeTransaction.update({
      where: { id: tx.id },
      data: { txHash: ethTx.hash, status: 'submitted' },
    });

    const receipt = await ethTx.wait();

    await prisma.bridgeTransaction.update({
      where: { id: tx.id },
      data: {
        status: 'confirmed',
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed.toString(),
        gasCostWei: (receipt.gasUsed * receipt.gasPrice).toString(),
        confirmedAt: new Date(),
      },
    });

    await prisma.bridgeMapping.update({
      where: { id: mappingId },
      data: {
        lastSyncedScore: score.trustScore,
        lastSyncedAt: new Date(),
        syncStatus: 'synced',
        syncErrorCount: 0,
        lastError: null,
      },
    });

    return { agentDid, success: true, txHash: ethTx.hash };
  } catch (err: any) {
    await prisma.bridgeTransaction.update({
      where: { id: tx.id },
      data: { status: 'failed', errorMessage: err.message },
    });

    await incrementSyncError(mappingId, err.message);
    return { agentDid, success: false, error: err.message };
  }
}

/**
 * Batch sync scores for multiple agents.
 */
export async function batchSyncScores(
  mappings: Array<{ id: string; agentDid: string }>
): Promise<SyncResult[]> {
  const results: SyncResult[] = [];

  // Process in chunks of BRIDGE_BATCH_SIZE
  for (let i = 0; i < mappings.length; i += BRIDGE_BATCH_SIZE) {
    const batch = mappings.slice(i, i + BRIDGE_BATCH_SIZE);
    const batchId = `batch_${Date.now()}_${i}`;

    // Fetch all scores
    const scores: Array<{ mapping: typeof batch[0]; score: TrustScoreData }> = [];
    for (const mapping of batch) {
      const score = await fetchTrustScore(mapping.agentDid);
      if (score) {
        scores.push({ mapping, score });
      } else {
        results.push({ agentDid: mapping.agentDid, success: false, error: 'Failed to fetch score' });
      }
    }

    if (scores.length === 0) continue;

    // For each agent, do individual update (batch contract call would need all to succeed)
    for (const { mapping, score } of scores) {
      const result = await updateScoreOnChain(mapping.id, mapping.agentDid, score);
      results.push(result);

      // Update CrossPlatformScore on success
      if (result.success) {
        await updateCrossPlatformScore(mapping.agentDid);
      }
    }
  }

  return results;
}

// ============================================================================
// Status & Stats
// ============================================================================

/**
 * Get bridge status overview.
 */
export async function getStatus() {
  const [totalMappings, syncedCount, failedCount, pendingCount, recentTxs] = await Promise.all([
    prisma.bridgeMapping.count(),
    prisma.bridgeMapping.count({ where: { syncStatus: 'synced' } }),
    prisma.bridgeMapping.count({ where: { syncStatus: 'failed' } }),
    prisma.bridgeMapping.count({ where: { syncStatus: 'pending' } }),
    prisma.bridgeTransaction.findMany({
      take: 5,
      orderBy: { createdAt: 'desc' },
      select: { txHash: true, txType: true, status: true, createdAt: true },
    }),
  ]);

  const lastSync = await prisma.bridgeMapping.findFirst({
    where: { lastSyncedAt: { not: null } },
    orderBy: { lastSyncedAt: 'desc' },
    select: { lastSyncedAt: true },
  });

  const ethConfig = getEthereumConfig();
  let walletBalance = '0';
  let walletAddress = '';
  if (ethConfig.configured) {
    walletBalance = await getWalletBalance();
    walletAddress = await getWalletAddress();
  }

  return {
    ethereum: {
      configured: ethConfig.configured,
      network: ethConfig.chainId,
      registryAddress: ethConfig.registryAddress,
      walletAddress,
      walletBalance: `${walletBalance} ETH`,
    },
    mappings: {
      total: totalMappings,
      synced: syncedCount,
      failed: failedCount,
      pending: pendingCount,
    },
    lastSyncedAt: lastSync?.lastSyncedAt || null,
    recentTransactions: recentTxs,
  };
}

// ============================================================================
// Stale Mapping Detection
// ============================================================================

/**
 * Find mappings that need syncing (stale or score changed significantly).
 */
export async function findStaleMappings(): Promise<Array<{ id: string; agentDid: string; lastSyncedScore: number | null }>> {
  const threshold = new Date(Date.now() - 5 * 60 * 1000); // 5 minutes ago

  // Find mappings that:
  // 1. Have never been synced
  // 2. Were synced more than 5 minutes ago
  // 3. Are not paused
  // 4. Respect exponential backoff for failed ones
  const mappings = await prisma.bridgeMapping.findMany({
    where: {
      syncStatus: { not: 'paused' },
      OR: [
        { lastSyncedAt: null },
        { lastSyncedAt: { lt: threshold } },
      ],
    },
    select: {
      id: true,
      agentDid: true,
      lastSyncedScore: true,
      syncErrorCount: true,
      updatedAt: true,
    },
    orderBy: { lastSyncedAt: 'asc' },
    take: 100, // Process at most 100 per cycle
  });

  // Filter out failed mappings still in backoff period
  return mappings.filter((m) => {
    if (m.syncErrorCount === 0) return true;
    const backoffSeconds = Math.min(Math.pow(2, m.syncErrorCount) * 60, 3600);
    const backoffUntil = new Date(m.updatedAt.getTime() + backoffSeconds * 1000);
    return new Date() > backoffUntil;
  });
}

/**
 * Check if a score change exceeds the threshold.
 */
export function isSignificantChange(oldScore: number | null, newScore: number): boolean {
  if (oldScore === null) return true;
  return Math.abs(newScore - oldScore) >= BRIDGE_SCORE_THRESHOLD;
}

// ============================================================================
// Helpers
// ============================================================================

async function incrementSyncError(mappingId: string, error: string): Promise<void> {
  await prisma.bridgeMapping.update({
    where: { id: mappingId },
    data: {
      syncStatus: 'failed',
      syncErrorCount: { increment: 1 },
      lastError: error.substring(0, 500),
    },
  });
}

function parseTokenIdFromReceipt(receipt: any): string | null {
  try {
    // Look for AgentRegistered event in logs
    for (const log of receipt.logs || []) {
      if (log.topics?.[0] && log.args) {
        return log.args.tokenId?.toString() || null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

// ============================================================================
// Auto-Mapping — Automatically create bridge mappings for high-trust agents
// ============================================================================

interface LeaderboardAgent {
  agentDid: string;
  trustScore: number;
}

/**
 * Fetch agents above the auto-mapping trust threshold from the reputation leaderboard.
 */
export async function fetchHighTrustAgents(): Promise<LeaderboardAgent[]> {
  try {
    const response = await axios.get(
      `${REPUTATION_SERVICE_URL}/api/v1/leaderboard`,
      {
        params: { limit: 500, minInteractions: 0 },
        headers: { 'X-Admin-Secret': REPUTATION_ADMIN_SECRET },
        timeout: 10000,
      }
    );

    const data = response.data;
    const leaderboard: Array<{ agentDid: string; trustScore: number }> = data?.leaderboard || [];

    // Filter by threshold
    return leaderboard.filter(
      (agent) => agent.trustScore >= BRIDGE_AUTO_MAP_THRESHOLD
    );
  } catch (err: any) {
    logger.error('[Bridge] Failed to fetch high-trust agents:', err.message);
    return [];
  }
}

/**
 * Auto-create bridge mappings for agents that don't have one yet.
 * Returns count of newly created mappings.
 */
export async function autoCreateMappings(
  agents: LeaderboardAgent[]
): Promise<{ created: number; skipped: number }> {
  if (agents.length === 0) return { created: 0, skipped: 0 };

  const ethConfig = getEthereumConfig();
  if (!ethConfig.configured) {
    return { created: 0, skipped: agents.length };
  }

  // Get the actual registry address and chain ID from env (not the masked config)
  const registryAddress = process.env.ERC8004_REGISTRY_ADDRESS || '';
  const rpcUrl = process.env.ETHEREUM_RPC_URL || '';
  const chainId = rpcUrl.includes('sepolia') ? 11155111 : rpcUrl.includes('mainnet') ? 1 : 0;

  if (!registryAddress || chainId === 0) {
    logger.warn('[Bridge] Cannot auto-map: missing registry address or unknown chain');
    return { created: 0, skipped: agents.length };
  }

  let created = 0;
  let skipped = 0;

  for (const agent of agents) {
    try {
      // Check if mapping already exists
      const existing = await prisma.bridgeMapping.findUnique({
        where: { agentDid: agent.agentDid },
      });

      if (existing) {
        skipped++;
        continue;
      }

      // Create new mapping
      await prisma.bridgeMapping.create({
        data: {
          agentDid: agent.agentDid,
          registryAddress,
          chainId,
          syncStatus: 'pending',
        },
      });

      logger.info(`[Bridge] Auto-mapped agent ${agent.agentDid} (trust: ${agent.trustScore})`);
      created++;
    } catch (err: any) {
      // Unique constraint violation is fine (race condition)
      if (err.code === 'P2002') {
        skipped++;
      } else {
        logger.warn(`[Bridge] Auto-map failed for ${agent.agentDid}:`, err.message);
      }
    }
  }

  return { created, skipped };
}

/**
 * Check if auto-mapping is enabled.
 */
export function isAutoMapEnabled(): boolean {
  return BRIDGE_AUTO_MAP_ENABLED;
}

// ============================================================================
// Cross-Platform Score Notification
// ============================================================================

/**
 * Notify reputation service to update CrossPlatformScore.
 */
async function updateCrossPlatformScore(agentDid: string): Promise<void> {
  try {
    const mapping = await prisma.bridgeMapping.findUnique({
      where: { agentDid },
    });
    if (!mapping) return;

    await axios.post(
      `${REPUTATION_SERVICE_URL}/api/v1/reputation/${encodeURIComponent(agentDid)}/cross-platform`,
      {
        platform: 'erc8004_ethereum',
        platformDid: mapping.nftTokenId,
        platformScore: mapping.lastSyncedScore,
        verified: true,
        metadata: {
          chainId: mapping.chainId,
          registryAddress: mapping.registryAddress,
          lastSyncedAt: mapping.lastSyncedAt?.toISOString(),
        },
      },
      {
        headers: { 'X-Admin-Secret': REPUTATION_ADMIN_SECRET },
        timeout: 5000,
      }
    );
  } catch (err: any) {
    // Non-critical: log and continue
    logger.warn(`[Bridge] Failed to update CrossPlatformScore for ${agentDid}:`, err.message);
  }
}
