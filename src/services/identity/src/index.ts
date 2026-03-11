// ============================================================================
// DAT Identity Service - Main Entry Point
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { createLogger, format, transports } from 'winston';

import { userAuditService } from './services/userAuditService.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { teamRoutes } from './routes/team.js';
import { twoFactorRoutes } from './routes/twoFactor.js';
import { preferencesRoutes } from './routes/preferences.js';
import { llmConfigRoutes } from './routes/llmConfig.js';
import { samlRoutes } from './routes/saml.js';
import { scimRoutes } from './routes/scim.js';
import { scimAdminRoutes } from './routes/scimAdmin.js';
import { siwaRoutes } from './routes/siwa.js';
import { rolesRoutes } from './routes/roles.js';
import { orgApiKeysRoutes } from './routes/orgApiKeys.js';
import { seedExistingOrgs } from './services/roleSeeder.js';

// NOTE: Routes migrated to decomposed services (Phase 2-3):
// - agents, DID, verification, credentials → agent-registry-service:3015
// - organizations, webhooks, security → org-webhook-service:3016
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestLogger } from './middleware/requestLogger.js';
import { metricsMiddleware, metricsHandler, setPrismaClient } from './middleware/metrics.js';
import { auditMiddleware } from './middleware/auditMiddleware.js';
import {
  pathTraversalProtection,
  securityHeaders,
  sanitizeRequest,
  blockDangerousMethods,
} from './middleware/security.js';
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
  defaultMeta: { service: 'identity-service' },
  transports: [
    new transports.Console({
      format: format.combine(
        format.colorize(),
        format.simple()
      ),
    }),
  ],
});

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = process.env.PORT || 3001;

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

// CORS - Restrict to specific allowed origins (SECURITY FIX)
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:8080', 'http://localhost:3000'];

// Patterns for allowed tunnel URLs (for testing)
const allowedOriginPatterns = [
  /^https:\/\/.*\.trycloudflare\.com$/,  // Cloudflare tunnels
  /^https:\/\/.*\.ngrok\.io$/,            // ngrok tunnels
  /^https:\/\/.*\.ngrok-free\.app$/,      // ngrok-free tunnels
  /^https:\/\/(www\.)?datops.ai$/,   // DatOps production domain
];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);

    // Check exact matches first
    if (allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      return callback(null, true);
    }

    // Check pattern matches for tunnel URLs
    for (const pattern of allowedOriginPatterns) {
      if (pattern.test(origin)) {
        return callback(null, true);
      }
    }

    callback(new Error('Not allowed by CORS'));
  },
  credentials: true, // Allow cookies to be sent
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-DAT-Agent-DID', 'X-DAT-Signature', 'X-CSRF-Token'],
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // Limit each IP to 1000 requests per windowMs
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// Body parsing, compression, and cookie parsing
app.use(compression() as any);  // @types/compression not yet updated for Express 5
app.use(express.json({ limit: '10mb', type: ['application/json', 'application/scim+json'] }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(process.env.COOKIE_SECRET || 'CHANGE_THIS_COOKIE_SECRET') as any);  // @types/cookie-parser not yet updated for Express 5

// Request logging
app.use(requestLogger);

// Custom security middleware (SECURITY FIX)
app.use(blockDangerousMethods);      // Block TRACE, TRACK, CONNECT
app.use(pathTraversalProtection);    // Block path traversal attacks
app.use(securityHeaders);            // Add additional security headers
app.use(sanitizeRequest);            // Sanitize request params

// Metrics middleware (must be before routes)
app.use(metricsMiddleware);

// User action audit trail (fire-and-forget, uses res.on('finish'))
app.use(auditMiddleware);

// ============================================================================
// Routes
// ============================================================================

// Prometheus metrics endpoint
app.get('/metrics', metricsHandler);

app.use('/health', healthRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/auth/saml', samlRoutes);
app.use('/api/v1/auth/team', teamRoutes);
app.use('/api/v1/auth/2fa', twoFactorRoutes);
app.use('/api/v1/auth/preferences', preferencesRoutes);
app.use('/api/v1/auth/llm-config', llmConfigRoutes);
app.use('/api/v1/auth/siwa', siwaRoutes);

// Custom Roles & Org API Keys (IAM)
app.use('/api/v1/auth/roles', rolesRoutes);
app.use('/api/v1/auth/org-keys', orgApiKeysRoutes);

// SCIM 2.0 Provisioning
app.use('/api/v1/scim/v2', scimRoutes);
app.use('/api/v1/auth/scim', scimAdminRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// ============================================================================
// Server Startup
// ============================================================================

async function startServer() {
  try {
    app.listen(PORT, (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Identity Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`DAT Identity Service running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
      logger.info('SIWA Authentication: ENABLED');

      // Seed system roles for existing orgs (one-time migration, idempotent)
      seedExistingOrgs(prisma).catch(err => {
        logger.error('Failed to seed system roles for existing orgs', {
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      });

      // User audit log retention cleanup — every 24 hours
      setInterval(async () => {
        try {
          const retentionDays = parseInt(process.env.AUDIT_RETENTION_DAYS || '90', 10);
          const deleted = await userAuditService.cleanupOldLogs(retentionDays);
          if (deleted > 0) {
            logger.info(`Cleaned up ${deleted} user audit logs older than ${retentionDays} days`);
          }
        } catch (error) {
          logger.error('Failed to cleanup user audit logs', {
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }, 24 * 60 * 60 * 1000);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Handle graceful shutdown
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
