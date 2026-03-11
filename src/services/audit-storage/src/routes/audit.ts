// ============================================================================
// DAT Audit Storage - Audit Routes
// ============================================================================

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { storage, hashService, logger } from '../index';
import { AuditLogEntry } from '../services/s3Client';

export const auditRouter = Router();

// ============================================================================
// Validation Schemas
// ============================================================================

const AuditLogSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  eventType: z.string().min(1).max(100),
  action: z.string().min(1).max(200),
  timestamp: z.string().or(z.date()).transform((val) => new Date(val)),
  data: z.record(z.unknown()),
  metadata: z
    .object({
      ipAddress: z.string().optional(),
      userAgent: z.string().optional(),
      requestId: z.string().optional(),
      sessionId: z.string().optional(),
    })
    .optional(),
});

const BatchAuditLogSchema = z.object({
  logs: z.array(AuditLogSchema).min(1).max(1000),
});

const QueryLogsSchema = z.object({
  agentDid: z.string().startsWith('did:dat:').optional(),
  startDate: z
    .string()
    .optional()
    .transform((val) => (val ? new Date(val) : undefined)),
  endDate: z
    .string()
    .optional()
    .transform((val) => (val ? new Date(val) : undefined)),
  eventType: z.string().optional(),
  limit: z
    .string()
    .optional()
    .transform((val) => (val ? parseInt(val) : 100)),
  continuationToken: z.string().optional(),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * POST /api/v1/audit/logs
 * Store a single audit log
 */
auditRouter.post('/logs', async (req: Request, res: Response) => {
  try {
    const parsed = AuditLogSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const entry = {
      id: uuidv4(),
      ...parsed.data,
    } as AuditLogEntry;

    // Generate chain hash
    const chainHash = await hashService.addToChain(entry);
    entry.hash = chainHash;

    // Store in S3
    const key = await storage.storeAuditLog(entry);

    logger.info('Stored audit log', {
      id: entry.id,
      agentDid: entry.agentDid,
      eventType: entry.eventType,
    });

    res.status(201).json({
      id: entry.id,
      key,
      hash: chainHash,
      timestamp: entry.timestamp,
    });
  } catch (error) {
    logger.error('Error storing audit log', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to store audit log',
    });
  }
});

/**
 * POST /api/v1/audit/logs/batch
 * Store multiple audit logs
 */
auditRouter.post('/logs/batch', async (req: Request, res: Response) => {
  try {
    const parsed = BatchAuditLogSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const entries: AuditLogEntry[] = [];
    const results: { id: string; hash: string }[] = [];

    for (const log of parsed.data.logs) {
      const entry = {
        id: uuidv4(),
        ...log,
      } as AuditLogEntry;

      // Generate chain hash
      const chainHash = await hashService.addToChain(entry);
      entry.hash = chainHash;
      entries.push(entry);
      results.push({ id: entry.id, hash: chainHash });
    }

    // Store all in S3
    await storage.storeAuditLogBatch(entries);

    logger.info('Stored batch audit logs', { count: entries.length });

    res.status(201).json({
      stored: entries.length,
      logs: results,
    });
  } catch (error) {
    logger.error('Error storing batch audit logs', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to store audit logs',
    });
  }
});

/**
 * GET /api/v1/audit/logs
 * Query audit logs
 */
auditRouter.get('/logs', async (req: Request, res: Response) => {
  try {
    const parsed = QueryLogsSchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid query parameters',
        details: (parsed as any).error?.issues,
      });
    }

    const { logs, continuationToken } = await storage.listAuditLogs(parsed.data);

    res.json({
      logs,
      continuationToken,
      count: logs.length,
    });
  } catch (error) {
    logger.error('Error querying audit logs', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to query audit logs',
    });
  }
});

/**
 * GET /api/v1/audit/logs/:key
 * Get a specific audit log by key
 */
auditRouter.get('/logs/*key', async (req: Request, res: Response) => {
  try {
    const { key } = req.params;

    const log = await storage.getAuditLog(key);
    if (!log) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Audit log not found',
      });
    }

    res.json({ log });
  } catch (error) {
    logger.error('Error getting audit log', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get audit log',
    });
  }
});

/**
 * GET /api/v1/audit/logs/:key/download
 * Get a pre-signed URL for downloading an audit log
 */
auditRouter.get('/logs/*key/download', async (req: Request, res: Response) => {
  try {
    const { key } = req.params;
    const expiresIn = parseInt(req.query.expiresIn as string) || 3600;

    const url = await storage.getPresignedUrl(key, expiresIn);

    res.json({ url, expiresIn });
  } catch (error) {
    logger.error('Error generating download URL', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to generate download URL',
    });
  }
});

/**
 * GET /api/v1/audit/agents/:agentDid/logs
 * Get audit logs for a specific agent
 */
auditRouter.get('/agents/:agentDid/logs', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const startDate = req.query.startDate
      ? new Date(req.query.startDate as string)
      : new Date(Date.now() - 24 * 60 * 60 * 1000); // Default: last 24h
    const endDate = req.query.endDate
      ? new Date(req.query.endDate as string)
      : new Date();
    const limit = parseInt(req.query.limit as string) || 100;

    const logs = await storage.getAgentAuditLogs(
      agentDid,
      startDate,
      endDate,
      limit
    );

    res.json({
      agentDid,
      logs,
      count: logs.length,
      dateRange: {
        start: startDate.toISOString(),
        end: endDate.toISOString(),
      },
    });
  } catch (error) {
    logger.error('Error getting agent audit logs', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get agent audit logs',
    });
  }
});

/**
 * GET /api/v1/audit/agents/:agentDid/stats
 * Get storage statistics for an agent
 */
auditRouter.get('/agents/:agentDid/stats', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    const stats = await storage.getAgentStats(agentDid);

    res.json({
      agentDid,
      ...stats,
      totalSizeFormatted: formatBytes(stats.totalSize),
    });
  } catch (error) {
    logger.error('Error getting agent stats', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get agent stats',
    });
  }
});

/**
 * POST /api/v1/audit/agents/:agentDid/archive
 * Archive old logs for an agent
 */
auditRouter.post(
  '/agents/:agentDid/archive',
  async (req: Request, res: Response) => {
    try {
      const { agentDid } = req.params;
      const beforeDate = req.body.beforeDate
        ? new Date(req.body.beforeDate)
        : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000); // Default: older than 90 days

      const archivedCount = await storage.archiveLogs(agentDid, beforeDate);

      res.json({
        agentDid,
        archivedCount,
        beforeDate: beforeDate.toISOString(),
      });
    } catch (error) {
      logger.error('Error archiving logs', { error });
      res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to archive logs',
      });
    }
  }
);

// ============================================================================
// Helper Functions
// ============================================================================

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}
