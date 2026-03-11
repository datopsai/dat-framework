// ============================================================================
// DAT Anomaly Detection Service - Main Entry Point
// ML-powered behavioral anomaly detection for AI agents
// ============================================================================

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import Redis from 'ioredis';
import { createLogger, format, transports } from 'winston';
import { z } from 'zod';
import {
  AnomalyDetectionPipeline,
  AgentEvent,
  AnomalyDetectionResult,
} from './pipelines/anomalyPipeline';
import {
  HumanAIClassifier,
  ActivityEvent,
  ClassificationResult,
} from './models/humanAIClassifier';
import { metricsMiddleware, metricsHandler } from './middleware/metrics';

// ============================================================================
// Configuration
// ============================================================================

const PORT = parseInt(process.env.PORT || '3008', 10);
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const MONITORING_SERVICE_URL =
  process.env.MONITORING_SERVICE_URL || 'http://localhost:3005';

// Auto-training configuration
const AUTO_TRAIN_ENABLED = process.env.AUTO_TRAIN_ENABLED !== 'false';
const AUTO_TRAIN_MIN_EVENTS = parseInt(process.env.AUTO_TRAIN_MIN_EVENTS || '100', 10);
const AUTO_TRAIN_CHECK_INTERVAL = parseInt(process.env.AUTO_TRAIN_CHECK_INTERVAL || '300000', 10); // 5 minutes
const AUTO_RETRAIN_INTERVAL = parseInt(process.env.AUTO_RETRAIN_INTERVAL || '86400000', 10); // 24 hours
const EVENTS_BUFFER_KEY = 'dat:anomaly:events_buffer';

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
  defaultMeta: { service: 'anomaly-detection' },
  transports: [
    new transports.Console({
      format: format.combine(format.colorize(), format.simple()),
    }),
  ],
});

// ============================================================================
// Redis Client
// ============================================================================

const redis = new Redis(REDIS_URL, {
  retryStrategy: (times) => {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
  maxRetriesPerRequest: 3,
});

redis.on('connect', () => logger.info('Connected to Redis'));
redis.on('error', (err) => logger.error('Redis connection error', { error: err }));

// ============================================================================
// Anomaly Detection Pipeline
// ============================================================================

const pipeline = new AnomalyDetectionPipeline(redis, {
  isolationForestWeight: 0.4,
  autoencoderWeight: 0.35,
  lstmWeight: 0.25,
  retrainInterval: 24,
});

// ============================================================================
// Human vs AI Classifier
// ============================================================================

const humanAIClassifier = new HumanAIClassifier({
  humanThreshold: 0.6,
  aiThreshold: 0.4,
});

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy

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
app.use(express.json({ limit: '10mb' }));
app.use(metricsMiddleware);

// Prometheus metrics endpoint
app.get('/metrics', metricsHandler);

// Request logging middleware
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('Request processed', {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration: Date.now() - start,
    });
  });
  next();
});

// ============================================================================
// Validation Schemas
// ============================================================================

const AgentEventSchema = z.object({
  eventId: z.string(),
  agentDid: z.string().startsWith('did:dat:'),
  timestamp: z.string().or(z.date()).transform((val) => new Date(val)),
  actionType: z.string(),
  actionName: z.string(),
  target: z.string().optional(),
  responseTime: z.number().optional(),
  status: z.enum(['success', 'failure', 'blocked']),
  amount: z.number().optional(),
  ipAddress: z.string().optional(),
  geolocation: z
    .object({
      latitude: z.number(),
      longitude: z.number(),
      country: z.string().optional(),
    })
    .optional(),
});

const DetectAnomaliesSchema = z.object({
  agentDid: z.string().startsWith('did:dat:'),
  events: z.array(AgentEventSchema).min(1),
});

