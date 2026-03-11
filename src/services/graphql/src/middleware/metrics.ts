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
const graphqlQueriesTotal = new client.Counter({
  name: 'dat_graphql_queries_total',
  help: 'Total number of GraphQL queries executed',
  registers: [register],
});

const graphqlMutationsTotal = new client.Counter({
  name: 'dat_graphql_mutations_total',
  help: 'Total number of GraphQL mutations executed',
  registers: [register],
});

const graphqlSubscriptionsTotal = new client.Counter({
  name: 'dat_graphql_subscriptions_total',
  help: 'Total number of GraphQL subscriptions created',
  registers: [register],
});

const graphqlErrorsTotal = new client.Counter({
  name: 'dat_graphql_errors_total',
  help: 'Total number of GraphQL errors',
  registers: [register],
});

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

// Export counters for use in resolvers
export const metrics = {
  graphqlQueriesTotal,
  graphqlMutationsTotal,
  graphqlSubscriptionsTotal,
  graphqlErrorsTotal,
};

export { register };
