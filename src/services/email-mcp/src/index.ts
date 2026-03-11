// ============================================================================
// Email MCP Service — Entry Point
// Universal Email & Calendar MCP Server (Microsoft, Google, IMAP/SMTP)
// Port: 3019
// ============================================================================

import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import winston from 'winston';

// ============================================================================
// Logger — must be created before importing other modules
// ============================================================================

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  ),
  defaultMeta: { service: 'email-mcp' },
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const metaStr = Object.keys(meta).length > 1 ? ` ${JSON.stringify(meta)}` : '';
          return `${timestamp} [email-mcp] ${level}: ${message}${metaStr}`;
        }),
      ),
    }),
  ],
});

// ============================================================================
// Import routes and services (after logger is created)
// ============================================================================

import { prisma } from './lib/prisma';
import { authRoutes } from './routes/auth';
import { mcpRoutes } from './routes/mcp';
import { startRefreshWorker, stopRefreshWorker } from './services/tokenManager';

const app = express();
const PORT = parseInt(process.env.PORT || '3019');

// Trust first proxy (nginx) — required for express-rate-limit behind reverse proxy
app.set('trust proxy', 1);

// ============================================================================
// Middleware
// ============================================================================

app.use(helmet({
  contentSecurityPolicy: false, // Needed for OAuth callback HTML pages
}) as any);

app.use(cors({
  origin: [
    'https://www.datops.ai',
    'https://datops.ai',
    'https://www.example.com',
    'https://example.com',
    'http://localhost:8080',
    'http://localhost:3019',
  ],
  credentials: true,
}));

app.use(compression() as any);
app.use(express.json({ limit: '1mb' }));

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests', message: 'Rate limit exceeded' },
}) as any;

app.use('/api/', apiLimiter);

// ============================================================================
// Health Check
// ============================================================================

app.get('/health', (_req, res) => {
  res.json({
    status: 'healthy',
    service: 'email-mcp',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

// ============================================================================
// Routes
// ============================================================================

// User-facing OAuth routes (via nginx)
app.use('/api/v1/email/auth', authRoutes);

// MCP protocol routes (service-to-service from dat-agent)
app.use('/', mcpRoutes);

// ============================================================================
// Error Handler
// ============================================================================

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(err.status || 500).json({
    error: 'Internal Server Error',
    message: process.env.NODE_ENV === 'production' ? 'Something went wrong' : err.message,
  });
});

// ============================================================================
// Startup
// ============================================================================

async function start() {
  try {
    // Verify database connection
    await prisma.$connect();
    logger.info('Database connected');

    // Start token refresh worker
    startRefreshWorker();

    // Start server
    app.listen(PORT, '0.0.0.0', () => {
      logger.info(`Email MCP service listening on port ${PORT}`);
    });
  } catch (error: any) {
    logger.error('Failed to start', { error: error.message });
    process.exit(1);
  }
}

// ============================================================================
// Graceful Shutdown
// ============================================================================

process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down...');
  stopRefreshWorker();
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, shutting down...');
  stopRefreshWorker();
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
});

start();