const TrainModelSchema = z.object({
  events: z.array(AgentEventSchema).min(100),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /health
 * Health check endpoint
 */
app.get('/health', async (req: Request, res: Response) => {
  const bufferedEvents = await getBufferedEventsCount();
  res.json({
    status: 'healthy',
    service: 'anomaly-detection',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    modelTrained: pipeline.isModelTrained(),
    lastTrainedAt: pipeline.getLastTrainedAt()?.toISOString() || null,
    autoTraining: {
      enabled: AUTO_TRAIN_ENABLED,
      isTraining: isTraining,
      bufferedEvents: bufferedEvents,
      minEventsRequired: AUTO_TRAIN_MIN_EVENTS,
      readyToTrain: bufferedEvents >= AUTO_TRAIN_MIN_EVENTS,
    },
  });
});

/**
 * GET /api/v1/status
 * Get pipeline status
 */
app.get('/api/v1/status', async (req: Request, res: Response) => {
  const bufferedEvents = await getBufferedEventsCount();
  res.json({
    modelTrained: pipeline.isModelTrained(),
    lastTrainedAt: pipeline.getLastTrainedAt()?.toISOString() || null,
    config: {
      isolationForestWeight: 0.4,
      autoencoderWeight: 0.35,
      lstmWeight: 0.25,
    },
    autoTraining: {
      enabled: AUTO_TRAIN_ENABLED,
      isTraining: isTraining,
      bufferedEvents: bufferedEvents,
      minEventsRequired: AUTO_TRAIN_MIN_EVENTS,
      checkIntervalMs: AUTO_TRAIN_CHECK_INTERVAL,
      retrainIntervalMs: AUTO_RETRAIN_INTERVAL,
    },
  });
});

/**
 * POST /api/v1/detect
 * Detect anomalies in agent behavior
 */
app.post('/api/v1/detect', async (req: Request, res: Response) => {
  try {
    const parsed = DetectAnomaliesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body',
        details: (parsed as any).error?.issues,
      });
    }

    const { agentDid, events } = parsed.data;

    logger.info('Detecting anomalies', {
      agentDid,
      eventCount: events.length,
    });

    // Load autotune overrides before detection
    await pipeline.loadOverrideConfig();

    const result = await pipeline.detectAnomalies(agentDid, events as AgentEvent[]);

    // Cache result for quick lookups
    await cacheResult(agentDid, result);

    // Log if high risk
    if (result.riskLevel === 'high' || result.riskLevel === 'critical') {
      logger.warn('High-risk anomaly detected', {
        agentDid,
        riskLevel: result.riskLevel,
        overallScore: result.overallScore,
        anomalyCount: result.anomalies.length,
      });
    }

    res.json({ result });
  } catch (error) {
    logger.error('Error detecting anomalies', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to detect anomalies',
    });
  }
});

/**
 * GET /api/v1/detect/:agentDid
 * Get latest anomaly detection result for an agent
 */
app.get('/api/v1/detect/:agentDid', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;

    const cached = await redis.get(`dat:anomaly:result:${agentDid}`);
    if (!cached) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No recent anomaly detection result for this agent',
      });
    }

    const result = JSON.parse(cached) as AnomalyDetectionResult;
    res.json({ result });
  } catch (error) {
    logger.error('Error getting anomaly result', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get anomaly result',
    });
  }
});

/**
 * POST /api/v1/train
 * Train the anomaly detection models
 */
app.post('/api/v1/train', async (req: Request, res: Response) => {
  try {
    const parsed = TrainModelSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Invalid request body - need at least 100 events',
        details: (parsed as any).error?.issues,
      });
    }

    const { events } = parsed.data;

    logger.info('Starting model training', { eventCount: events.length });

    // Train asynchronously
    pipeline.train(events as AgentEvent[]).catch((err) => {
      logger.error('Training failed', { error: err });
    });

    res.json({
      status: 'training_started',
      eventCount: events.length,
      message: 'Model training started in background',
    });
  } catch (error) {
    logger.error('Error starting training', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to start training',
    });
  }
});

/**
 * POST /api/v1/train/auto
 * Manually trigger auto-training check
 * Pass force=true to retrain even if model is already trained
 */
app.post('/api/v1/train/auto', async (req: Request, res: Response) => {
  try {
    if (isTraining) {
      return res.json({
        status: 'already_training',
        message: 'Training is already in progress',
      });
    }

    const force = req.body.force === true;
    const bufferedCount = await getBufferedEventsCount();

    if (bufferedCount < AUTO_TRAIN_MIN_EVENTS) {
      return res.json({
        status: 'insufficient_events',
        bufferedEvents: bufferedCount,
        minRequired: AUTO_TRAIN_MIN_EVENTS,
        message: `Need at least ${AUTO_TRAIN_MIN_EVENTS} events to train. Currently have ${bufferedCount}.`,
      });
    }

    // Trigger training in background (with force option)
    forceTrainWithEvents(force);

    res.json({
      status: 'training_triggered',
      bufferedEvents: bufferedCount,
      message: force ? 'Force retraining has been triggered' : 'Auto-training has been triggered',
    });
  } catch (error) {
    logger.error('Error triggering auto-training', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to trigger auto-training',
    });
  }
});

