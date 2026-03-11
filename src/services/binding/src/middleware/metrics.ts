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

const activeConnections = new client.Gauge({
  name: 'http_active_connections',
  help: 'Number of active HTTP connections',
  registers: [register],
});

// Service-specific metrics
const bindingsCreated = new client.Counter({
  name: 'dat_bindings_created_total',
  help: 'Total number of bindings created',
  registers: [register],
});

const sessionsCreated = new client.Counter({
  name: 'dat_sessions_created_total',
  help: 'Total number of sessions created',
  registers: [register],
});

const consentsGranted = new client.Counter({
  name: 'dat_consents_granted_total',
  help: 'Total number of consents granted',
  registers: [register],
});

const delegationsCreated = new client.Counter({
  name: 'dat_delegations_created_total',
  help: 'Total number of delegations created',
  registers: [register],
});

// Gauges for current counts
const activeBindingsGauge = new client.Gauge({
  name: 'dat_active_bindings_total',
  help: 'Current number of active bindings',
  registers: [register],
});

const activeSessionsGauge = new client.Gauge({
  name: 'dat_active_sessions_total',
  help: 'Current number of active sessions',
  registers: [register],
});

// Function to update gauges from database
let prismaClient: any = null;

export function setPrismaClient(prisma: any) {
  prismaClient = prisma;
}

async function updateGaugesFromDatabase() {
  if (!prismaClient) return;

  try {
    const [activeBindings, activeSessions] = await Promise.all([
      prismaClient.binding.count({ where: { status: 'active' } }),
      prismaClient.bindingSession.count({ where: { status: 'active' } }),
    ]);

    activeBindingsGauge.set(activeBindings);
    activeSessionsGauge.set(activeSessions);
  } catch (error) {
    console.error('Failed to update metrics from database:', error);
  }
}

// Update gauges every 30 seconds
setInterval(updateGaugesFromDatabase, 30000);
setTimeout(updateGaugesFromDatabase, 5000);

// Middleware to track request metrics
export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  // Skip metrics endpoint itself
  if (req.path === '/metrics') {
    return next();
  }

  activeConnections.inc();
  const start = process.hrtime();

  res.on('finish', () => {
    activeConnections.dec();
    const [seconds, nanoseconds] = process.hrtime(start);
    const duration = seconds + nanoseconds / 1e9;

    // Normalize route path (replace IDs with :id)
    const route = normalizeRoute(req.route?.path || req.path);

    httpRequestDuration.observe(
      { method: req.method, route, status_code: res.statusCode },
      duration
    );
    httpRequestTotal.inc({ method: req.method, route, status_code: res.statusCode });
  });

  next();
}

// Normalize route paths for better metric aggregation
function normalizeRoute(path: string): string {
  return path
    .replace(/\/did:dat:[^/]+/g, '/:did')
    .replace(/\/[a-f0-9-]{36}/g, '/:id')
    .replace(/\/[a-f0-9]{24,}/g, '/:id');
}

// Metrics endpoint handler
export async function metricsHandler(req: Request, res: Response) {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
}

// Export counters for use in routes
export const metrics = {
  bindingsCreated,
  sessionsCreated,
  consentsGranted,
  delegationsCreated,
  activeBindingsGauge,
  activeSessionsGauge,
};

export { register };
