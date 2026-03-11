// ============================================================================
// Prometheus Metrics Middleware
// ============================================================================

import { Request, Response, NextFunction } from 'express';
import client from 'prom-client';

// Create a Registry
const register = new client.Registry();

// Add default metrics (CPU, memory, etc.)
client.collectDefaultMetrics({ register });

// Custom metrics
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

// Service-specific metrics
const eventsLogged = new client.Counter({
  name: 'dat_events_logged_total',
  help: 'Total number of events logged',
  labelNames: ['event_type'],
  registers: [register],
});

const alertsTriggered = new client.Counter({
  name: 'dat_alerts_triggered_total',
  help: 'Total number of alerts triggered',
  labelNames: ['severity'],
  registers: [register],
});

const riskAssessments = new client.Counter({
  name: 'dat_risk_assessments_total',
  help: 'Total number of risk assessments',
  labelNames: ['risk_level'],
  registers: [register],
});

// Middleware to track request metrics
export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/metrics') {
    return next();
  }

  const start = process.hrtime();

  res.on('finish', () => {
    const [seconds, nanoseconds] = process.hrtime(start);
    const duration = seconds + nanoseconds / 1e9;
    const route = req.route?.path || req.path;

    httpRequestDuration.observe(
      { method: req.method, route, status_code: res.statusCode },
      duration
    );
    httpRequestTotal.inc({ method: req.method, route, status_code: res.statusCode });
  });

  next();
}

// Metrics endpoint handler
export async function metricsHandler(req: Request, res: Response) {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
}

export const metrics = {
  eventsLogged,
  alertsTriggered,
  riskAssessments,
};

export { register };