/**
 * POST /api/v1/generate-sample-events
 * Generate sample events for training (development only)
 */
app.post('/api/v1/generate-sample-events', async (req: Request, res: Response) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Sample event generation is disabled in production',
    });
  }

  try {
    const count = Math.min(parseInt(req.body.count || '200', 10), 1000);
    const agentDids = req.body.agentDids || [
      'did:dat:agent:sample-1',
      'did:dat:agent:sample-2',
      'did:dat:agent:sample-3',
    ];

    const actionTypes = ['api_call', 'data_access', 'transaction', 'auth', 'message'];
    const actionNames = ['read', 'write', 'execute', 'query', 'submit', 'verify', 'transfer'];
    const statuses: Array<'success' | 'failure' | 'blocked'> = ['success', 'success', 'success', 'failure', 'blocked'];

    const events: AgentEvent[] = [];
    const now = Date.now();

    for (let i = 0; i < count; i++) {
      const timestamp = new Date(now - Math.random() * 86400000 * 7); // Last 7 days
      events.push({
        eventId: `sample-${Date.now()}-${i}`,
        agentDid: agentDids[Math.floor(Math.random() * agentDids.length)],
        timestamp,
        actionType: actionTypes[Math.floor(Math.random() * actionTypes.length)],
        actionName: actionNames[Math.floor(Math.random() * actionNames.length)],
        target: `resource-${Math.floor(Math.random() * 20)}`,
        responseTime: Math.floor(Math.random() * 500) + 50,
        status: statuses[Math.floor(Math.random() * statuses.length)],
        amount: Math.random() > 0.7 ? Math.floor(Math.random() * 1000) : undefined,
        ipAddress: `192.168.1.${Math.floor(Math.random() * 255)}`,
      });
    }

    // Buffer the events
    await bufferEventsForTraining(events);

    const totalBuffered = await getBufferedEventsCount();

    res.json({
      status: 'success',
      generated: count,
      totalBuffered,
      readyToTrain: totalBuffered >= AUTO_TRAIN_MIN_EVENTS,
      message: totalBuffered >= AUTO_TRAIN_MIN_EVENTS
        ? 'Enough events collected. Auto-training will run on next check or call POST /api/v1/train/auto'
        : `Need ${AUTO_TRAIN_MIN_EVENTS - totalBuffered} more events for training`,
    });
  } catch (error) {
    logger.error('Error generating sample events', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to generate sample events',
    });
  }
});

/**
 * POST /api/v1/evaluate
 * Quick risk evaluation without full anomaly detection
 */
app.post('/api/v1/evaluate', async (req: Request, res: Response) => {
  try {
    const { agentDid, actionType, actionName, amount } = req.body;

    if (!agentDid || !actionType || !actionName) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Missing required fields: agentDid, actionType, actionName',
      });
    }

    // Check cached result first
    const cached = await redis.get(`dat:anomaly:result:${agentDid}`);
    if (cached) {
      const result = JSON.parse(cached) as AnomalyDetectionResult;

      // Adjust recommendation based on action
      let recommendation = result.recommendation;
      if (amount && amount > 10000 && result.riskLevel !== 'low') {
        recommendation = 'stepup';
      }

      return res.json({
        agentDid,
        riskLevel: result.riskLevel,
        recommendation,
        basedOn: 'cached_analysis',
        cacheAge: Date.now() - new Date(result.timestamp).getTime(),
      });
    }

    // No cached result - return default with monitoring suggestion
    res.json({
      agentDid,
      riskLevel: 'low',
      recommendation: 'monitor',
      basedOn: 'no_history',
      message: 'No behavioral history - recommend monitoring',
    });
  } catch (error) {
    logger.error('Error evaluating risk', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to evaluate risk',
    });
  }
});

// ============================================================================
// Human vs AI Classification Endpoints
// ============================================================================

/**
 * POST /api/v1/classify
 * Classify whether activity is from a human or AI
 */
