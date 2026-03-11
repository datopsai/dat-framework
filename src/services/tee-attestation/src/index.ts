// ============================================================================
// DAT TEE Attestation Service
// SGX/TDX/SEV-SNP quote verification and enclave management
// Port: 3012
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import winston from 'winston';

import { prisma } from './lib/prisma.js';
import { AttestationService } from './services/attestationService.js';
import { EnclaveService } from './services/enclaveService.js';
import { TCBInfoService } from './services/tcbInfoService.js';
import { SGXProvider } from './providers/sgxProvider.js';
import { createAttestationRoutes } from './routes/attestation.js';
import { createEnclaveRoutes } from './routes/enclaves.js';
import { createTcbRoutes } from './routes/tcb.js';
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
  defaultMeta: { service: 'tee-attestation-service' },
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

const enclaveService = new EnclaveService(prisma);
const attestationService = new AttestationService(prisma, enclaveService);
const tcbInfoService = new TCBInfoService(prisma);

// Register TEE providers
const sgxProvider = new SGXProvider();
attestationService.registerProvider(sgxProvider);

// ============================================================================
// Express App
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = parseInt(process.env.PORT || '3012', 10);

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
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-Attestation-ID'],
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

// Attestation routes
app.use('/api/v1/tee/attestations', createAttestationRoutes(attestationService));

// Enclave routes
app.use('/api/v1/tee/enclaves', createEnclaveRoutes(enclaveService));

// TCB routes
app.use('/api/v1/tee/tcb', createTcbRoutes(tcbInfoService));

// Error handler
app.use(errorHandler);

// ============================================================================
// Background Tasks
// ============================================================================

// Check attestation freshness every 5 minutes
const FRESHNESS_CHECK_INTERVAL = parseInt(process.env.FRESHNESS_CHECK_INTERVAL || '300000', 10);

let freshnessCheckInterval: NodeJS.Timeout;

function startBackgroundTasks() {
  freshnessCheckInterval = setInterval(async () => {
    try {
      const processed = await attestationService.checkFreshness();
      if (processed > 0) {
        logger.info(`Processed ${processed} stale/expired attestations`);
      }
    } catch (err) {
      logger.error('Failed to check attestation freshness', { error: err });
    }
  }, FRESHNESS_CHECK_INTERVAL);
}

// ============================================================================
// Startup
// ============================================================================

async function main() {
  try {
    await prisma.$connect();
    logger.info('Connected to database');

    // Seed default provider configs if not exist
    const sgxConfig = await prisma.tEEProviderConfig.findUnique({
      where: { platform: 'sgx' },
    });

    if (!sgxConfig) {
      await prisma.tEEProviderConfig.create({
        data: {
          platform: 'sgx',
          enabled: true,
          config: {},
          attestationIntervalHours: 24,
          maxAttestationAgeHours: 168,
        },
      });
      logger.info('Created default SGX provider config');
    }

    startBackgroundTasks();

    app.listen(PORT, '0.0.0.0', (error?: Error) => {
      if (error) {
        logger.error(`Failed to start TEE Attestation Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT TEE Attestation Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (err) {
    logger.error('Failed to start TEE Attestation Service', { error: err });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down TEE Attestation Service...');
  clearInterval(freshnessCheckInterval);
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down TEE Attestation Service...');
  clearInterval(freshnessCheckInterval);
  await prisma.$disconnect();
  process.exit(0);
});

main();

export default app;
