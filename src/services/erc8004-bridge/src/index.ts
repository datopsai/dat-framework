// ============================================================================
// DAT ERC-8004 Bridge Service
// Bridges DAT trust scores to Ethereum ERC-8004 reputation registry
// Port: 3017
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import winston from 'winston';

import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';
import { isEthereumConfigured, getEthereumConfig } from './lib/ethereum.js';
import { healthRouter } from './routes/health.js';
import { bridgeRouter } from './routes/bridge.js';
import { mappingsRouter } from './routes/mappings.js';
import { transactionsRouter } from './routes/transactions.js';
import { startSyncWorker, stopSyncWorker } from './services/syncWorker.js';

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
  defaultMeta: { service: 'erc8004-bridge-service' },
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
// Express App
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = parseInt(process.env.PORT || '3017', 10);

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
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Admin-Secret'],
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

// ============================================================================
// Routes
// ============================================================================

// Health & metrics
app.use('/health', healthRouter);
app.get('/metrics', async (_req, res) => {
  const { register } = await import('prom-client');
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

// Bridge API routes
app.use('/api/v1/bridge', bridgeRouter);
app.use('/api/v1/bridge/mappings', mappingsRouter);
app.use('/api/v1/bridge/transactions', transactionsRouter);

// ============================================================================
// Error Handler
// ============================================================================

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error:', { error: err.message, stack: err.stack });
  res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred' },
  });
});

// ============================================================================
// Startup
// ============================================================================

async function main() {
  try {
    await prisma.$connect();
    logger.info('Connected to database');

    const ethConfig = getEthereumConfig();
    if (ethConfig.configured) {
      logger.info(`Ethereum configured: network=${ethConfig.chainId}, registry=${ethConfig.registryAddress}`);
    } else {
      logger.warn('Ethereum not configured. Bridge will run in read-only mode. Set ETHEREUM_RPC_URL, ETHEREUM_PRIVATE_KEY, and ERC8004_REGISTRY_ADDRESS to enable.');
    }

    app.listen(PORT, '0.0.0.0', (error?: Error) => {
      if (error) {
        logger.error(`Failed to start ERC-8004 Bridge Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT ERC-8004 Bridge Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);

      // Start background sync worker after server is listening
      startSyncWorker();
    });
  } catch (err) {
    logger.error('Failed to start ERC-8004 Bridge Service', { error: err });
    process.exit(1);
  }
}

// ============================================================================
// Graceful Shutdown
// ============================================================================

async function gracefulShutdown(signal: string) {
  logger.info(`${signal} received. Shutting down ERC-8004 Bridge Service...`);
  stopSyncWorker();
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

main();

export default app;