app.post('/api/v1/classify', async (req: Request, res: Response) => {
  try {
    const { events, entityId } = req.body;

    if (!Array.isArray(events) || events.length < 5) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'At least 5 events are required for classification',
      });
    }

    // Transform events to ActivityEvent format
    const activityEvents: ActivityEvent[] = events.map((e: any) => ({
      eventId: e.eventId || e.id || `evt-${Date.now()}`,
      timestamp: new Date(e.timestamp),
      actionType: e.actionType || 'unknown',
      actionName: e.actionName || e.action || 'unknown',
      target: e.target,
      status: e.status || 'success',
      responseTime: e.responseTime,
      inputLength: e.inputLength,
      inputDuration: e.inputDuration,
      hasTypo: e.hasTypo,
      metadata: e.metadata,
    }));

    logger.info('Classifying activity', {
      entityId,
      eventCount: activityEvents.length,
    });

    const result = humanAIClassifier.classify(activityEvents);

    // Cache result
    if (entityId) {
      await redis.setex(
        `dat:classify:${entityId}`,
        3600, // 1 hour TTL
        JSON.stringify(result)
      );
    }

    res.json({
      entityId,
      result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('Error classifying activity', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to classify activity',
    });
  }
});

/**
 * GET /api/v1/classify/:entityId
 * Get cached classification result for an entity
 */
app.get('/api/v1/classify/:entityId', async (req: Request, res: Response) => {
  try {
    const { entityId } = req.params;

    const cached = await redis.get(`dat:classify:${entityId}`);
    if (!cached) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'No classification result found for this entity',
      });
    }

    const result = JSON.parse(cached) as ClassificationResult;
    res.json({
      entityId,
      result,
    });
  } catch (error) {
    logger.error('Error getting classification', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get classification',
    });
  }
});

/**
 * POST /api/v1/classify/batch
 * Classify multiple entities in batch
 */
app.post('/api/v1/classify/batch', async (req: Request, res: Response) => {
  try {
    const { entities } = req.body;

    if (!Array.isArray(entities) || entities.length === 0) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Entities array is required',
      });
    }

    const results: Array<{
      entityId: string;
      result: ClassificationResult | null;
      error?: string;
    }> = [];

    for (const entity of entities) {
      try {
        if (!entity.events || entity.events.length < 5) {
          results.push({
            entityId: entity.entityId,
            result: null,
            error: 'Insufficient events (minimum 5 required)',
          });
          continue;
        }

        const activityEvents: ActivityEvent[] = entity.events.map((e: any) => ({
          eventId: e.eventId || e.id || `evt-${Date.now()}`,
          timestamp: new Date(e.timestamp),
          actionType: e.actionType || 'unknown',
          actionName: e.actionName || e.action || 'unknown',
          target: e.target,
          status: e.status || 'success',
          responseTime: e.responseTime,
          inputLength: e.inputLength,
          inputDuration: e.inputDuration,
          hasTypo: e.hasTypo,
        }));

        const result = humanAIClassifier.classify(activityEvents);
        results.push({
          entityId: entity.entityId,
          result,
        });

        // Cache result
        if (entity.entityId) {
          await redis.setex(
            `dat:classify:${entity.entityId}`,
            3600,
            JSON.stringify(result)
          );
        }
      } catch (err) {
        results.push({
          entityId: entity.entityId,
          result: null,
          error: 'Classification failed',
        });
      }
    }

    res.json({
      processed: entities.length,
      results,
    });
  } catch (error) {
    logger.error('Error in batch classification', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to process batch classification',
    });
  }
});

// ============================================================================
// Anomaly History Endpoints
// ============================================================================

/**
 * GET /api/v1/agents/:agentDid/history
 * Get anomaly detection history for an agent
 */
app.get('/api/v1/agents/:agentDid/history', async (req: Request, res: Response) => {
  try {
    const { agentDid } = req.params;
    const limit = parseInt(req.query.limit as string) || 50;

    const historyKey = `dat:anomaly:history:${agentDid}`;
    const history = await redis.lrange(historyKey, 0, limit - 1);

    const results = history.map((item) => JSON.parse(item));

    res.json({
      agentDid,
      results,
      count: results.length,
    });
  } catch (error) {
    logger.error('Error getting history', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get history',
    });
  }
});

/**
 * GET /api/v1/alerts
 * Get recent high-risk alerts
 */
