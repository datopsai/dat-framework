// ============================================================================
// DAT Reputation Service
// Trust Score Engine & Reputation Aggregation
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { prisma } from './lib/prisma.js';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;
import winston from 'winston';

import { healthRouter } from './routes/health.js';
import { reputationRouter } from './routes/reputation.js';
import { signalsRouter } from './routes/signals.js';
import { badgesRouter } from './routes/badges.js';
import { disputesRouter } from './routes/disputes.js';
import { leaderboardRouter } from './routes/leaderboard.js';
import { oracleRouter } from './routes/oracle.js';
import { publicTrustRouter } from './routes/publicTrust.js';
import { taasAdminRouter } from './routes/taasAdmin.js';
import { retentionRouter } from './routes/retention.js';
import { badgeRouter_shield } from './routes/badge.js';
import { registryRouter } from './routes/registry.js';
import { metricsMiddleware, metricsHandler } from './middleware/metrics.js';
import { ReputationService } from './services/reputationService.js';
import { startRetentionWorker, stopRetentionWorker } from './services/retentionWorker.js';

// ============================================================================
// Configuration
// ============================================================================

const PORT = parseInt(process.env.PORT || '3006', 10);
const NODE_ENV = process.env.NODE_ENV || 'development';

// ============================================================================
// Logger Setup
// ============================================================================

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'reputation-service' },
  transports: [
    new winston.transports.Console({
      format:
        NODE_ENV === 'development'
          ? winston.format.combine(winston.format.colorize(), winston.format.simple())
          : winston.format.json(),
    }),
  ],
});

// ============================================================================
// Database & Cache
// ============================================================================

export { prisma };

export const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: 3,
});

redis.on('error', (err) => {
  logger.error('Redis connection error', { error: err.message });
});

redis.on('connect', () => {
  logger.info('Connected to Redis');
});

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy

// Security middleware
app.use(helmet());
// CORS - Restrict to specific allowed origins
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:8080', 'http://localhost:3000'];

const allowedOriginPatterns = [
  /^https:\/\/(www\.)?datops\.ai$/,
];

app.use(
  cors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      if (allowedOriginPatterns.some(p => p.test(origin))) return callback(null, true);
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-DAT-Agent-DID',
      'X-DAT-Signature',
      'X-DAT-Timestamp',
      'X-DAT-Nonce',
      'X-Admin-Secret',
      'X-TaaS-API-Key',
    ],
  })
);

// Body parsing
app.use(express.json({ limit: '1mb' }));

// Metrics middleware (before routes)
app.use(metricsMiddleware);

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.info('Request completed', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration,
      agentDid: req.headers['x-dat-agent-did'],
    });
  });
  next();
});

// ============================================================================
// Routes
// ============================================================================

app.get('/metrics', metricsHandler);
app.use('/health', healthRouter);
app.use('/api/v1/reputation', reputationRouter);
app.use('/api/v1/signals', signalsRouter);
app.use('/api/v1/badges', badgesRouter);
app.use('/api/v1/disputes', disputesRouter);
app.use('/api/v1/leaderboard', leaderboardRouter);
app.use('/api/v1/oracle', oracleRouter);
app.use('/api/v1/retention', retentionRouter);
app.use('/api/v1/badge', badgeRouter_shield);
app.use('/api/v1/registry', registryRouter);
// TaaS admin routes MUST be mounted before public trust routes
// so /admin/* is matched before the taasAuthenticate middleware on public routes
app.use('/api/v1/public/trust/admin', taasAdminRouter);
app.use('/api/v1/public/trust', publicTrustRouter);

