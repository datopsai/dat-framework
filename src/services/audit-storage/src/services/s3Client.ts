// ============================================================================
// DAT Audit Storage - S3/Minio Client
// ============================================================================

import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  CopyObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'stream';
import { logger } from '../index';

// ============================================================================
// Types
// ============================================================================

export interface S3Config {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  forcePathStyle: boolean;
}

export interface AuditLogEntry {
  id: string;
  agentDid: string;
  eventType: string;
  action: string;
  timestamp: Date;
  data: Record<string, unknown>;
  metadata?: {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    sessionId?: string;
  };
  signature?: string;
  hash?: string;
}

export interface StoredAuditLog {
  key: string;
  size: number;
  lastModified: Date;
  etag: string;
}

export interface QueryOptions {
  agentDid?: string;
  startDate?: Date;
  endDate?: Date;
  eventType?: string;
  limit?: number;
  continuationToken?: string;
}

// ============================================================================
// S3 Storage Service
// ============================================================================

export class AuditStorageService {
  private client: S3Client;
  private bucket: string;

  constructor(config: S3Config) {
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

  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      logger.info(`Bucket ${this.bucket} exists`);
    } catch (error: unknown) {
      if ((error as { name?: string }).name === 'NotFound') {
        logger.info(`Creating bucket ${this.bucket}`);
        await this.client.send(
          new CreateBucketCommand({ Bucket: this.bucket })
        );
        logger.info(`Bucket ${this.bucket} created`);
      } else {
        throw error;
      }
    }
  }

  // ==========================================================================
  // Storage Operations
  // ==========================================================================

  /**
   * Store a single audit log entry
   */
  async storeAuditLog(entry: AuditLogEntry): Promise<string> {
    const key = this.generateKey(entry);
    const body = JSON.stringify(entry);

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: 'application/json',
        Metadata: {
          agentDid: entry.agentDid,
          eventType: entry.eventType,
          timestamp: entry.timestamp.toISOString(),
        },
      })
    );

    logger.debug('Stored audit log', { key, agentDid: entry.agentDid });
    return key;
  }

  /**
   * Store multiple audit logs in batch
   */
  async storeAuditLogBatch(entries: AuditLogEntry[]): Promise<string[]> {
    const keys: string[] = [];

    // Process in parallel with concurrency limit
    const batchSize = 10;
    for (let i = 0; i < entries.length; i += batchSize) {
      const batch = entries.slice(i, i + batchSize);
      const promises = batch.map(async (entry) => {
        const key = await this.storeAuditLog(entry);
        keys.push(key);
      });
      await Promise.all(promises);
    }

    return keys;
  }

  /**
   * Store aggregated daily logs
   */
  async storeDailyAggregate(
    agentDid: string,
    date: Date,
    entries: AuditLogEntry[]
  ): Promise<string> {
    const dateStr = date.toISOString().split('T')[0];
    const key = `aggregates/${agentDid}/${dateStr}/daily.json`;

    const aggregate = {
      agentDid,
      date: dateStr,
      entryCount: entries.length,
      entries,
      aggregatedAt: new Date().toISOString(),
    };

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: JSON.stringify(aggregate),
        ContentType: 'application/json',
      })
    );

    return key;
  }

  /**
   * Store large audit log using multipart upload
   */
  async storeStreamingLog(
    entry: AuditLogEntry,
    dataStream: Readable
  ): Promise<string> {
    const key = this.generateKey(entry);

    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: dataStream,
        ContentType: 'application/json',
        Metadata: {
          agentDid: entry.agentDid,
          eventType: entry.eventType,
          timestamp: entry.timestamp.toISOString(),
        },
      },
    });

    await upload.done();
    return key;
  }

  // ==========================================================================
  // Retrieval Operations
  // ==========================================================================

  /**
   * Get a single audit log by key
   */
  async getAuditLog(key: string): Promise<AuditLogEntry | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        })
      );

      const body = await this.streamToString(response.Body as Readable);
      return JSON.parse(body) as AuditLogEntry;
    } catch (error: unknown) {
      if ((error as { name?: string }).name === 'NoSuchKey') {
        return null;
      }
      throw error;
    }
  }

  /**
   * List audit logs with filters
   */
  async listAuditLogs(options: QueryOptions): Promise<{
    logs: StoredAuditLog[];
    continuationToken?: string;
  }> {
    const prefix = this.buildPrefix(options);

    const response = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        MaxKeys: options.limit || 100,
        ContinuationToken: options.continuationToken,
      })
    );

    const logs: StoredAuditLog[] = (response.Contents || []).map((obj) => ({
      key: obj.Key!,
      size: obj.Size!,
      lastModified: obj.LastModified!,
      etag: obj.ETag!,
    }));

    return {
      logs,
      continuationToken: response.NextContinuationToken,
    };
  }

  /**
   * Get audit logs for a specific agent within a date range
   */
  async getAgentAuditLogs(
    agentDid: string,
    startDate: Date,
    endDate: Date,
    limit: number = 1000
  ): Promise<AuditLogEntry[]> {
    const entries: AuditLogEntry[] = [];
    let continuationToken: string | undefined;

    do {
      const { logs, continuationToken: nextToken } = await this.listAuditLogs({
        agentDid,
        startDate,
        endDate,
        limit: Math.min(limit - entries.length, 100),
        continuationToken,
      });

      for (const log of logs) {
        const entry = await this.getAuditLog(log.key);
        if (entry) {
          entries.push(entry);
        }
        if (entries.length >= limit) break;
      }

      continuationToken = nextToken;
    } while (continuationToken && entries.length < limit);

    return entries;
  }

  /**
   * Generate a pre-signed URL for direct download
   */
  async getPresignedUrl(key: string, expiresIn: number = 3600): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    return getSignedUrl(this.client, command, { expiresIn });
  }

  // ==========================================================================
  // Archive Operations
  // ==========================================================================

  /**
   * Archive old logs to cold storage prefix
   */
  async archiveLogs(agentDid: string, beforeDate: Date): Promise<number> {
    const { logs } = await this.listAuditLogs({
      agentDid,
      endDate: beforeDate,
      limit: 1000,
    });

    let archivedCount = 0;

    for (const log of logs) {
      const archiveKey = `archive/${log.key}`;

      // Copy to archive
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          CopySource: `${this.bucket}/${log.key}`,
          Key: archiveKey,
          StorageClass: 'GLACIER',
        })
      );

      // Delete original
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: log.key,
        })
      );

      archivedCount++;
    }

    logger.info('Archived logs', { agentDid, count: archivedCount });
    return archivedCount;
  }

  // ==========================================================================
  // Statistics
  // ==========================================================================

  /**
   * Get storage statistics for an agent
   */
  async getAgentStats(agentDid: string): Promise<{
    totalLogs: number;
    totalSize: number;
    oldestLog?: Date;
    newestLog?: Date;
  }> {
    const { logs } = await this.listAuditLogs({
      agentDid,
      limit: 10000,
    });

    if (logs.length === 0) {
      return { totalLogs: 0, totalSize: 0 };
    }

    const totalSize = logs.reduce((sum, log) => sum + log.size, 0);
    const dates = logs.map((log) => log.lastModified);

    return {
      totalLogs: logs.length,
      totalSize,
      oldestLog: new Date(Math.min(...dates.map((d) => d.getTime()))),
      newestLog: new Date(Math.max(...dates.map((d) => d.getTime()))),
    };
  }

  // ==========================================================================
  // Utilities
  // ==========================================================================

  private generateKey(entry: AuditLogEntry): string {
    const date = entry.timestamp;
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    const hour = String(date.getUTCHours()).padStart(2, '0');

    // Structure: logs/{agentDid}/{year}/{month}/{day}/{hour}/{eventType}/{id}.json
    return `logs/${entry.agentDid}/${year}/${month}/${day}/${hour}/${entry.eventType}/${entry.id}.json`;
  }

  private buildPrefix(options: QueryOptions): string {
    let prefix = 'logs/';

    if (options.agentDid) {
      prefix += `${options.agentDid}/`;

      if (options.startDate) {
        const year = options.startDate.getUTCFullYear();
        const month = String(options.startDate.getUTCMonth() + 1).padStart(
          2,
          '0'
        );
        const day = String(options.startDate.getUTCDate()).padStart(2, '0');
        prefix += `${year}/${month}/${day}/`;
      }
    }

    return prefix;
  }

  private async streamToString(stream: Readable): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk instanceof Buffer ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf-8');
  }
}