app.get('/api/v1/alerts', async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 100;

    const alertKeys = await redis.keys('dat:anomaly:alert:*');
    const alerts: AnomalyDetectionResult[] = [];

    for (const key of alertKeys.slice(0, limit)) {
      const alert = await redis.get(key);
      if (alert) {
        alerts.push(JSON.parse(alert));
      }
    }

    // Sort by timestamp descending
    alerts.sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );

    res.json({
      alerts,
      count: alerts.length,
    });
  } catch (error) {
    logger.error('Error getting alerts', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get alerts',
    });
  }
});

/**
 * GET /api/v1/anomaly/config
 * Get current pipeline configuration with autotune overrides
 */
app.get('/api/v1/anomaly/config', async (req: Request, res: Response) => {
  try {
    await pipeline.loadOverrideConfig();
    const config = pipeline.getActiveConfig();
    res.json({ config });
  } catch (error) {
    logger.error('Error getting anomaly config', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get anomaly config',
    });
  }
});

/**
 * GET /api/v1/anomaly/metrics
 * Get proxy metrics for autotune evaluation
 */
app.get('/api/v1/anomaly/metrics', async (req: Request, res: Response) => {
  try {
    const metrics = await pipeline.getProxyMetrics();
    res.json({ metrics });
  } catch (error) {
    logger.error('Error getting anomaly metrics', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to get anomaly metrics',
    });
  }
});

/**
 * POST /api/v1/webhook/events
 * Receive events from monitoring service
 */
app.post('/api/v1/webhook/events', async (req: Request, res: Response) => {
  try {
    const { events } = req.body;

    if (!Array.isArray(events) || events.length === 0) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Events array is required',
      });
    }

    // Group events by agent
    const eventsByAgent = new Map<string, AgentEvent[]>();
    const allValidEvents: AgentEvent[] = [];
    for (const event of events) {
      const parsed = AgentEventSchema.safeParse(event);
      if (parsed.success) {
        const agentDid = parsed.data.agentDid;
        if (!eventsByAgent.has(agentDid)) {
          eventsByAgent.set(agentDid, []);
        }
        eventsByAgent.get(agentDid)!.push(parsed.data as AgentEvent);
        allValidEvents.push(parsed.data as AgentEvent);
      }
    }

    // Buffer events for auto-training
    if (allValidEvents.length > 0) {
      await bufferEventsForTraining(allValidEvents);
      // Eagerly check if auto-train threshold reached (non-blocking)
      checkAndAutoTrain().catch(() => {});
    }

    // Load autotune overrides before detection
    await pipeline.loadOverrideConfig();

    // Process each agent's events
    const results: AnomalyDetectionResult[] = [];
    for (const [agentDid, agentEvents] of eventsByAgent) {
      const result = await pipeline.detectAnomalies(agentDid, agentEvents as AgentEvent[]);
      await cacheResult(agentDid, result);
      results.push(result);

      // Store high-risk alerts
      if (result.riskLevel === 'high' || result.riskLevel === 'critical') {
        await redis.setex(
          `dat:anomaly:alert:${agentDid}:${Date.now()}`,
          86400 * 7, // 7 days TTL
          JSON.stringify(result)
        );
      }
    }

    res.json({
      processed: events.length,
      agents: eventsByAgent.size,
      results: results.map((r) => ({
        agentDid: r.agentDid,
        riskLevel: r.riskLevel,
        recommendation: r.recommendation,
      })),
    });
  } catch (error) {
    logger.error('Error processing webhook events', { error });
    res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to process events',
    });
  }
});

// ============================================================================
// Helper Functions
// ============================================================================

async function cacheResult(
  agentDid: string,
  result: AnomalyDetectionResult
): Promise<void> {
  // Cache latest result
  await redis.setex(
    `dat:anomaly:result:${agentDid}`,
    3600, // 1 hour TTL
    JSON.stringify(result)
  );

  // Add to history
  const historyKey = `dat:anomaly:history:${agentDid}`;
  await redis.lpush(historyKey, JSON.stringify(result));
  await redis.ltrim(historyKey, 0, 99); // Keep last 100
  await redis.expire(historyKey, 86400 * 30); // 30 days TTL
}

// ============================================================================
// Auto-Training System
// ============================================================================

let autoTrainInterval: NodeJS.Timeout | null = null;
let isTraining = false;
let lastAutoTrainedAt: Date | null = null;

/**
 * Add events to the training buffer
 */
