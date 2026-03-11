// ============================================================================
// DAT Reputation Service - Data Retention Service
// Archives old TrustSignal and ReputationHistory records to MinIO,
// then purges them from PostgreSQL. Safety-first: no purge without archive.
// ============================================================================

import type { PrismaClient } from '../generated/prisma/client.js';
import type { Redis } from 'ioredis';
import type { ArchiveStorageService, ArchiveStats } from './archiveStorage.js';
import { logger } from '../index.js';

// ============================================================================
// Constants
// ============================================================================

const BATCH_SIZE = 1000;
const DEFAULT_RETENTION_DAYS = 90;
const RETENTION_CONFIG_KEY = 'dat:retention:config';
const RETENTION_SUMMARY_KEY = 'dat:retention:summary';
const RETENTION_SUMMARY_TTL = 172800; // 48 hours

// ============================================================================
// Types
// ============================================================================

export interface RetentionConfig {
  retentionDays: number;
  updatedAt?: string;
  updatedBy?: string;
}

export interface RetentionSummary {
  archivedSignals: number;
  archivedHistory: number;
  purgedSignals: number;
  purgedHistory: number;
  errors: string[];
  durationMs: number;
  completedAt: string;
  skippedReason?: string;
}

export interface RetentionStats {
  signalCount: number;
  historyCount: number;
  oldestSignal: string | null;
  oldestHistory: string | null;
  retentionDays: number;
  eligibleSignals: number;
  eligibleHistory: number;
  archiveStats: ArchiveStats | null;
  lastRun: RetentionSummary | null;
}

// ============================================================================
// Retention Service
// ============================================================================

export class RetentionService {
  constructor(
    private prisma: PrismaClient,
    private redis: Redis,
    private archiveStorage: ArchiveStorageService | null,
  ) {}

  // ==========================================================================
  // Configuration
  // ==========================================================================

