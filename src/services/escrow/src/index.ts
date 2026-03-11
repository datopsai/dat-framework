// ============================================================================
// DAT Escrow & Slashing Service
// Bond management, escrow locks, slashing mechanics
// Port: 3013
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import winston from 'winston';

import { prisma } from './lib/prisma.js';
import { BondService } from './services/bondService.js';
import { EscrowService } from './services/escrowService.js';
import { SlashingService } from './services/slashingService.js';
import { InternalEscrowProvider } from './services/providers/internalProvider.js';
import { createBondRoutes } from './routes/bonds.js';
import { createEscrowRoutes } from './routes/escrows.js';
import { createSlashingRoutes } from './routes/slashing.js';
import { createProviderRoutes } from './routes/providers.js';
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
  defaultMeta: { service: 'escrow-service' },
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

const internalProvider = new InternalEscrowProvider(prisma);
const bondService = new BondService(prisma);
const escrowService = new EscrowService(prisma, bondService);
const slashingService = new SlashingService(prisma, bondService, escrowService);

// ============================================================================
// Express App
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = parseInt(process.env.PORT || '3013', 10);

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
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-Escrow-ID'],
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

// Bond routes
app.use('/api/v1/escrow/bonds', createBondRoutes(bondService));

// Escrow routes
app.use('/api/v1/escrow', createEscrowRoutes(escrowService, bondService));

// Slashing routes
app.use('/api/v1/slashing', createSlashingRoutes(slashingService));

// Provider config routes
app.use('/api/v1/escrow/providers', createProviderRoutes(prisma));

// Error handler
app.use(errorHandler);

// ============================================================================
// Background Tasks
// ============================================================================

// Process expired escrows every 60 seconds
const ESCROW_PROCESS_INTERVAL = parseInt(process.env.ESCROW_PROCESS_INTERVAL || '60000', 10);

let escrowProcessorInterval: NodeJS.Timeout;

function startBackgroundTasks() {
  escrowProcessorInterval = setInterval(async () => {
    try {
      const processed = await escrowService.processExpiredEscrows();
      if (processed > 0) {
        logger.info(`Processed ${processed} expired escrows`);
      }
    } catch (err) {
      logger.error('Failed to process expired escrows', { error: err });
    }
  }, ESCROW_PROCESS_INTERVAL);
}

// ============================================================================
// Startup
// ============================================================================

async function main() {
  try {
    await prisma.$connect();
    logger.info('Connected to database');

    // Seed default provider configs if not exist
    const internalConfig = await prisma.escrowProviderConfig.findUnique({
      where: { providerType: 'internal' },
    });

    if (!internalConfig) {
      await prisma.escrowProviderConfig.create({
        data: {
          providerType: 'internal',
          enabled: true,
          config: {},
          cooldownLow: 86400,      // 24 hours
          cooldownMedium: 259200,   // 3 days
          cooldownHigh: 604800,     // 7 days
          cooldownCritical: 2592000, // 30 days
        },
      });
      logger.info('Created default internal provider config');
    }

    startBackgroundTasks();

    app.listen(PORT, '0.0.0.0', (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Escrow Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT Escrow Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (err) {
    logger.error('Failed to start Escrow Service', { error: err });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down Escrow Service...');
  clearInterval(escrowProcessorInterval);
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down Escrow Service...');
  clearInterval(escrowProcessorInterval);
  await prisma.$disconnect();
  process.exit(0);
});

main();

export default app;