async function bufferEventsForTraining(events: AgentEvent[]): Promise<void> {
  if (events.length === 0) return;

  const serialized = events.map(e => JSON.stringify(e));
  await redis.rpush(EVENTS_BUFFER_KEY, ...serialized);

  // Keep only last 10000 events to prevent memory issues
  await redis.ltrim(EVENTS_BUFFER_KEY, -10000, -1);

  logger.debug('Buffered events for training', { count: events.length });
}

/**
 * Get buffered events count
 */
async function getBufferedEventsCount(): Promise<number> {
  return await redis.llen(EVENTS_BUFFER_KEY);
}

/**
 * Get buffered events for training
 */
async function getBufferedEvents(): Promise<AgentEvent[]> {
  const raw = await redis.lrange(EVENTS_BUFFER_KEY, 0, -1);
  return raw.map(r => JSON.parse(r));
}

/**
 * Fetch recent events from monitoring service
 */
async function fetchEventsFromMonitoring(): Promise<AgentEvent[]> {
  try {
    const response = await fetch(`${MONITORING_SERVICE_URL}/api/v1/events?limit=1000`, {
      headers: {
        ...(process.env.REPUTATION_ADMIN_SECRET ? { 'X-Admin-Secret': process.env.REPUTATION_ADMIN_SECRET } : {}),
      },
    });
    if (!response.ok) {
      logger.warn('Failed to fetch events from monitoring service', { status: response.status });
      return [];
    }

    const data = await response.json() as { events?: any[] };
    if (data.events && Array.isArray(data.events)) {
      // Transform monitoring events to anomaly detection format
      return data.events.map((e: any) => ({
        eventId: e.id || e.eventId,
        agentDid: e.agentDid,
        timestamp: new Date(e.timestamp),
        actionType: e.actionType || e.type || 'unknown',
        actionName: e.actionName || e.action || 'unknown',
        target: e.target,
        responseTime: e.responseTime || e.duration,
        status: e.status || 'success',
        amount: e.amount,
        ipAddress: e.ipAddress,
        geolocation: e.geolocation,
      }));
    }
    return [];
  } catch (error) {
    logger.warn('Error fetching events from monitoring service', { error });
    return [];
  }
}

/**
 * Check if auto-training should run and execute if needed
 */
async function checkAndAutoTrain(): Promise<void> {
  if (!AUTO_TRAIN_ENABLED || isTraining) return;

  try {
    const modelTrained = pipeline.isModelTrained();
    const bufferedCount = await getBufferedEventsCount();

    // Check if we need to train
    let shouldTrain = false;
    let reason = '';

    if (!modelTrained && bufferedCount >= AUTO_TRAIN_MIN_EVENTS) {
      shouldTrain = true;
      reason = 'Initial training - enough events collected';
    } else if (modelTrained && bufferedCount >= AUTO_TRAIN_MIN_EVENTS) {
      // Use lastAutoTrainedAt (not pipeline.getLastTrainedAt) so manual clicks don't reset the clock
      if (!lastAutoTrainedAt) {
        shouldTrain = true;
        reason = 'First auto-retrain after manual training';
      } else {
        const timeSinceLastAutoTrain = Date.now() - lastAutoTrainedAt.getTime();
        if (timeSinceLastAutoTrain >= AUTO_RETRAIN_INTERVAL) {
          shouldTrain = true;
          reason = 'Periodic retraining';
        }
      }
    }

    if (!shouldTrain) {
      logger.debug('Auto-train check: not needed', {
        modelTrained,
        bufferedCount,
        timeSinceLastAutoTrain: lastAutoTrainedAt
          ? Math.round((Date.now() - lastAutoTrainedAt.getTime()) / 60000) + 'm'
          : 'never',
      });
    }

    if (shouldTrain) {
      logger.info('Auto-training triggered', { reason, bufferedCount });
      isTraining = true;

      // Get events from buffer
      let events = await getBufferedEvents();

      // If not enough events in buffer, try fetching from monitoring service
      if (events.length < AUTO_TRAIN_MIN_EVENTS) {
        logger.info('Fetching additional events from monitoring service');
        const monitoringEvents = await fetchEventsFromMonitoring();
        events = [...events, ...monitoringEvents];

        // Buffer the fetched events for future use
        if (monitoringEvents.length > 0) {
          await bufferEventsForTraining(monitoringEvents);
        }
      }

      if (events.length >= AUTO_TRAIN_MIN_EVENTS) {
        await pipeline.train(events);
        lastAutoTrainedAt = new Date();
        logger.info('Auto-training completed successfully', { eventCount: events.length });
      } else {
        logger.info('Not enough events for training', {
          available: events.length,
          required: AUTO_TRAIN_MIN_EVENTS
        });
      }

      isTraining = false;
    }
  } catch (error) {
    logger.error('Auto-training failed', { error });
    isTraining = false;
  }
}

