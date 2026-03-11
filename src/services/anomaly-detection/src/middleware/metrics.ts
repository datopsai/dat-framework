// ============================================================================
// Prometheus Metrics Middleware - Anomaly Detection Service
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import client from 'prom-client';

const register = new client.Registry();
client.collectDefaultMetrics({ register });

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.001, 0.005, 0.015, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 1, 2, 5],
  registers: [register],
});

const httpRequestTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const anomaliesDetected = new client.Counter({
  name: 'dat_anomalies_detected_total',
  help: 'Total anomalies detected',
  labelNames: ['anomaly_type', 'risk_level'],
  registers: [register],
});

const modelTrainingDuration = new client.Histogram({
  name: 'dat_model_training_duration_seconds',
  help: 'Duration of model training',
  buckets: [1, 5, 10, 30, 60, 120, 300],
  registers: [register],
});

const eventsBuffered = new client.Gauge({
  name: 'dat_events_buffered',
  help: 'Number of events in buffer',
  registers: [register],
});

export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/metrics') return next();

  const start = process.hrtime();
  res.on('finish', () => {
    const [seconds, nanoseconds] = process.hrtime(start);
    const duration = seconds + nanoseconds / 1e9;
    const route = req.route?.path || req.path;
    httpRequestDuration.observe({ method: req.method, route, status_code: res.statusCode }, duration);
    httpRequestTotal.inc({ method: req.method, route, status_code: res.statusCode });
  });
  next();
}

export async function metricsHandler(req: Request, res: Response) {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
}

export const metrics = { anomaliesDetected, modelTrainingDuration, eventsBuffered };
export { register };
