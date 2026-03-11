// ============================================================================
// DAT ZK-Identity Service
// Zero-knowledge proof generation, verification, and credential management
// Port: 3011
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import winston from 'winston';

import { prisma } from './lib/prisma.js';
import { CircuitManager } from './services/circuitManager.js';
import { ProofService } from './services/proofService.js';
import { CredentialService } from './services/credentialService.js';
import { VCService } from './services/vcService.js';
import { PresentationService } from './services/presentationService.js';
import * as issuerKeyManager from './services/issuerKeyManager.js';
import { seedCircuits } from './services/circuitSeeder.js';
import { createProofRoutes } from './routes/proofs.js';
import { createCredentialRoutes } from './routes/credentials.js';
import { createVCRoutes } from './routes/vc.js';
import { createPresentationRoutes } from './routes/presentations.js';
import { createSetupRoutes } from './routes/setup.js';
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
  defaultMeta: { service: 'zk-identity-service' },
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

const circuitManager = new CircuitManager(prisma);
const proofService = new ProofService(prisma, circuitManager);
const credentialService = new CredentialService(prisma);
const vcService = new VCService(prisma);
const presentationService = new PresentationService(prisma, proofService, vcService);

// ============================================================================
// Express App
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = parseInt(process.env.PORT || '3011', 10);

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
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-ZK-Proof-ID'],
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

// Proof routes
app.use('/api/v1/zk/proofs', createProofRoutes(proofService));

// Credential routes (ZK credentials)
app.use('/api/v1/zk/credentials', createCredentialRoutes(credentialService));

// Verifiable Presentation routes (ZKP) — MUST be before VC routes
// to prevent /:vcId from capturing "presentations" as a UUID
app.use('/api/v1/zk/vc/presentations', createPresentationRoutes(presentationService));

// Verifiable Credential routes (W3C VCs)
app.use('/api/v1/zk/vc', createVCRoutes(vcService));

// Setup ceremony routes
app.use('/api/v1/zk/setup', createSetupRoutes(prisma));

// Error handler
app.use(errorHandler);

// ============================================================================
// Background Tasks
// ============================================================================

// Expire stale credentials every 60 seconds
const CREDENTIAL_PROCESS_INTERVAL = parseInt(process.env.CREDENTIAL_PROCESS_INTERVAL || '60000', 10);

let credentialProcessorInterval: NodeJS.Timeout;

function startBackgroundTasks() {
  credentialProcessorInterval = setInterval(async () => {
    try {
      const result = await prisma.zKCredential.updateMany({
        where: {
          status: 'active',
          expiresAt: { lt: new Date() },
        },
        data: {
          status: 'expired',
        },
      });

      if (result.count > 0) {
        logger.info(`Expired ${result.count} stale ZK credentials`);
      }
    } catch (err) {
      logger.error('Failed to process expired credentials', { error: err });
    }
  }, CREDENTIAL_PROCESS_INTERVAL);
}

// ============================================================================
// Startup
// ============================================================================

async function initializeRedisAndIssuer() {
  // ioredis ESM shim
  const RedisModule = await import('ioredis');
  const Redis = (RedisModule as any).default || RedisModule;
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    maxRetriesPerRequest: 3,
    retryStrategy: (times: number) => Math.min(times * 200, 3000),
  });

  redis.on('error', (err: any) => logger.warn(`ZK Redis error: ${err.message}`));
  redis.on('connect', () => logger.info('ZK Redis connected'));

  // Initialize issuer key manager with Redis
  issuerKeyManager.setRedisClient(redis);
  await issuerKeyManager.initialize();

  // Set the platform org DID as the issuer DID
  const orgDid = process.env.DAT_ORG_DID || process.env.VC_ISSUER_DID;
  if (orgDid) {
    issuerKeyManager.setIssuerDid(orgDid);
    logger.info(`Issuer DID set: ${orgDid}`);
  } else {
    logger.warn('No VC_ISSUER_DID or DAT_ORG_DID env var — issuer DID not configured');
  }

  return redis;
}

async function main() {
  try {
    await prisma.$connect();
    logger.info('Connected to database');

    // Initialize Redis + issuer key pair
    try {
      await initializeRedisAndIssuer();
    } catch (err: any) {
      logger.warn(`Issuer key initialization failed (VCs will be unavailable): ${err.message}`);
    }

    // Seed circuit metadata from bundled artifacts
    try {
      await seedCircuits(prisma);
    } catch (err: any) {
      logger.warn(`Circuit seeding failed: ${err.message}`);
    }

    startBackgroundTasks();

    app.listen(PORT, '0.0.0.0', (error?: Error) => {
      if (error) {
        logger.error(`Failed to start ZK-Identity Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT ZK-Identity Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (err) {
    logger.error('Failed to start ZK-Identity Service', { error: err });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down ZK-Identity Service...');
  clearInterval(credentialProcessorInterval);
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down ZK-Identity Service...');
  clearInterval(credentialProcessorInterval);
  await prisma.$disconnect();
  process.exit(0);
});

main();

export default app;