/**
 * Force training with buffered events (used for manual retrain from dashboard)
 */
async function forceTrainWithEvents(force: boolean = false): Promise<void> {
  if (isTraining) return;

  try {
    const bufferedCount = await getBufferedEventsCount();

    // Only proceed if we have enough events or force is true
    if (bufferedCount < AUTO_TRAIN_MIN_EVENTS) {
      logger.info('Not enough events for training', { bufferedCount, required: AUTO_TRAIN_MIN_EVENTS });
      return;
    }

    const modelTrained = pipeline.isModelTrained();

    // If force is false and model is already trained, use checkAndAutoTrain logic
    if (!force && modelTrained) {
      await checkAndAutoTrain();
      return;
    }

    logger.info('Force training triggered', { force, bufferedCount });
    isTraining = true;

    // Get events from buffer
    let events = await getBufferedEvents();

    // If not enough events in buffer, try fetching from monitoring service
    if (events.length < AUTO_TRAIN_MIN_EVENTS) {
      logger.info('Fetching additional events from monitoring service');
      const monitoringEvents = await fetchEventsFromMonitoring();
      events = [...events, ...monitoringEvents];

      // Buffer the fetched events for future use
      if (monitoringEvents.length > 0) {
        await bufferEventsForTraining(monitoringEvents);
      }
    }

    if (events.length >= AUTO_TRAIN_MIN_EVENTS) {
      await pipeline.train(events);
      logger.info('Force training completed successfully', { eventCount: events.length });
    } else {
      logger.info('Not enough events for training', {
        available: events.length,
        required: AUTO_TRAIN_MIN_EVENTS
      });
    }

    isTraining = false;
  } catch (error) {
    logger.error('Force training failed', { error });
    isTraining = false;
  }
}

/**
 * Start the auto-training scheduler
 */
function startAutoTrainScheduler(): void {
  if (!AUTO_TRAIN_ENABLED) {
    logger.info('Auto-training is disabled');
    return;
  }

  logger.info('Starting auto-training scheduler', {
    checkInterval: AUTO_TRAIN_CHECK_INTERVAL,
    minEvents: AUTO_TRAIN_MIN_EVENTS,
    retrainInterval: AUTO_RETRAIN_INTERVAL,
  });

  // Run initial check after 30 seconds
  setTimeout(() => {
    checkAndAutoTrain();
  }, 30000);

  // Schedule periodic checks
  autoTrainInterval = setInterval(() => {
    checkAndAutoTrain();
  }, AUTO_TRAIN_CHECK_INTERVAL);
}

/**
 * Stop the auto-training scheduler
 */
function stopAutoTrainScheduler(): void {
  if (autoTrainInterval) {
    clearInterval(autoTrainInterval);
    autoTrainInterval = null;
  }
}

// ============================================================================
// Error Handling
// ============================================================================

app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  logger.error('Unhandled error', { error: err });
  res.status(500).json({
    error: 'Internal Server Error',
    message: 'An unexpected error occurred',
  });
});

// ============================================================================
// Startup
// ============================================================================

async function start(): Promise<void> {
  try {
    // Try to load existing models
    const modelsLoaded = await pipeline.loadModels();
    if (modelsLoaded) {
      logger.info('Loaded existing ML models from cache');
    } else {
      logger.info('No existing models found - will auto-train when enough events collected');
    }

    // Start auto-training scheduler
    startAutoTrainScheduler();

    app.listen(PORT, (error?: Error) => {
      if (error) {
        logger.error(`Failed to start Anomaly Detection Service on port ${PORT}:`, error);
        process.exit(1);
      }
      logger.info(`Anomaly Detection Service running on port ${PORT}`, {
        autoTrainEnabled: AUTO_TRAIN_ENABLED,
        minEventsForTraining: AUTO_TRAIN_MIN_EVENTS,
      });
    });
  } catch (error) {
    logger.error('Failed to start service', { error });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, shutting down...');
  stopAutoTrainScheduler();
  await redis.quit();
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('Received SIGINT, shutting down...');
  stopAutoTrainScheduler();
  await redis.quit();
  process.exit(0);
});

start();
