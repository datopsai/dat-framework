// ============================================================================
// DAT Reputation Service - Data Retention Background Worker
// Runs every 24 hours to archive + purge old TrustSignal and
// ReputationHistory records. Uses distributed lock for multi-instance safety.
// ============================================================================

import { prisma, redis, logger } from '../index.js';
import { RetentionService } from './retentionService.js';
import { createArchiveStorage } from './archiveStorage.js';

// ============================================================================
// Constants
// ============================================================================

const RETENTION_INTERVAL = 24 * 60 * 60 * 1000; // 24 hours
const RETENTION_STARTUP_DELAY = 90_000; // 90 seconds (staggered after watchdog's 60s)
const RETENTION_LOCK_KEY = 'dat:retention:lock';
const RETENTION_LOCK_TTL = 1800; // 30 minutes

// ============================================================================
// Worker State
// ============================================================================

let retentionTimer: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Worker Functions
// ============================================================================

export function startRetentionWorker(): void {
  setTimeout(() => {
    const archiveStorage = createArchiveStorage();
    const service = new RetentionService(prisma as any, redis, archiveStorage);

    const runRetention = async () => {
      // Distributed lock: only one instance runs retention at a time
      const acquired = await redis.set(RETENTION_LOCK_KEY, '1', 'EX', RETENTION_LOCK_TTL, 'NX');
      if (!acquired) {
        logger.debug('Retention lock held by another instance, skipping');
        return;
      }

      try {
        const result = await service.runRetentionCycle();
        logger.info('Retention cycle completed', {
          archivedSignals: result.archivedSignals,
          archivedHistory: result.archivedHistory,
          purgedSignals: result.purgedSignals,
          purgedHistory: result.purgedHistory,
          errors: result.errors.length,
          durationMs: result.durationMs,
        });
      } catch (error) {
        logger.error('Retention cycle failed', { error });
      } finally {
        // Release lock early if we finish before TTL expiry
        try { await redis.del(RETENTION_LOCK_KEY); } catch { /* non-fatal */ }
      }
    };

    runRetention(); // Initial run
    retentionTimer = setInterval(runRetention, RETENTION_INTERVAL);
    logger.info('Data retention background worker started', {
      intervalMs: RETENTION_INTERVAL,
      intervalHours: RETENTION_INTERVAL / (60 * 60 * 1000),
    });
  }, RETENTION_STARTUP_DELAY);
}

export function stopRetentionWorker(): void {
  if (retentionTimer) {
    clearInterval(retentionTimer);
    retentionTimer = null;
    logger.info('Data retention background worker stopped');
  }
}
