// ============================================================================
// DAT Authorization Service - Main Entry Point
// Policy Engine with OPA Integration
// ============================================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { createLogger, format, transports } from 'winston';
import RedisModule from 'ioredis';

import { authorizationRoutes } from './routes/authorization.js';
import { policyRoutes } from './routes/policies.js';
import { healthRoutes } from './routes/health.js';
import { metricsMiddleware, metricsHandler } from './middleware/metrics.js';

// ioredis ESM shim
const Redis = (RedisModule as any).default || RedisModule;

export const logger = createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: format.combine(format.timestamp(), format.json()),
  defaultMeta: { service: 'authorization-service' },
  transports: [new transports.Console({ format: format.combine(format.colorize(), format.simple()) })],
});

// Redis client for per-agent authorization counting (Phase 2: cross-reference monitoring)
export const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
redis.on('error', (err: Error) => logger.error('Redis error:', err));

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
const PORT = process.env.PORT || 3003;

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
app.use(express.json());
app.use(metricsMiddleware);

app.get('/metrics', metricsHandler);
app.use('/health', healthRoutes);
app.use('/api/v1/authorize', authorizationRoutes);
app.use('/api/v1/policies', policyRoutes);

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Error:', err);
  res.status(500).json({ success: false, error: { message: err.message } });
});

app.listen(PORT, (error?: Error) => {
  if (error) {
    logger.error(`Failed to start Authorization Service on port ${PORT}:`, error);
    process.exit(1);
  }
  logger.info(`DAT Authorization Service running on port ${PORT}`);
});

export default app;
