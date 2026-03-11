// ============================================================================
// Prometheus Metrics Middleware - Authorization Service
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

const authorizationDecisions = new client.Counter({
  name: 'dat_authorization_decisions_total',
  help: 'Total authorization decisions',
  labelNames: ['decision', 'action_type'],
  registers: [register],
});

const policyEvaluations = new client.Histogram({
  name: 'dat_policy_evaluation_duration_seconds',
  help: 'Duration of policy evaluations',
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [register],
});

// Gauges for dashboard panels
const authorizationsDenied = new client.Counter({
  name: 'dat_authorizations_denied_total',
  help: 'Total authorizations denied',
  registers: [register],
});

const killSwitchActive = new client.Gauge({
  name: 'dat_kill_switch_active',
  help: 'Number of active kill switches',
  registers: [register],
});

// Initialize kill switch to 0 (no active kill switches)
killSwitchActive.set(0);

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

export const metrics = { authorizationDecisions, policyEvaluations, authorizationsDenied, killSwitchActive };
export { register };
