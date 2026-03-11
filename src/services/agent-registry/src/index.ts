// ============================================================================
// DAT Agent Registry Service — agents, DID, verification, credentials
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

// Route imports
import { healthRoutes } from './routes/health.js';

import { agentRoutes } from './routes/agents.js';
import { didRoutes } from './routes/did.js';
import { verificationRoutes } from './routes/verification.js';
import { credentialRoutes } from './routes/credentials.js';
import { marketplaceRoutes } from './routes/marketplace.js';
import { sdkKeyRoutes } from './routes/sdkKeys.js';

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
  defaultMeta: { service: 'agent-registry-service' },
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
const PORT = process.env.PORT || 3015;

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
  crossOriginEmbedderPolicy: true,
  crossOriginOpenerPolicy: true,
  crossOriginResourcePolicy: { policy: "same-site" },
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
}));

// CORS — restrict to specific allowed origins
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
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// Body parsing, compression, and cookie parsing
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

// IMPORTANT: specific sub-paths must be mounted BEFORE agentRoutes to prevent /:did from capturing them
app.use('/api/v1/agents/sdk-keys', sdkKeyRoutes);
app.use('/api/v1/agents/marketplace', marketplaceRoutes);
app.use('/api/v1/agents', agentRoutes);
app.use('/api/v1/agents', credentialRoutes);
app.use('/api/v1/did', didRoutes);
app.use('/api/v1/verification', verificationRoutes);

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
        logger.error(`Failed to start Agent Registry Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT Agent Registry Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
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

export default app;