// ============================================================================
// Error Handling
// ============================================================================

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.method} ${req.path} not found`,
  });
});

// Global error handler
app.use(
  (
    err: Error,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    logger.error('Unhandled error', {
      error: err.message,
      stack: err.stack,
      path: req.path,
    });

    res.status(500).json({
      error: 'Internal Server Error',
      message: NODE_ENV === 'development' ? err.message : 'An unexpected error occurred',
    });
  }
);

// ============================================================================
// Background Workers
// ============================================================================

const DECAY_REFRESH_INTERVAL = 15 * 60 * 1000; // 15 minutes
const DECAY_STARTUP_DELAY = 30_000; // 30 seconds (let service warm up)
let decayRefreshTimer: ReturnType<typeof setInterval> | null = null;

const ORACLE_SYNC_INTERVAL = 30 * 60 * 1000; // 30 minutes
const ORACLE_SYNC_STARTUP_DELAY = 45_000; // 45 seconds (after decay worker)
let oracleSyncTimer: ReturnType<typeof setInterval> | null = null;

const WATCHDOG_INTERVAL = 15 * 60 * 1000; // 15 minutes
const WATCHDOG_STARTUP_DELAY = 60_000; // 60 seconds (after oracle sync worker)
let watchdogTimer: ReturnType<typeof setInterval> | null = null;

function startDecayRefreshWorker(): void {
  setTimeout(() => {
    const service = new ReputationService(prisma, redis);

    // Run immediately on first start, then every 15 minutes
    const runRefresh = async () => {
      try {
        const result = await service.refreshAllSignalAdjustments();
        logger.info('Signal decay refresh completed', result);
      } catch (error) {
        logger.error('Signal decay refresh failed', { error });
      }
    };

    runRefresh(); // Initial run
    decayRefreshTimer = setInterval(runRefresh, DECAY_REFRESH_INTERVAL);
    logger.info('Signal decay background worker started', { intervalMs: DECAY_REFRESH_INTERVAL });
  }, DECAY_STARTUP_DELAY);
}

function startOracleSyncWorker(): void {
  setTimeout(() => {
    const service = new ReputationService(prisma, redis);

    const runSync = async () => {
      try {
        const result = await service.runOracleSyncJob();
        logger.info('Oracle sync job completed', result);
      } catch (error) {
        logger.error('Oracle sync job failed', { error });
      }
    };

    runSync(); // Initial run
    oracleSyncTimer = setInterval(runSync, ORACLE_SYNC_INTERVAL);
    logger.info('Oracle sync background worker started', { intervalMs: ORACLE_SYNC_INTERVAL });
  }, ORACLE_SYNC_STARTUP_DELAY);
}

function startWatchdogWorker(): void {
  setTimeout(() => {
    const service = new ReputationService(prisma, redis);

    const runWatchdog = async () => {
      // Distributed lock: only one instance runs the watchdog at a time
      const lockKey = 'dat:watchdog:lock';
      const acquired = await redis.set(lockKey, '1', 'EX', 300, 'NX');
      if (!acquired) {
        logger.debug('Watchdog lock held by another instance, skipping');
        return;
      }

      try {
        const result = await service.runActivityWatchdog();
        logger.info('Activity watchdog completed', result);
      } catch (error) {
        logger.error('Activity watchdog failed', { error });
      } finally {
        // Release lock early if we finish before expiry
        try { await redis.del(lockKey); } catch { /* non-fatal */ }
      }
    };

    runWatchdog(); // Initial run
    watchdogTimer = setInterval(runWatchdog, WATCHDOG_INTERVAL);
    logger.info('Activity watchdog background worker started', { intervalMs: WATCHDOG_INTERVAL });
  }, WATCHDOG_STARTUP_DELAY);
}

// ============================================================================
// Server Startup
// ============================================================================

async function start() {
  try {
    // Connect to database
    await prisma.$connect();
    logger.info('Connected to database');

    // Initialize audit signer (Ed25519 key pair for TrustSignal signing)
    try {
      const { initAuditSigner } = await import('./lib/auditSigner.js');
      await initAuditSigner(redis);
    } catch (err: any) {
      logger.warn('Audit signer initialization failed (signing disabled)', { error: err.message });
    }

    // Start server
    app.listen(PORT, (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Reputation Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`Reputation service listening on port ${PORT}`, {
        env: NODE_ENV,
        port: PORT,
      });

      // Start background workers after server is listening
      startDecayRefreshWorker();
      startOracleSyncWorker();
      startWatchdogWorker();
      startRetentionWorker();
    });
  } catch (error) {
    logger.error('Failed to start service', { error });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');
  if (decayRefreshTimer) clearInterval(decayRefreshTimer);
  if (oracleSyncTimer) clearInterval(oracleSyncTimer);
  if (watchdogTimer) clearInterval(watchdogTimer);
  stopRetentionWorker();
  await prisma.$disconnect();
  await redis.quit();
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, shutting down gracefully');
  if (decayRefreshTimer) clearInterval(decayRefreshTimer);
  if (oracleSyncTimer) clearInterval(oracleSyncTimer);
  if (watchdogTimer) clearInterval(watchdogTimer);
  stopRetentionWorker();
  await prisma.$disconnect();
  await redis.quit();
  process.exit(0);
});

start();

export default app;
