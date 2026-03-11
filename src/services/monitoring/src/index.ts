// ============================================================================
// DAT Monitoring Service - Main Entry Point
// Event Logging, Anomaly Detection, Behavioral Analysis
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { createLogger, format, transports } from 'winston';

import { eventRoutes } from './routes/events.js';
import { riskRoutes } from './routes/risk.js';
import { reputationRoutes } from './routes/reputation.js';
import { alertRoutes } from './routes/alerts.js';
import { healthRoutes } from './routes/health.js';
import { usageRoutes } from './routes/usage.js';
import { metricsMiddleware, metricsHandler } from './middleware/metrics.js';

export const logger = createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: format.combine(format.timestamp(), format.json()),
  defaultMeta: { service: 'monitoring-service' },
  transports: [new transports.Console({ format: format.combine(format.colorize(), format.simple()) })],
});

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = process.env.PORT || 3005;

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
app.use(express.json({ limit: '10mb' }));
app.use(metricsMiddleware);

app.get('/metrics', metricsHandler);
app.use('/health', healthRoutes);
app.use('/api/v1/events', eventRoutes);
app.use('/api/v1/risk', riskRoutes);
app.use('/api/v1/reputation', reputationRoutes);
app.use('/api/v1/alerts', alertRoutes);
app.use('/api/v1/usage', usageRoutes);

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Error:', err);
  res.status(500).json({ success: false, error: { message: err.message } });
});

app.listen(PORT, (error?: Error) => {
  if (error) {
    logger.error(`Failed to start Monitoring Service on port ${PORT}:`, error);
    process.exit(1);
  }
  logger.info(`DAT Monitoring Service running on port ${PORT}`);
});

export default app;
