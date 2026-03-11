// ============================================================================
// DAT Platform - Test Setup
// ============================================================================

import { beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

// Global test configuration
export const TEST_CONFIG = {
  // Service URLs for integration tests
  IDENTITY_SERVICE_URL: process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001',
  BINDING_SERVICE_URL: process.env.BINDING_SERVICE_URL || 'http://localhost:3002',
  AUTHORIZATION_SERVICE_URL: process.env.AUTHORIZATION_SERVICE_URL || 'http://localhost:3003',
  GATEWAY_SERVICE_URL: process.env.GATEWAY_SERVICE_URL || 'http://localhost:3004',
  MONITORING_SERVICE_URL: process.env.MONITORING_SERVICE_URL || 'http://localhost:3005',

  // Database URLs
  DATABASE_URL: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/dat_test',

  // Redis
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',

  // Test timeouts
  DEFAULT_TIMEOUT: 10000,
  INTEGRATION_TIMEOUT: 30000,
};

// Test agent credentials for testing
export const TEST_AGENT = {
  did: 'did:dat:testnet:agent_test_12345',
  name: 'Test Agent',
  // Test private key (DO NOT USE IN PRODUCTION)
  privateKey: new Uint8Array([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
  ]),
};

export const TEST_HUMAN = {
  did: 'did:dat:testnet:human_test_67890',
  name: 'Test Human',
};

export const TEST_ORGANIZATION = {
  did: 'did:dat:testnet:org_test_acme',
  name: 'Test Organization',
  contactEmail: 'test@example.com',
};

// Mock implementations
export const createMockRedis = () => ({
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue('OK'),
  del: vi.fn().mockResolvedValue(1),
  setex: vi.fn().mockResolvedValue('OK'),
  expire: vi.fn().mockResolvedValue(1),
  incr: vi.fn().mockResolvedValue(1),
  decr: vi.fn().mockResolvedValue(0),
  hget: vi.fn().mockResolvedValue(null),
  hset: vi.fn().mockResolvedValue(1),
  hgetall: vi.fn().mockResolvedValue({}),
  publish: vi.fn().mockResolvedValue(1),
  subscribe: vi.fn().mockResolvedValue(undefined),
  quit: vi.fn().mockResolvedValue('OK'),
});

export const createMockPrisma = () => ({
  agent: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  organization: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  binding: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  $connect: vi.fn().mockResolvedValue(undefined),
  $disconnect: vi.fn().mockResolvedValue(undefined),
  $transaction: vi.fn((fn) => fn(this)),
});

// Vitest global imports
import { vi } from 'vitest';

// Global setup
beforeAll(async () => {
  // Set test environment
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'error';
});

afterAll(async () => {
  // Cleanup
});

beforeEach(() => {
  // Reset mocks before each test
  vi.clearAllMocks();
});

afterEach(() => {
  // Cleanup after each test
});
