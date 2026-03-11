// ============================================================================
// DAT Audit Storage Service - Main Entry Point
// S3/Minio-based audit log storage with hash chain integrity
// ============================================================================

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import Redis from 'ioredis';
import { createLogger, format, transports } from 'winston';
import { AuditStorageService, S3Config } from './services/s3Client';
import { HashService } from './services/hashService';
import { auditRouter } from './routes/audit';
import { integrityRouter } from './routes/integrity';

// ============================================================================
// Configuration
// ============================================================================

const PORT = parseInt(process.env.PORT || '3009', 10);
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

const S3_CONFIG: S3Config = {
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY || 'minioadmin',
  secretAccessKey: process.env.S3_SECRET_KEY || 'minioadmin',
  bucket: process.env.S3_BUCKET || 'dat-audit-logs',
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
};

// ============================================================================
// Logger Setup
// ============================================================================

export const logger = createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: format.combine(
    format.timestamp(),
    format.errors({ stack: true }),
    format.json()
  ),
  defaultMeta: { service: 'audit-storage' },
  transports: [
    new transports.Console({
      format: format.combine(format.colorize(), format.simple()),
    }),
  ],
});

// ============================================================================
// Redis Client
// ============================================================================

const redis = new Redis(REDIS_URL, {
  retryStrategy: (times) => {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
  maxRetriesPerRequest: 3,
});

redis.on('connect', () => logger.info('Connected to Redis'));
redis.on('error', (err) => logger.error('Redis connection error', { error: err }));

// ============================================================================
// Services
// ============================================================================

export const storage = new AuditStorageService(S3_CONFIG);
export const hashService = new HashService(redis);

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy

app.use(helmet());

// CORS - Restrict to specific allowed origins
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:8080', 'http://localhost:3000'];

const allowedOriginPatterns = [
  /^https:\/\/(www\.)?datops\.ai$/,
];

app.use(cors({
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (allowedOriginPatterns.some(p => p.test(origin))) return callback(null, true);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '50mb' })); // Large payloads for batch

// Request logging middleware
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('Request processed', {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration: Date.now() - start,
    });
  });
  next();
});

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /health
 * Health check endpoint
 */
app.get('/health', async (req: Request, res: Response) => {
  let s3Status = 'unknown';
  try {
    await storage.getAgentStats('health-check');
    s3Status = 'healthy';
  } catch {
    s3Status = 'unhealthy';
  }

  let redisStatus = 'unknown';
  try {
    await redis.ping();
    redisStatus = 'healthy';
  } catch {
    redisStatus = 'unhealthy';
  }

  const healthy = s3Status === 'healthy' && redisStatus === 'healthy';

  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'healthy' : 'degraded',
    service: 'audit-storage',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    dependencies: {
      s3: s3Status,
      redis: redisStatus,
    },
  });
});

/**
 * GET /api/v1/status
 * Get service status
 */
app.get('/api/v1/status', (req: Request, res: Response) => {
  res.json({
    service: 'audit-storage',
    version: '1.0.0',
    s3Endpoint: S3_CONFIG.endpoint,
    bucket: S3_CONFIG.bucket,
    features: {
      hashChain: true,
      merkleRoots: true,
      presignedUrls: true,
      archival: true,
    },
  });
});

// Mount routers
app.use('/api/v1/audit', auditRouter);
app.use('/api/v1/integrity', integrityRouter);

// ============================================================================
// Webhook Endpoint for Monitoring Service
// ============================================================================

/**
 * POST /api/v1/webhook/events
 * Receive events from monitoring service for audit logging
 */
app.post('/api/v1/webhook/events', async (req: Request, res: Response) => {
  try {
    const { events } = req.body;

    if (!Array.isArray(events) || events.length === 0) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Events array is required',
      });
    }

    const stored: string[] = [];

    for (const event of events) {
      const entry: any = {
        id: event.id || `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        agentDid: event.agentDid,
        eventType: event.eventType || event.actionType || 'unknown',
        action: event.action || event.actionName || 'unknown',
        timestamp: new Date(event.timestamp || Date.now()),
        data: event.data || event,
        metadata: event.metadata,
      };

      const hash = await hashService.addToChain(entry);
      entry.hash = hash;
      await storage.storeAuditLog(entry);
      stored.push(entry.id);
    }

    res.json({
      stored: stored.length,
      ids: stored,
    });
  } catch (error) {
    logger.error('Error processing webhook events', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to process events',
    });
  }
});

// ============================================================================
// Export Routes
// ============================================================================

/**
 * GET /api/v1/export/:agentDid
 * Export audit logs for an agent
 */
app.get('/api/v1/export/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const startDate = req.query.startDate
      ? new Date(req.query.startDate as string)
      : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // Default: last 30 days
    const endDate = req.query.endDate
      ? new Date(req.query.endDate as string)
      : new Date();
    const format = (req.query.format as string) || 'json';

    const logs = await storage.getAgentAuditLogs(agentDid, startDate, endDate, 10000);

    if (format === 'csv') {
      // Generate CSV
      const headers = [
        'id',
        'timestamp',
        'eventType',
        'action',
        'agentDid',
        'hash',
      ];
      const csvRows = [headers.join(',')];

      for (const log of logs) {
        csvRows.push(
          [
            log.id,
            log.timestamp.toISOString(),
            log.eventType,
            log.action,
            log.agentDid,
            log.hash || '',
          ].join(',')
        );
      }

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=audit-${agentDid}-${startDate.toISOString().split('T')[0]}.csv`
      );
      res.send(csvRows.join('\n'));
    } else {
      // JSON format
      res.json({
        agentDid,
        exportedAt: new Date().toISOString(),
        dateRange: {
          start: startDate.toISOString(),
          end: endDate.toISOString(),
        },
        count: logs.length,
        logs,
      });
    }
  } catch (error) {
    logger.error('Error exporting logs', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to export logs',
    });
  }
});

// ============================================================================
// Error Handling
// ============================================================================

app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  logger.error('Unhandled error', { error: err });
  res.status(500).json({
    error: 'Internal Server Error',
    message: 'An unexpected error occurred',
  });
});

// ============================================================================
// Startup
// ============================================================================

async function start(): Promise<void> {
  try {
    // Ensure S3 bucket exists
    await storage.ensureBucket();
    logger.info('S3 bucket ready');

    app.listen(PORT, (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Audit Storage Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`Audit Storage Service running on port ${PORT}`);
      logger.info(`S3 Endpoint: ${S3_CONFIG.endpoint}`);
      logger.info(`Bucket: ${S3_CONFIG.bucket}`);
    });
  } catch (error) {
    logger.error('Failed to start service', { error });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, shutting down...');
  await redis.quit();
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('Received SIGINT, shutting down...');
  await redis.quit();
  process.exit(0);
});

start();
