// ============================================================================
// DAT DVN Verifier Service
// Decentralized verification network, consensus voting, verifier management
// Port: 3010
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import winston from 'winston';

import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

import { prisma } from './lib/prisma.js';
import { VerifierService } from './services/verifierService.js';
import { RoundService } from './services/roundService.js';
import { ConsensusService } from './services/consensusService.js';
import { OracleService } from './services/oracleService.js';
import { createVerifierRoutes } from './routes/verifiers.js';
import { createRoundRoutes } from './routes/rounds.js';
import { createAdminRoutes } from './routes/admin.js';
import healthRouter from './routes/health.js';
import { errorHandler } from './middleware/errorHandler.js';
import { metricsMiddleware, register } from './middleware/metrics.js';

// ============================================================================
// Logger
// ============================================================================

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'verifier-service' },
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    }),
  ],
});

// ============================================================================
// Services
// ============================================================================

const verifierService = new VerifierService(prisma);
const roundService = new RoundService(prisma);
const consensusService = new ConsensusService(prisma);

// Redis + Oracle (initialized in main() if ORACLE_ENABLED)
let redis: InstanceType<typeof Redis> | null = null;
let oracleService: OracleService | null = null;

// ============================================================================
// Express App
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = parseInt(process.env.PORT || '3010', 10);

// Security
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'none'"],
      frameSrc: ["'none'"],
    },
  },
}));

// CORS
const corsOrigins = (process.env.CORS_ORIGIN || '*').split(',');
app.use(cors({
  origin: corsOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-Verifier-DID'],
  credentials: true,
}));

// Compression & parsing
app.use(compression() as any);  // @types/compression not yet updated for Express 5
app.use(express.json({ limit: '10mb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter as any);  // express-rate-limit types not yet updated for Express 5

// Metrics
app.use(metricsMiddleware);

// ============================================================================
// Routes
// ============================================================================

app.use('/health', healthRouter);

// Metrics endpoint
app.get('/metrics', async (req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

// Verifier routes
app.use('/api/v1/verifiers', createVerifierRoutes(verifierService));

// Round routes
app.use('/api/v1/rounds', createRoundRoutes(roundService, consensusService));

// Admin routes
app.use('/api/v1/admin', createAdminRoutes(prisma));

// Error handler
app.use(errorHandler);

// ============================================================================
// Background Tasks
// ============================================================================

// Check for expired voting deadlines every 30 seconds
const DEADLINE_CHECK_INTERVAL = parseInt(process.env.DEADLINE_CHECK_INTERVAL || '30000', 10);

// Check for stale rounds (submitted/assigned stuck in non-terminal state) every 60 seconds
const STALE_ROUND_CHECK_INTERVAL = parseInt(process.env.STALE_ROUND_CHECK_INTERVAL || '60000', 10);

// Oracle auto-vote check interval
const ORACLE_CHECK_INTERVAL = parseInt(process.env.ORACLE_CHECK_INTERVAL || '30000', 10);

let deadlineCheckerInterval: NodeJS.Timeout;
let staleRoundCheckerInterval: NodeJS.Timeout;
let oracleCheckerInterval: NodeJS.Timeout;

function startBackgroundTasks() {
  // Worker 1: Auto-tally rounds past their voting deadline
  deadlineCheckerInterval = setInterval(async () => {
    try {
      const tallied = await consensusService.checkDeadlines();
      if (tallied > 0) {
        logger.info(`Auto-tallied ${tallied} expired verification rounds`);
      }
    } catch (err) {
      logger.error('Failed to check voting deadlines', { error: err });
    }
  }, DEADLINE_CHECK_INTERVAL);

  // Worker 2: Timeout stale rounds stuck in submitted/assigned
  staleRoundCheckerInterval = setInterval(async () => {
    try {
      const { timedOut, details } = await consensusService.timeoutStaleRounds();
      if (timedOut > 0) {
        logger.info(`Timed out ${timedOut} stale verification rounds`, {
          rounds: details.map(d => `${d.roundId} (was ${d.previousStatus})`),
        });
      }
    } catch (err) {
      logger.error('Failed to check for stale rounds', { error: err });
    }
  }, STALE_ROUND_CHECK_INTERVAL);

  // Worker 3: Oracle auto-assign and auto-vote
  oracleCheckerInterval = setInterval(async () => {
    if (process.env.ORACLE_ENABLED !== 'true' || !oracleService) return;
    try {
      const assigned = await oracleService.processSubmittedRounds();
      const voted = await oracleService.processVotingRounds();
      if (assigned > 0 || voted > 0) {
        logger.info(`Oracle: assigned=${assigned}, voted=${voted}`);
      }
    } catch (err) {
      logger.error('Oracle processing failed', { error: err });
    }
  }, ORACLE_CHECK_INTERVAL);
}

// ============================================================================
// Startup
// ============================================================================

async function main() {
  try {
    await prisma.$connect();
    logger.info('Connected to database');

    // Initialize Redis + Oracle if enabled
    if (process.env.ORACLE_ENABLED === 'true') {
      try {
        redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
        oracleService = new OracleService(prisma, redis, roundService, consensusService);
        await oracleService.initialize();
        logger.info('Oracle verifier initialized and ready');
      } catch (oracleErr) {
        logger.error('Failed to initialize oracle, continuing without it', { error: oracleErr });
        oracleService = null;
      }
    } else {
      logger.info('Oracle verifier disabled (ORACLE_ENABLED != true)');
    }

    startBackgroundTasks();

    app.listen(PORT, '0.0.0.0', (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Verifier Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT Verifier Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (err) {
    logger.error('Failed to start Verifier Service', { error: err });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down Verifier Service...');
  clearInterval(deadlineCheckerInterval);
  clearInterval(staleRoundCheckerInterval);
  clearInterval(oracleCheckerInterval);
  if (redis) await redis.disconnect();
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down Verifier Service...');
  clearInterval(deadlineCheckerInterval);
  clearInterval(staleRoundCheckerInterval);
  clearInterval(oracleCheckerInterval);
  if (redis) await redis.disconnect();
  await prisma.$disconnect();
  process.exit(0);
});

main();

export default app;
