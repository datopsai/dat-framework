// ============================================================================
// DAT Binding Service - Main Entry Point
// Human-Agent Binding, Delegation Chains, Consent Management
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { createLogger, format, transports } from 'winston';

import { bindingRoutes } from './routes/bindings.js';
import { sessionRoutes } from './routes/sessions.js';
import { consentRoutes } from './routes/consent.js';
import { delegationRoutes } from './routes/delegation.js';
import { healthRoutes } from './routes/health.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { metricsMiddleware, metricsHandler, setPrismaClient } from './middleware/metrics.js';
import { prisma } from './lib/prisma.js';

// Initialize Prisma for metrics
setPrismaClient(prisma);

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
  defaultMeta: { service: 'binding-service' },
  transports: [
    new transports.Console({
      format: format.combine(format.colorize(), format.simple()),
    }),
  ],
});

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = process.env.PORT || 3002;

app.use(helmet());
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-Human-DID', 'X-DAT-Session-Token'],
}));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { error: 'Too many requests, please try again later.' },
});
app.use(limiter as any);  // express-rate-limit types not yet updated for Express 5

app.use(compression() as any);  // @types/compression not yet updated for Express 5
app.use(express.json({ limit: '10mb' }));

// Metrics middleware (before routes)
app.use(metricsMiddleware);

// ============================================================================
// Routes
// ============================================================================

app.get('/metrics', metricsHandler);
app.use('/health', healthRoutes);
app.use('/api/v1/bindings', bindingRoutes);
app.use('/api/v1/sessions', sessionRoutes);
app.use('/api/v1/consent', consentRoutes);
app.use('/api/v1/delegation', delegationRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

// ============================================================================
// Server Startup
// ============================================================================

app.listen(PORT, (error?: Error) => {
  if (error) {
    logger.error(`Failed to start Binding Service on port ${PORT}:`, error);
    process.exit(1);
  }
  logger.info(`DAT Binding Service running on port ${PORT}`);
});

export default app;
