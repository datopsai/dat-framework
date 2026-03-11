import { Request, Response, NextFunction } from 'express';
import client from 'prom-client';

// Create a Registry
const register = new client.Registry();

// Add default metrics
client.collectDefaultMetrics({ register });

// HTTP request duration histogram
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

// HTTP request counter
const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

// ZK-specific metrics
const zkProofsGeneratedTotal = new client.Counter({
  name: 'dat_zk_proofs_generated_total',
  help: 'Total number of ZK proofs generated',
  labelNames: ['circuit_id', 'status'],
  registers: [register],
});

const zkProofsVerifiedTotal = new client.Counter({
  name: 'dat_zk_proofs_verified_total',
  help: 'Total number of ZK proofs verified',
  labelNames: ['circuit_id', 'result'],
  registers: [register],
});

const zkCredentialsIssuedTotal = new client.Counter({
  name: 'dat_zk_credentials_issued_total',
  help: 'Total number of ZK credentials issued',
  labelNames: ['credential_type', 'status'],
  registers: [register],
});

const zkProofGenerationDuration = new client.Histogram({
  name: 'dat_zk_proof_generation_duration_seconds',
  help: 'Duration of ZK proof generation in seconds',
  labelNames: ['circuit_id'],
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [register],
});

export function metricsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const duration = Number(process.hrtime.bigint() - start) / 1e9;
    const route = req.route?.path || req.path;
    const labels = {
      method: req.method,
      route,
      status_code: res.statusCode.toString(),
    };

    httpRequestDuration.observe(labels, duration);
    httpRequestsTotal.inc(labels);
  });

  next();
}

export {
  register,
  zkProofsGeneratedTotal,
  zkProofsVerifiedTotal,
  zkCredentialsIssuedTotal,
  zkProofGenerationDuration,
};
