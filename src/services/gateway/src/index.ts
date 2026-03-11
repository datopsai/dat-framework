// ============================================================================
// DAT Gateway Service - Main Entry Point
// MCP/A2A Protocol Proxy with Identity Verification
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { createLogger, format, transports } from 'winston';

import { mcpRoutes } from './routes/mcp';
import { a2aRoutes } from './routes/a2a';
import { oktaRoutes } from './routes/okta';
import { x402Routes } from './routes/x402';
import { telegramRoutes } from './routes/telegram';
import { slackRoutes } from './routes/slack';
import { teamsRoutes } from './routes/teams';
import { whatsappRoutes } from './routes/whatsapp';
import { healthRoutes } from './routes/health';
import { sdkRoutes } from './routes/sdk';
import { verifyIdentity } from './middleware/identity';
import { shadowDetector } from './middleware/shadowDetector';
import { auditLogger } from './middleware/audit';
import { shadowRoutes } from './routes/shadow';
import { aartsRoutes } from './routes/aarts';

export const logger = createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: format.combine(format.timestamp(), format.json()),
  defaultMeta: { service: 'gateway-service' },
  transports: [new transports.Console({ format: format.combine(format.colorize(), format.simple()) })],
});

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = process.env.PORT || 3004;

app.use(helmet());

// CORS - Restrict to specific allowed origins
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : ['http://localhost:8080', 'http://localhost:3000'];

const allowedOriginPatterns = [
  /^https:\/\/(www\.)?datops\.ai$/,
];

app.use(cors({
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (allowedOriginPatterns.some(p => p.test(origin))) return callback(null, true);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));
app.use(compression() as any);  // @types/compression not yet updated for Express 5
// Capture raw body for webhook signature verification (Slack HMAC-SHA256)
app.use(express.json({
  limit: '50mb',
  verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = buf.toString(); },
}));

// Request audit logging
app.use(auditLogger);

// Health checks (no auth required)
app.use('/health', healthRoutes);

// MCP Protocol Gateway
app.use('/gateway/mcp', shadowDetector, verifyIdentity, mcpRoutes);

// A2A Protocol Gateway
app.use('/gateway/a2a', shadowDetector, verifyIdentity, a2aRoutes);

// SDK Auth Gateway (API key auth for Agent SDKs)
app.use('/gateway/sdk', sdkRoutes);

// Shadow Agent Discovery (admin auth)
app.use('/gateway/shadow', shadowRoutes);

// Okta Integration Gateway (uses own auth — webhook secret / API key)
app.use('/gateway/okta', oktaRoutes);

// x402 Trust-Gated Payments (uses own auth — x402 payment / API key / admin secret)
app.use('/gateway/x402', x402Routes);

// Telegram Bot Gateway (uses own auth — webhook secret / admin secret)
app.use('/gateway/telegram', telegramRoutes);

// Slack Bot Gateway (uses own auth — HMAC-SHA256 signature / admin secret)
app.use('/gateway/slack', slackRoutes);

// MS Teams Bot Gateway (uses own auth — JWT+JWKS / admin secret)
app.use('/gateway/teams', teamsRoutes);

// WhatsApp Bot Gateway (uses own auth — HMAC-SHA256 signature / admin secret)
app.use('/gateway/whatsapp', whatsappRoutes);

// AARTS Integration Gateway (uses own auth — Bearer token / admin secret)
app.use('/gateway/aarts', aartsRoutes);

// Error handling
app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Gateway error:', { error: err.message, path: req.path });
  res.status(500).json({
    success: false,
    error: { code: 'GATEWAY_ERROR', message: err.message },
  });
});

app.listen(PORT, (error?: Error) => {
  if (error) {
    logger.error(`Failed to start Gateway Service on port ${PORT}:`, error);
    process.exit(1);
  }
  logger.info(`DAT Gateway Service running on port ${PORT}`);
  logger.info(`MCP Endpoint: http://localhost:${PORT}/gateway/mcp`);
  logger.info(`A2A Endpoint: http://localhost:${PORT}/gateway/a2a`);
  logger.info(`Okta Endpoint: http://localhost:${PORT}/gateway/okta`);
  logger.info(`x402 Endpoint: http://localhost:${PORT}/gateway/x402`);
  logger.info(`Telegram Endpoint: http://localhost:${PORT}/gateway/telegram`);
  logger.info(`Slack Endpoint: http://localhost:${PORT}/gateway/slack`);
  logger.info(`x402 Payment Gate: ${process.env.X402_ENABLED === 'true' ? 'ENABLED' : 'DISABLED'}`);
  logger.info(`Telegram Bot: ${process.env.TELEGRAM_BOT_TOKEN ? 'CONFIGURED' : 'NOT CONFIGURED'}`);
  logger.info(`Slack Bot: ${process.env.SLACK_BOT_TOKEN ? 'CONFIGURED' : 'NOT CONFIGURED'}`);
  logger.info(`Teams Bot: ${process.env.TEAMS_APP_ID ? 'CONFIGURED' : 'NOT CONFIGURED'}`);
  logger.info(`WhatsApp Bot: ${process.env.WHATSAPP_ACCESS_TOKEN ? 'CONFIGURED' : 'NOT CONFIGURED'}`);
  logger.info(`SDK Auth Gateway: http://localhost:${PORT}/gateway/sdk`);
  logger.info(`Shadow Agent Discovery: ENABLED`);
  logger.info(`AARTS Integration: http://localhost:${PORT}/gateway/aarts`);
});

export default app;
