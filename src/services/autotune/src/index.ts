// ============================================================================
// AutoTune Service — Karpathy-inspired parameter optimization
// Automated iterate → evaluate → keep/discard loop for platform tuning
// Port 3020
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import winston from 'winston';
import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';
import { healthRouter } from './routes/health.js';
import { experimentsRouter } from './routes/experiments.js';
import { featuresRouter } from './routes/features.js';
import { startAnomalyWorker, stopAnomalyWorker } from './workers/anomalyWorker.js';
import { startTrustParamsWorker, stopTrustParamsWorker } from './workers/trustParamsWorker.js';
import { startSkillOptimizerWorker, stopSkillOptimizerWorker } from './workers/skillOptimizerWorker.js';
import { startGovCalibratorWorker, stopGovCalibratorWorker } from './workers/govCalibratorWorker.js';
import { FEATURE_IDS } from './types/index.js';

// ============================================================================
// Configuration
// ============================================================================

const PORT = parseInt(process.env.PORT || '3020', 10);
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
  defaultMeta: { service: 'autotune-service' },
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
// Redis Event Handlers
// ============================================================================

redis.on('error', (err: any) => {
  logger.error('Redis connection error', { error: err.message });
});

redis.on('connect', () => {
  logger.info('Connected to Redis');
});

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
app.set('trust proxy', 1);

// Security middleware
app.use(helmet());

// CORS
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
      'X-Admin-Secret',
    ],
  })
);

// Body parsing
app.use(express.json({ limit: '1mb' }));

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (req.path !== '/health') {
      logger.info('Request completed', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration,
      });
    }
  });
  next();
});

// ============================================================================
// Routes
// ============================================================================

app.use('/', healthRouter);
app.use('/api/v1/autotune/experiments', experimentsRouter);
app.use('/api/v1/autotune/features', featuresRouter);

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
    _next: express.NextFunction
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
// Feature Config Seeding
// ============================================================================

async function seedFeatureConfigs(): Promise<void> {
  const features = [
    {
      featureId: FEATURE_IDS.ANOMALY_TUNER,
      enabled: false,
      autoApprove: false,
      autoApproveThreshold: 0.02,
      interval: 7200,           // 2 hours
      maxStepsPerCycle: 10,
    },
    {
      featureId: FEATURE_IDS.TRUST_PARAMS,
      enabled: false,
      autoApprove: false,
      autoApproveThreshold: 0.02,
      interval: 14400,          // 4 hours
      maxStepsPerCycle: 10,
    },
    {
      featureId: FEATURE_IDS.SKILL_OPTIMIZER,
      enabled: false,
      autoApprove: false,
      autoApproveThreshold: 0.02,
      interval: 3600,           // 1 hour
      maxStepsPerCycle: 10,
    },
    {
      featureId: FEATURE_IDS.GOV_CALIBRATOR,
      enabled: false,
      autoApprove: false,
      autoApproveThreshold: 0.02,
      interval: 1800,           // 30 min
      maxStepsPerCycle: 5,
    },
  ];

  for (const feature of features) {
    try {
      await prisma.featureConfig.upsert({
        where: { featureId: feature.featureId },
        update: {},   // Don't overwrite existing config
        create: feature,
      });
      logger.debug(`Feature config seeded: ${feature.featureId}`);
    } catch (err: any) {
      logger.warn(`Failed to seed feature config ${feature.featureId}: ${err.message}`);
    }
  }

  logger.info('Feature config seeding complete');
}

// ============================================================================
// Server Startup
// ============================================================================

async function start() {
  try {
    // Connect to database
    await prisma.$connect();
    logger.info('Connected to database');

    // Seed feature configs
    await seedFeatureConfigs();

    // Start server
    app.listen(PORT, (error?: Error) => {
      if (error) {
        logger.error(`Failed to start AutoTune Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`AutoTune service listening on port ${PORT}`, {
        env: NODE_ENV,
        port: PORT,
      });

      // Start background workers after server is listening
      startAnomalyWorker();
      startTrustParamsWorker();
      startSkillOptimizerWorker();
      startGovCalibratorWorker();
    });
  } catch (error) {
    logger.error('Failed to start service', { error });
    process.exit(1);
  }
}

// ============================================================================
// Graceful Shutdown
// ============================================================================

process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');
  stopAnomalyWorker();
  stopTrustParamsWorker();
  stopSkillOptimizerWorker();
  stopGovCalibratorWorker();
  await prisma.$disconnect();
  await redis.quit();
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, shutting down gracefully');
  stopAnomalyWorker();
  stopTrustParamsWorker();
  stopSkillOptimizerWorker();
  stopGovCalibratorWorker();
  await prisma.$disconnect();
  await redis.quit();
  process.exit(0);
});

start();

export default app;
