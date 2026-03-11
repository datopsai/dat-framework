// ============================================================================
// DAT Reputation Service - Archive Storage (MinIO S3)
// Uploads NDJSON archives of TrustSignal and ReputationHistory records
// to MinIO cold storage before purging from PostgreSQL.
// ============================================================================

import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { logger } from '../index.js';

// ============================================================================
// Types
// ============================================================================

export interface ArchiveConfig {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  forcePathStyle: boolean;
}

export interface ArchiveStats {
  totalObjects: number;
  totalSizeBytes: number;
  signalObjects: number;
  historyObjects: number;
}

// ============================================================================
// Archive Storage Service
// ============================================================================

export class ArchiveStorageService {
  private client: S3Client;
  private bucket: string;
  private bucketReady = false;

  constructor(config: ArchiveConfig) {
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: config.forcePathStyle,
    });
    this.bucket = config.bucket;
  }

  // ==========================================================================
  // Initialization
  // ==========================================================================

  /**
   * Ensure the archive bucket exists, creating it if needed.
   */
  async ensureBucket(): Promise<void> {
    if (this.bucketReady) return;

    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      this.bucketReady = true;
      logger.info(`Archive bucket ${this.bucket} exists`);
    } catch (error: unknown) {
      if ((error as { name?: string }).name === 'NotFound' ||
          (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) {
        logger.info(`Creating archive bucket ${this.bucket}`);
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.bucketReady = true;
        logger.info(`Archive bucket ${this.bucket} created`);
      } else {
        throw error;
      }
    }
  }

  // ==========================================================================
  // Connectivity Check
  // ==========================================================================

  /**
   * Test if MinIO is reachable. Returns false if unavailable.
   * Used as safety gate: if MinIO is down, skip archival (don't purge).
   */
  async isAvailable(): Promise<boolean> {
    try {
      await this.ensureBucket();
      return true;
    } catch (error) {
      logger.warn('Archive storage (MinIO) is unavailable', {
        error: (error as Error).message,
      });
      return false;
    }
  }

  // ==========================================================================
  // Upload
  // ==========================================================================

  /**
   * Upload an NDJSON archive to MinIO.
   * @param key - S3 object key (e.g., "signals/did:dat:.../2026/01/signals_2026-01-15_batch001.ndjson")
   * @param ndjsonContent - Newline-delimited JSON content
   * @returns The key of the uploaded object
   */
  async uploadArchive(key: string, ndjsonContent: string): Promise<string> {
    await this.ensureBucket();

    const body = Buffer.from(ndjsonContent, 'utf-8');

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: 'application/x-ndjson',
        Metadata: {
          archivedAt: new Date().toISOString(),
          recordCount: String(ndjsonContent.split('\n').filter(Boolean).length),
        },
      })
    );

    logger.debug('Uploaded archive', { key, sizeBytes: body.length });
    return key;
  }

  // ==========================================================================
  // Statistics
  // ==========================================================================

  /**
   * Get archive bucket statistics.
   */
  async getStats(): Promise<ArchiveStats> {
    await this.ensureBucket();

    const stats: ArchiveStats = {
      totalObjects: 0,
      totalSizeBytes: 0,
      signalObjects: 0,
      historyObjects: 0,
    };

    // Count signals
    let continuationToken: string | undefined;
    do {
      const result = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: 'signals/',
          ContinuationToken: continuationToken,
        })
      );
      if (result.Contents) {
        stats.signalObjects += result.Contents.length;
        stats.totalObjects += result.Contents.length;
        for (const obj of result.Contents) {
          stats.totalSizeBytes += obj.Size || 0;
        }
      }
      continuationToken = result.NextContinuationToken;
    } while (continuationToken);

    // Count history
    continuationToken = undefined;
    do {
      const result = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: 'history/',
          ContinuationToken: continuationToken,
        })
      );
      if (result.Contents) {
        stats.historyObjects += result.Contents.length;
        stats.totalObjects += result.Contents.length;
        for (const obj of result.Contents) {
          stats.totalSizeBytes += obj.Size || 0;
        }
      }
      continuationToken = result.NextContinuationToken;
    } while (continuationToken);

    return stats;
  }
}

// ============================================================================
// Factory — Create from environment variables
// ============================================================================

export function createArchiveStorage(): ArchiveStorageService | null {
  const endpoint = process.env.S3_ENDPOINT;
  const accessKeyId = process.env.S3_ACCESS_KEY;
  const secretAccessKey = process.env.S3_SECRET_KEY;

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    logger.info('Archive storage not configured (S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY missing). Retention archival disabled.');
    return null;
  }

  return new ArchiveStorageService({
    endpoint,
    region: process.env.S3_REGION || 'us-east-1',
    accessKeyId,
    secretAccessKey,
    bucket: process.env.S3_BUCKET || 'dat-signal-archive',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
  });
}
