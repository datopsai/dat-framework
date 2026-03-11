// ============================================================================
// DAT Org & Webhook Service — organizations, webhooks, security events
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { createLogger, format, transports } from 'winston';

import {
  createErrorHandler,
  notFoundHandler,
  pathTraversalProtection,
  securityHeaders,
  sanitizeRequest,
  blockDangerousMethods,
} from '@dat/identity-common';

import { prisma } from './lib/prisma.js';
import { healthRoutes } from './routes/health.js';

import { organizationRoutes } from './routes/organizations.js';
import { webhookRoutes } from './routes/webhooks.js';
import { securityEventRoutes } from './routes/securityEvents.js';
import { userAuditLogRoutes } from './routes/userAuditLogs.js';
import { webhookDeliveryService } from './services/webhookDeliveryService.js';
import { siemRoutes } from './routes/siem.js';
import { complianceRoutes } from './routes/compliance.js';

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
  defaultMeta: { service: 'org-webhook-service' },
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
const PORT = process.env.PORT || 3016;

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
}));

// CORS
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:8080', 'http://localhost:3000'];

const allowedOriginPatterns = [
  /^https:\/\/.*\.trycloudflare\.com$/,
  /^https:\/\/.*\.ngrok\.io$/,
  /^https:\/\/.*\.ngrok-free\.app$/,
  /^https:\/\/(www\.)?datops.ai$/,
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      return callback(null, true);
    }
    for (const pattern of allowedOriginPatterns) {
      if (pattern.test(origin)) {
        return callback(null, true);
      }
    }
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-Signature', 'X-CSRF-Token'],
}));

// Rate limiting
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
}));

// Body parsing
app.use(compression() as any);  // @types/compression not yet updated for Express 5
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(process.env.COOKIE_SECRET || 'CHANGE_THIS_COOKIE_SECRET') as any);  // @types/cookie-parser not yet updated for Express 5

// Custom security middleware
app.use(blockDangerousMethods);
app.use(pathTraversalProtection);
app.use(securityHeaders);
app.use(sanitizeRequest);

// ============================================================================
// Routes
// ============================================================================

app.use('/health', healthRoutes);

app.use('/api/v1/organizations', organizationRoutes);
app.use('/api/v1/webhooks', webhookRoutes);
app.use('/api/v1/agents', webhookRoutes);
app.use('/api/v1/security', securityEventRoutes);
app.use('/api/v1/security', userAuditLogRoutes);
app.use('/api/v1/siem', siemRoutes);
app.use('/api/v1/compliance', complianceRoutes);

// Error handling
const errorHandler = createErrorHandler(logger);
app.use(notFoundHandler);
app.use(errorHandler);

// ============================================================================
// Server Startup
// ============================================================================

async function startServer() {
  try {
    app.listen(PORT, (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Org & Webhook Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT Org & Webhook Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);

      // Start webhook delivery processor (polls for pending deliveries)
      webhookDeliveryService.start();
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully...');
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down...');
  process.exit(0);
});

startServer();
