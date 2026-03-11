// ============================================================================
// Sync Worker — Background batch sync (5-min interval)
// Finds stale mappings, fetches scores, syncs to Ethereum
// Pattern from: escrow startBackgroundTasks() + reputation startDecayRefreshWorker()
// ============================================================================

import { redis } from '../lib/redis.js';
import { isEthereumConfigured } from '../lib/ethereum.js';
import {
  findStaleMappings,
  fetchTrustScore,
  isSignificantChange,
  updateScoreOnChain,
  registerOnChain,
  fetchHighTrustAgents,
  autoCreateMappings,
  isAutoMapEnabled,
} from './bridgeService.js';
import { logger } from '../index.js';

// ============================================================================
// Configuration
// ============================================================================

const SYNC_INTERVAL = parseInt(process.env.BRIDGE_SYNC_INTERVAL || '300000', 10); // 5 min
const SYNC_LOCK_KEY = 'dat:bridge:sync:lock';
const SYNC_LOCK_TTL = 300; // 5 min lock expiry
const STARTUP_DELAY = 60000; // 60s delay before first sync

// ============================================================================
// Worker
// ============================================================================

let syncIntervalId: ReturnType<typeof setInterval> | null = null;

/**
 * Start the background sync worker.
 * Runs after a 60-second startup delay, then every SYNC_INTERVAL ms.
 */
export function startSyncWorker(): void {
  logger.info(`[SyncWorker] Starting with ${SYNC_INTERVAL / 1000}s interval (${STARTUP_DELAY / 1000}s delay)`);

  setTimeout(() => {
    // Run immediately on first tick
    runSyncCycle();

    // Then run on interval
    syncIntervalId = setInterval(() => {
      runSyncCycle();
    }, SYNC_INTERVAL);

    logger.info('[SyncWorker] Background sync worker started');
  }, STARTUP_DELAY);
}

/**
 * Stop the background sync worker.
 */
export function stopSyncWorker(): void {
  if (syncIntervalId) {
    clearInterval(syncIntervalId);
    syncIntervalId = null;
    logger.info('[SyncWorker] Background sync worker stopped');
  }
}

/**
 * Run a single sync cycle.
 */
async function runSyncCycle(): Promise<void> {
  // Graceful degradation: skip if Ethereum not configured
  if (!isEthereumConfigured()) {
    logger.debug('[SyncWorker] Ethereum not configured, skipping sync cycle');
    return;
  }

  // Acquire distributed lock (prevents concurrent runs across instances)
  const lockAcquired = await redis.set(SYNC_LOCK_KEY, '1', 'EX', SYNC_LOCK_TTL, 'NX');
  if (!lockAcquired) {
    logger.debug('[SyncWorker] Lock not acquired, another instance is syncing');
    return;
  }

  try {
    logger.info('[SyncWorker] Starting sync cycle...');

    // 0. Auto-create mappings for high-trust agents (if enabled)
    if (isAutoMapEnabled()) {
      try {
        const highTrustAgents = await fetchHighTrustAgents();
        if (highTrustAgents.length > 0) {
          const { created } = await autoCreateMappings(highTrustAgents);
          if (created > 0) {
            logger.info(`[SyncWorker] Auto-mapped ${created} new agent(s) to bridge`);
          }
        }
      } catch (autoMapErr: any) {
        logger.warn('[SyncWorker] Auto-mapping step failed (non-fatal):', autoMapErr.message);
      }
    }

    // 1. Find stale mappings (respects exponential backoff)
    const staleMappings = await findStaleMappings();
    if (staleMappings.length === 0) {
      logger.debug('[SyncWorker] No stale mappings found');
      return;
    }

    logger.info(`[SyncWorker] Found ${staleMappings.length} stale mappings`);

    let synced = 0;
    let skipped = 0;
    let failed = 0;

    // 2. For each stale mapping, check if score changed significantly
    for (const mapping of staleMappings) {
      try {
        const score = await fetchTrustScore(mapping.agentDid);
        if (!score) {
          skipped++;
          continue;
        }

        // Only sync if score changed significantly (>= BRIDGE_SCORE_THRESHOLD)
        if (!isSignificantChange(mapping.lastSyncedScore, score.trustScore)) {
          skipped++;
          continue;
        }

        // 3. Sync to Ethereum
        let result;
        if (mapping.lastSyncedScore === null) {
          // First sync — register on-chain
          result = await registerOnChain(mapping.id, mapping.agentDid, score.trustScore);
        } else {
          // Update existing score
          result = await updateScoreOnChain(mapping.id, mapping.agentDid, score);
        }

        if (result.success) {
          synced++;
        } else {
          failed++;
          logger.warn(`[SyncWorker] Failed to sync ${mapping.agentDid}: ${result.error}`);
        }
      } catch (err: any) {
        failed++;
        logger.error(`[SyncWorker] Error syncing ${mapping.agentDid}:`, err.message);
      }
    }

    logger.info(`[SyncWorker] Cycle complete: synced=${synced}, skipped=${skipped}, failed=${failed}`);
  } catch (err: any) {
    logger.error('[SyncWorker] Sync cycle error:', err.message);
  } finally {
    // Release lock
    await redis.del(SYNC_LOCK_KEY);
  }
}

/**
 * Manually trigger a sync cycle (for admin endpoint).
 */
export async function triggerManualSync(): Promise<void> {
  logger.info('[SyncWorker] Manual sync triggered');
  await runSyncCycle();
}