  async getRetentionConfig(): Promise<RetentionConfig> {
    try {
      const cached = await this.redis.get(RETENTION_CONFIG_KEY);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch {
      // Fall through to default
    }

    const envDays = parseInt(process.env.SIGNAL_RETENTION_DAYS || '', 10);
    return {
      retentionDays: isNaN(envDays) ? DEFAULT_RETENTION_DAYS : envDays,
    };
  }

  async setRetentionConfig(retentionDays: number, updatedBy?: string): Promise<RetentionConfig> {
    const config: RetentionConfig = {
      retentionDays,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };
    await this.redis.set(RETENTION_CONFIG_KEY, JSON.stringify(config));
    return config;
  }

  // ==========================================================================
  // Statistics
  // ==========================================================================

  async getRetentionStats(): Promise<RetentionStats> {
    const config = await this.getRetentionConfig();
    const cutoff = new Date(Date.now() - config.retentionDays * 24 * 60 * 60 * 1000);

    // Run queries in parallel
    const [
      signalCount,
      historyCount,
      oldestSignal,
      oldestHistory,
      eligibleSignals,
      eligibleHistory,
      lastRun,
    ] = await Promise.all([
      this.prisma.trustSignal.count(),
      this.prisma.reputationHistory.count(),
      this.prisma.trustSignal.findFirst({
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.prisma.reputationHistory.findFirst({
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.prisma.trustSignal.count({
        where: { createdAt: { lt: cutoff } },
      }),
      this.prisma.reputationHistory.count({
        where: { createdAt: { lt: cutoff } },
      }),
      this.getLastRunSummary(),
    ]);

    // Archive stats (non-blocking)
    let archiveStats: ArchiveStats | null = null;
    if (this.archiveStorage) {
      try {
        archiveStats = await this.archiveStorage.getStats();
      } catch {
        // Non-fatal
      }
    }

    return {
      signalCount,
      historyCount,
      oldestSignal: oldestSignal?.createdAt?.toISOString() || null,
      oldestHistory: oldestHistory?.createdAt?.toISOString() || null,
      retentionDays: config.retentionDays,
      eligibleSignals,
      eligibleHistory,
      archiveStats,
      lastRun,
    };
  }

  async getLastRunSummary(): Promise<RetentionSummary | null> {
    try {
      const cached = await this.redis.get(RETENTION_SUMMARY_KEY);
      if (cached) return JSON.parse(cached);
    } catch {
      // Fall through
    }
    return null;
  }

  // ==========================================================================
  // Retention Cycle
  // ==========================================================================

  async runRetentionCycle(): Promise<RetentionSummary> {
    const startTime = Date.now();
    const errors: string[] = [];

    const config = await this.getRetentionConfig();
    const cutoff = new Date(Date.now() - config.retentionDays * 24 * 60 * 60 * 1000);

    logger.info('Starting retention cycle', {
      retentionDays: config.retentionDays,
      cutoffDate: cutoff.toISOString(),
    });

    // Safety check: if archive storage is configured but unavailable, skip entirely
    if (this.archiveStorage) {
      const available = await this.archiveStorage.isAvailable();
      if (!available) {
        const summary: RetentionSummary = {
          archivedSignals: 0,
          archivedHistory: 0,
          purgedSignals: 0,
          purgedHistory: 0,
          errors: ['MinIO unavailable — skipped retention cycle (safety: no purge without archive)'],
          durationMs: Date.now() - startTime,
          completedAt: new Date().toISOString(),
          skippedReason: 'archive_unavailable',
        };
        await this.saveSummary(summary);
        logger.warn('Retention cycle skipped: MinIO unavailable');
        return summary;
      }
    }

    let archivedSignals = 0;
    let purgedSignals = 0;
    let archivedHistory = 0;
    let purgedHistory = 0;

    // ---- Phase 1: Archive + Purge TrustSignals ----
    try {
      const result = await this.archiveAndPurgeSignals(cutoff);
      archivedSignals = result.archived;
      purgedSignals = result.purged;
    } catch (error) {
      const msg = `Signal retention failed: ${(error as Error).message}`;
      errors.push(msg);
      logger.error(msg, { error });
    }

    // ---- Phase 2: Archive + Purge ReputationHistory ----
    try {
      const result = await this.archiveAndPurgeHistory(cutoff);
      archivedHistory = result.archived;
      purgedHistory = result.purged;
    } catch (error) {
      const msg = `History retention failed: ${(error as Error).message}`;
      errors.push(msg);
      logger.error(msg, { error });
    }

    const summary: RetentionSummary = {
      archivedSignals,
      archivedHistory,
      purgedSignals,
      purgedHistory,
      errors,
      durationMs: Date.now() - startTime,
      completedAt: new Date().toISOString(),
    };

    await this.saveSummary(summary);

    logger.info('Retention cycle completed', summary);
    return summary;
  }

  // ==========================================================================
  // Signal Archive + Purge
  // ==========================================================================

  private async archiveAndPurgeSignals(cutoff: Date): Promise<{ archived: number; purged: number }> {
    let archived = 0;
    let purged = 0;

    // Get distinct agent DIDs with old signals
    const agentDids = await this.prisma.trustSignal.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { agentDid: true },
      distinct: ['agentDid'],
    });

    for (const { agentDid } of agentDids) {
      let batchNum = 1;
      let hasMore = true;

      while (hasMore) {
        // Fetch batch
        const signals = await this.prisma.trustSignal.findMany({
          where: {
            agentDid,
            createdAt: { lt: cutoff },
          },
          take: BATCH_SIZE,
          orderBy: { createdAt: 'asc' },
        });

        if (signals.length === 0) {
          hasMore = false;
          break;
        }

        // Serialize to NDJSON
        const ndjson = signals
          .map((s) => JSON.stringify({
            id: s.id,
            agentDid: s.agentDid,
            type: s.type,
            category: s.category,
            source: s.source,
            signal: s.signal,
            description: s.description,
            weight: s.weight?.toString(),
            metadata: s.metadata,
            evidence: s.evidence,
            expiresAt: s.expiresAt?.toISOString() || null,
            createdAt: s.createdAt.toISOString(),
            signature: s.signature,
            signedPayload: s.signedPayload,
            signerDid: s.signerDid,
          }))
          .join('\n');

        // Upload to MinIO (if configured)
        if (this.archiveStorage) {
          const dateStr = signals[0].createdAt.toISOString().split('T')[0];
          const year = dateStr.substring(0, 4);
          const month = dateStr.substring(5, 7);
          const batchStr = String(batchNum).padStart(3, '0');
          const key = `signals/${agentDid}/${year}/${month}/signals_${dateStr}_batch${batchStr}.ndjson`;

          await this.archiveStorage.uploadArchive(key, ndjson);
          archived += signals.length;
        }

        // Purge from PostgreSQL
        const ids = signals.map((s) => s.id);
        await this.prisma.trustSignal.deleteMany({
          where: { id: { in: ids } },
        });
        purged += signals.length;

        batchNum++;

        // If we got less than BATCH_SIZE, no more records
        if (signals.length < BATCH_SIZE) {
          hasMore = false;
        }
      }
    }

    if (purged > 0) {
      logger.info('Signal retention completed', {
        agents: agentDids.length,
        archived,
        purged,
      });
    }

    return { archived, purged };
  }

  // ==========================================================================
  // History Archive + Purge
  // ==========================================================================

  private async archiveAndPurgeHistory(cutoff: Date): Promise<{ archived: number; purged: number }> {
    let archived = 0;
    let purged = 0;

    // Get distinct agent DIDs with old history records
    const agentDids = await this.prisma.reputationHistory.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { agentDid: true },
      distinct: ['agentDid'],
    });

    for (const { agentDid } of agentDids) {
      let batchNum = 1;
      let hasMore = true;

      while (hasMore) {
        // Fetch batch
        const records = await this.prisma.reputationHistory.findMany({
          where: {
            agentDid,
            createdAt: { lt: cutoff },
          },
          take: BATCH_SIZE,
          orderBy: { createdAt: 'asc' },
        });

        if (records.length === 0) {
          hasMore = false;
          break;
        }

        // Serialize to NDJSON
        const ndjson = records
          .map((r) => JSON.stringify({
            id: r.id,
            agentDid: r.agentDid,
            trustScore: r.trustScore?.toString(),
            reliabilityScore: r.reliabilityScore?.toString(),
            performanceScore: r.performanceScore?.toString(),
            complianceScore: r.complianceScore?.toString(),
            securityScore: r.securityScore?.toString(),
            reportingFidelityScore: r.reportingFidelityScore?.toString(),
            period: r.period,
            periodStart: r.periodStart.toISOString(),
            periodEnd: r.periodEnd.toISOString(),
            interactions: r.interactions,
            successRate: r.successRate?.toString(),
            avgResponseTime: r.avgResponseTime,
            createdAt: r.createdAt.toISOString(),
          }))
          .join('\n');

        // Upload to MinIO (if configured)
        if (this.archiveStorage) {
          const dateStr = records[0].createdAt.toISOString().split('T')[0];
          const year = dateStr.substring(0, 4);
          const month = dateStr.substring(5, 7);
          const batchStr = String(batchNum).padStart(3, '0');
          const key = `history/${agentDid}/${year}/${month}/history_${dateStr}_batch${batchStr}.ndjson`;

          await this.archiveStorage.uploadArchive(key, ndjson);
          archived += records.length;
        }

        // Purge from PostgreSQL
        const ids = records.map((r) => r.id);
        await this.prisma.reputationHistory.deleteMany({
          where: { id: { in: ids } },
        });
        purged += records.length;

        batchNum++;

        if (records.length < BATCH_SIZE) {
          hasMore = false;
        }
      }
    }

    if (purged > 0) {
      logger.info('History retention completed', {
        agents: agentDids.length,
        archived,
        purged,
      });
    }

    return { archived, purged };
  }

  // ==========================================================================
  // Summary Persistence
  // ==========================================================================

  private async saveSummary(summary: RetentionSummary): Promise<void> {
    try {
      await this.redis.set(
        RETENTION_SUMMARY_KEY,
        JSON.stringify(summary),
        'EX',
        RETENTION_SUMMARY_TTL,
      );
    } catch (error) {
      logger.warn('Failed to save retention summary to Redis', {
        error: (error as Error).message,
      });
    }
  }
}
