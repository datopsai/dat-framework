// ============================================================================
// DAT GraphQL Service - Service Clients
// ============================================================================

import axios, { AxiosInstance } from 'axios';

// ============================================================================
// Configuration
// ============================================================================

const SERVICE_URLS = {
  identity: process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001',
  binding: process.env.BINDING_SERVICE_URL || 'http://localhost:3002',
  authorization: process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003',
  gateway: process.env.GATEWAY_SERVICE_URL || 'http://localhost:3004',
  monitoring: process.env.MONITORING_SERVICE_URL || 'http://localhost:3005',
  reputation: process.env.REPUTATION_SERVICE_URL || 'http://localhost:3006',
  verifier: process.env.VERIFIER_SERVICE_URL || 'http://localhost:3010',
  zk: process.env.ZK_SERVICE_URL || 'http://localhost:3011',
  tee: process.env.TEE_ATTESTATION_SERVICE_URL || 'http://localhost:3012',
  escrow: process.env.ESCROW_SERVICE_URL || 'http://localhost:3013',
};

const DEFAULT_TIMEOUT = 10000;

// ============================================================================
// Service Clients Interface
// ============================================================================

export interface ServiceClients {
  identity: AxiosInstance;
  binding: AxiosInstance;
  authorization: AxiosInstance;
  gateway: AxiosInstance;
  monitoring: AxiosInstance;
  reputation: AxiosInstance;
  verifier: AxiosInstance;
  zk: AxiosInstance;
  tee: AxiosInstance;
  escrow: AxiosInstance;
}

// ============================================================================
// Create Service Client
// ============================================================================

function createServiceClient(baseURL: string, serviceName: string): AxiosInstance {
  const defaultHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  // Include admin secret for internal service-to-service auth
  if (process.env.REPUTATION_ADMIN_SECRET) {
    defaultHeaders['X-Admin-Secret'] = process.env.REPUTATION_ADMIN_SECRET;
  }

  const client = axios.create({
    baseURL,
    timeout: DEFAULT_TIMEOUT,
    headers: defaultHeaders,
  });

  // Request interceptor for logging
  client.interceptors.request.use(
    (config) => {
      console.log(`[${serviceName}] ${config.method?.toUpperCase()} ${config.url}`);
      return config;
    },
    (error) => {
      console.error(`[${serviceName}] Request error:`, error.message);
      return Promise.reject(error);
    }
  );

  // Response interceptor for error handling
  client.interceptors.response.use(
    (response) => response,
    (error) => {
      if (error.response) {
        console.error(
          `[${serviceName}] Response error:`,
          error.response.status,
          error.response.data
        );
      } else if (error.request) {
        console.error(`[${serviceName}] No response received:`, error.message);
      } else {
        console.error(`[${serviceName}] Error:`, error.message);
      }
      return Promise.reject(error);
    }
  );

  return client;
}

// ============================================================================
// Create All Service Clients
// ============================================================================

export function createServiceClients(): ServiceClients {
  return {
    identity: createServiceClient(SERVICE_URLS.identity, 'Identity'),
    binding: createServiceClient(SERVICE_URLS.binding, 'Binding'),
    authorization: createServiceClient(SERVICE_URLS.authorization, 'Authorization'),
    gateway: createServiceClient(SERVICE_URLS.gateway, 'Gateway'),
    monitoring: createServiceClient(SERVICE_URLS.monitoring, 'Monitoring'),
    reputation: createServiceClient(SERVICE_URLS.reputation, 'Reputation'),
    verifier: createServiceClient(SERVICE_URLS.verifier, 'Verifier'),
    zk: createServiceClient(SERVICE_URLS.zk, 'ZK'),
    tee: createServiceClient(SERVICE_URLS.tee, 'TEE'),
    escrow: createServiceClient(SERVICE_URLS.escrow, 'Escrow'),
  };
}

// ============================================================================
// Add DAT Headers to Client
// ============================================================================

export function addDATHeaders(
  client: AxiosInstance,
  headers: {
    agentDid?: string;
    signature?: string;
    timestamp?: string;
    nonce?: string;
  }
): void {
  if (headers.agentDid) {
    client.defaults.headers.common['X-DAT-Agent-DID'] = headers.agentDid;
  }
  if (headers.signature) {
    client.defaults.headers.common['X-DAT-Signature'] = headers.signature;
  }
  if (headers.timestamp) {
    client.defaults.headers.common['X-DAT-Timestamp'] = headers.timestamp;
  }
  if (headers.nonce) {
    client.defaults.headers.common['X-DAT-Nonce'] = headers.nonce;
  }
}
