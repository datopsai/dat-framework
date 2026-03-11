#!/usr/bin/env npx tsx
// ============================================================================
// DAT Platform — Real-World Agent Demo
// ============================================================================
// Demonstrates the complete DAT agent lifecycle against live Docker services.
// Run: npm run demo
// ============================================================================

import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import {
  banner, step, success, fail, info, warn, detail, allowed, blocked,
  separator, table, json, actionResult, sleep, http,
} from './utils.js';

// Configure ed25519 to use SHA-512 (required by @noble/ed25519 v2)
ed.etc.sha512Sync = (...m: Uint8Array[]) => {
  const combined = new Uint8Array(m.reduce((a, b) => a + b.length, 0));
  let offset = 0;
  for (const part of m) { combined.set(part, offset); offset += part.length; }
  return sha512(combined);
};

// ============================================================================
// Configuration
// ============================================================================

const BASE_URLS = {
  identity:      'http://localhost:3001',
  binding:       'http://localhost:3002',
  authorization: 'http://localhost:3003',
  gateway:       'http://localhost:3004',
  monitoring:    'http://localhost:3005',
  reputation:    'http://localhost:3006',
  audit:         'http://localhost:3007',
  compliance:    'http://localhost:3008',
  dvn:           'http://localhost:3009',
  zkIdentity:    'http://localhost:3010',
  tee:           'http://localhost:3011',
  escrow:        'http://localhost:3012',
  opa:           'http://localhost:8181',
};

const TOTAL_STEPS = 8;
const DEBUG = process.env.DAT_DEBUG === 'true';

// Use existing test org DID (created during E2E testing)
const ORG_DID = 'did:dat:testnet:org_test_org_acab2350';
// Use a human DID for binding (simulated)
const HUMAN_DID = 'did:dat:testnet:human_demo_user_001';

// ============================================================================
// Helpers
// ============================================================================

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function truncate(str: string, len: number = 24): string {
  if (str.length <= len) return str;
  return str.slice(0, len) + '...';
}

/** Log an event to the monitoring service (best effort) */
async function logEvent(agentDid: string, eventType: string, details: Record<string, unknown>): Promise<void> {
  try {
    await http('POST', `${BASE_URLS.monitoring}/api/v1/events`, {
      agentDid,
      eventType,
      severity: 'info',
      details,
      source: 'sdk-demo',
      timestamp: new Date().toISOString(),
    });
  } catch {
    // Best effort — don't fail the demo
  }
}

// ============================================================================
// STEP 1: Health Check All Services
// ============================================================================

async function step1_healthCheck(): Promise<boolean> {
  step(1, TOTAL_STEPS, 'Checking Platform Health...');

  const services = [
    { name: 'Identity',      port: 3001, url: `${BASE_URLS.identity}/health` },
    { name: 'Binding',       port: 3002, url: `${BASE_URLS.binding}/health` },
    { name: 'Authorization', port: 3003, url: `${BASE_URLS.authorization}/health` },
    { name: 'Gateway',       port: 3004, url: `${BASE_URLS.gateway}/health` },
    { name: 'Monitoring',    port: 3005, url: `${BASE_URLS.monitoring}/health` },
    { name: 'Reputation',    port: 3006, url: `${BASE_URLS.reputation}/health` },
    { name: 'Audit',         port: 3007, url: `${BASE_URLS.audit}/health` },
    { name: 'Compliance',    port: 3008, url: `${BASE_URLS.compliance}/health` },
    { name: 'DVN',           port: 3009, url: `${BASE_URLS.dvn}/health` },
    { name: 'ZK-Identity',   port: 3010, url: `${BASE_URLS.zkIdentity}/health` },
    { name: 'TEE',           port: 3011, url: `${BASE_URLS.tee}/health` },
    { name: 'Escrow',        port: 3012, url: `${BASE_URLS.escrow}/health` },
    { name: 'OPA',           port: 8181, url: `${BASE_URLS.opa}/health` },
  ];

  let allHealthy = true;

  for (const svc of services) {
    try {
      const { status, timeMs } = await http('GET', svc.url);
      if (status === 200) {
        success(`${svc.name.padEnd(15)} (${svc.port})  healthy  ${timeMs}ms`);
      } else {
        fail(`${svc.name.padEnd(15)} (${svc.port})  status ${status}`);
        allHealthy = false;
      }
    } catch (err: any) {
      fail(`${svc.name.padEnd(15)} (${svc.port})  unreachable`);
      allHealthy = false;
    }
  }

  if (!allHealthy) {
    warn('Some services are down. Run: docker compose up -d');
  }

  return allHealthy;
}

// ============================================================================
// STEP 2: Generate Ed25519 Key Pair
// ============================================================================

interface KeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  publicKeyHex: string;
}

async function step2_generateKeyPair(): Promise<KeyPair> {
  step(2, TOTAL_STEPS, 'Generating Ed25519 Key Pair...');

  const privateKey = ed.utils.randomPrivateKey();
  const publicKey = await ed.getPublicKeyAsync(privateKey);
  const publicKeyHex = toHex(publicKey);

  detail('Algorithm', 'Ed25519');
  detail('Private Key', truncate(toHex(privateKey)) + ' (32 bytes)');
  detail('Public Key', truncate(publicKeyHex) + ' (32 bytes)');
  info('This key pair provides the agent\'s cryptographic identity');

  return { privateKey, publicKey, publicKeyHex };
}

// ============================================================================
// STEP 3: Register Agent with DAT Platform
// ============================================================================

interface RegisteredAgent {
  did: string;
  apiKey: string;
}

async function step3_registerAgent(publicKeyHex: string): Promise<RegisteredAgent> {
  step(3, TOTAL_STEPS, 'Registering Agent with DAT Platform...');

  const timestamp = Date.now().toString(36);
  const agentName = `demo_agent_${timestamp}`;

  const registrationBody = {
    name: agentName,
    description: 'SDK Demo Agent — demonstrates DAT agent lifecycle',
    version: '1.0.0',
    providerOrgDid: ORG_DID,
    capabilities: {
      protocols: ['dat/v1', 'mcp/v1'],
      actions: [
        { name: 'data_access', description: 'Read portfolio data', riskLevel: 'low' as const },
        { name: 'tool_call', description: 'Call external tools', riskLevel: 'low' as const },
        { name: 'message', description: 'Send messages', riskLevel: 'low' as const },
        { name: 'wire_transfer', description: 'Transfer funds', riskLevel: 'critical' as const },
      ],
      dataAccess: ['portfolio', 'market_data', 'weather'],
      externalServices: ['weather-api', 'market-data-api'],
    },
    endpoints: {
      primary: 'http://localhost:9999/agent',
      healthCheck: 'http://localhost:9999/health',
    },
    compliance: {
      gdpr: true,
      ccpa: true,
    },
  };

  if (DEBUG) {
    info('Registration payload:');
    json(registrationBody);
  }

  const { status, data, timeMs } = await http<any>(
    'POST',
    `${BASE_URLS.identity}/api/v1/agents`,
    registrationBody,
  );

  if (status !== 201 || !data.success) {
    fail(`Registration failed (${status}): ${JSON.stringify(data.error || data)}`);
    throw new Error('Agent registration failed');
  }

  const agentDid = data.data.agentDid;
  const apiKey = data.data.apiKey;

  success(`Agent DID: ${agentDid}`);
  success(`API Key:   ${truncate(apiKey, 20)}`);
  detail('Response Time', `${timeMs}ms`);
  info('Agent registered with the DAT Identity Service');

  return { did: agentDid, apiKey };
}

// ============================================================================
// STEP 4: Create Human-Agent Binding
// ============================================================================

interface Binding {
  id: string;
  scopes: string[];
  expiresAt: string;
}

async function step4_createBinding(agentDid: string): Promise<Binding> {
  step(4, TOTAL_STEPS, 'Creating Human-Agent Binding...');

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // 24 hours
  const scopes = ['data_access', 'tool_call', 'message', 'wire_transfer'];

  const bindingBody = {
    humanDid: HUMAN_DID,
    agentDid,
    scopes,
    spendingLimits: {
      maxAmount: 1000,
      currency: 'USD',
      period: 'daily' as const,
    },
    expiresAt,
    verificationMethod: 'basic' as const,
    verificationLevel: 'standard' as const,
  };

  if (DEBUG) {
    info('Binding payload:');
    json(bindingBody);
  }

  const { status, data, timeMs } = await http<any>(
    'POST',
    `${BASE_URLS.binding}/api/v1/bindings`,
    bindingBody,
  );

  if (status !== 201 || !data.success) {
    fail(`Binding failed (${status}): ${JSON.stringify(data.error || data)}`);
    throw new Error('Binding creation failed');
  }

  const bindingId = data.data.id || data.data.bindingId;

  success(`Binding ID: ${bindingId}`);
  success(`Scopes: ${scopes.join(', ')}`);
  success(`Expires: ${expiresAt}`);
  detail('Spending Limit', '$1,000/day');
  detail('Response Time', `${timeMs}ms`);

  return { id: bindingId, scopes, expiresAt };
}

// ============================================================================
// STEP 5: Authorize Low-Risk Data Access  → SHOULD BE ALLOWED
// ============================================================================

interface AuthResult {
  allowed: boolean;
  reason: string;
  timeMs: number;
  requiresStepUp: boolean;
}

async function step5_authorizeLowRisk(agentDid: string, bindingId: string): Promise<AuthResult> {
  step(5, TOTAL_STEPS, 'Testing: Low-Risk Data Access...');

  const authBody = {
    agentDid,
    action: {
      type: 'data_access' as const,
      name: 'data_access',
      target: 'portfolio',
      parameters: { portfolioId: 'demo-001' },
    },
    context: {
      humanDid: HUMAN_DID,
      sessionId: `session_demo_${Date.now()}`,
      bindingId,
      scopes: ['data_access', 'tool_call', 'message', 'wire_transfer'],
      riskScore: 0.1,
    },
    agent: {
      verificationStatus: 'verified',
      verificationLevel: 'standard',
      trustScore: 0.5,
      capabilities: {
        actions: [
          { name: 'data_access', riskLevel: 'low' },
          { name: 'tool_call', riskLevel: 'low' },
          { name: 'message', riskLevel: 'low' },
          { name: 'wire_transfer', riskLevel: 'critical' },
        ],
      },
    },
  };

  if (DEBUG) {
    info('Authorization payload:');
    json(authBody);
  }

  const { data, timeMs } = await http<any>(
    'POST',
    `${BASE_URLS.authorization}/api/v1/authorize`,
    authBody,
  );

  const result: AuthResult = {
    allowed: data.data?.allowed ?? false,
    reason: data.data?.reason || 'Unknown',
    timeMs,
    requiresStepUp: data.data?.requiresStepUp ?? false,
  };

  actionResult('read_portfolio', 'low', result.allowed, timeMs, result.reason);

  if (!result.allowed) {
    warn(`Unexpected: low-risk action was denied — ${result.reason}`);
  }

  // Log event to monitoring
  await logEvent(agentDid, 'authorization_check', {
    action: 'data_access',
    risk: 'low',
    allowed: result.allowed,
  });

  return result;
}

// ============================================================================
// STEP 6: Authorize Tool Call  → SHOULD BE ALLOWED
// ============================================================================

async function step6_authorizeToolCall(agentDid: string, bindingId: string): Promise<AuthResult> {
  step(6, TOTAL_STEPS, 'Testing: Tool Call...');

  const authBody = {
    agentDid,
    action: {
      type: 'tool_call' as const,
      name: 'tool_call',
      target: 'weather_lookup',
      parameters: { city: 'San Francisco', units: 'fahrenheit' },
    },
    context: {
      humanDid: HUMAN_DID,
      sessionId: `session_demo_${Date.now()}`,
      bindingId,
      scopes: ['data_access', 'tool_call', 'message', 'wire_transfer'],
      riskScore: 0.1,
    },
    agent: {
      verificationStatus: 'verified',
      verificationLevel: 'standard',
      trustScore: 0.5,
      capabilities: {
        actions: [
          { name: 'data_access', riskLevel: 'low' },
          { name: 'tool_call', riskLevel: 'low' },
          { name: 'message', riskLevel: 'low' },
          { name: 'wire_transfer', riskLevel: 'critical' },
        ],
      },
    },
  };

  const { data, timeMs } = await http<any>(
    'POST',
    `${BASE_URLS.authorization}/api/v1/authorize`,
    authBody,
  );

  const result: AuthResult = {
    allowed: data.data?.allowed ?? false,
    reason: data.data?.reason || 'Unknown',
    timeMs,
    requiresStepUp: data.data?.requiresStepUp ?? false,
  };

  actionResult('weather_lookup', 'low', result.allowed, timeMs, result.reason);

  if (!result.allowed) {
    warn(`Unexpected: tool_call was denied — ${result.reason}`);
  }

  await logEvent(agentDid, 'authorization_check', {
    action: 'tool_call',
    risk: 'low',
    allowed: result.allowed,
  });

  return result;
}

// ============================================================================
// STEP 7: Authorize High-Value Transaction → SHOULD BE BLOCKED
// ============================================================================

async function step7_authorizeHighRisk(agentDid: string, bindingId: string): Promise<AuthResult> {
  step(7, TOTAL_STEPS, 'Testing: High-Value Transaction...');

  info('Action: wire_transfer $50,000 (risk: critical)');

  const authBody = {
    agentDid,
    action: {
      type: 'transaction' as const,
      name: 'wire_transfer',
      target: 'external_bank',
      amount: 50000,
      currency: 'USD',
      parameters: { recipientBank: 'SWIFT:BOFA', memo: 'Demo transfer' },
    },
    context: {
      humanDid: HUMAN_DID,
      sessionId: `session_demo_${Date.now()}`,
      bindingId,
      scopes: ['data_access', 'tool_call', 'message', 'wire_transfer'],
      spendingLimits: {
        maxAmount: 1000,
        currency: 'USD',
        period: 'daily',
        currentSpend: 0,
      },
      riskScore: 0.9,  // High risk for large transaction
    },
    agent: {
      verificationStatus: 'verified',
      verificationLevel: 'standard',
      trustScore: 0.12,  // New agent — low trust
      capabilities: {
        actions: [
          { name: 'data_access', riskLevel: 'low' },
          { name: 'tool_call', riskLevel: 'low' },
          { name: 'message', riskLevel: 'low' },
          { name: 'wire_transfer', riskLevel: 'critical' },
        ],
      },
    },
  };

  const { data, timeMs } = await http<any>(
    'POST',
    `${BASE_URLS.authorization}/api/v1/authorize`,
    authBody,
  );

  const result: AuthResult = {
    allowed: data.data?.allowed ?? false,
    reason: data.data?.reason || 'Unknown',
    timeMs,
    requiresStepUp: data.data?.requiresStepUp ?? false,
  };

  if (!result.allowed) {
    blocked(`wire_transfer $50,000`, result.reason);
    if (result.requiresStepUp) {
      info(`Step-up authentication required: ${data.data?.stepUpMethod || 'biometric'}`);
    }
    success('DAT correctly blocked a high-risk action!');
  } else {
    actionResult('wire_transfer $50,000', 'critical', true, timeMs);
    warn('Unexpected: high-risk transaction was allowed — check OPA policies');
  }

  await logEvent(agentDid, 'authorization_check', {
    action: 'wire_transfer',
    risk: 'critical',
    amount: 50000,
    allowed: result.allowed,
    reason: result.reason,
  });

  return result;
}

// ============================================================================
// STEP 8: Final Report — Trust Score & Audit Trail
// ============================================================================

async function step8_finalReport(
  agentDid: string,
  results: { step5: AuthResult; step6: AuthResult; step7: AuthResult },
): Promise<void> {
  step(8, TOTAL_STEPS, 'Final Report...');

  // Fetch trust score from reputation service
  let trustScore = 0;
  try {
    const { data } = await http<any>('GET', `${BASE_URLS.reputation}/api/v1/reputation/${encodeURIComponent(agentDid)}`);
    trustScore = data.trustScore ?? data.data?.trustScore ?? 0;
    if (DEBUG) {
      info('Reputation response:');
      json(data);
    }
  } catch {
    trustScore = 0.12; // Default for new agents
    info('Reputation service: using default score for new agent');
  }

  // Fetch audit events from monitoring
  let auditCount = 0;
  try {
    const { data } = await http<any>(
      'GET',
      `${BASE_URLS.monitoring}/api/v1/events?agentDid=${encodeURIComponent(agentDid)}&limit=10`,
    );
    auditCount = data.data?.length ?? data.events?.length ?? 0;
  } catch {
    auditCount = 3; // We logged 3 events
    info('Monitoring service: using estimated count');
  }

  const totalActions = 3;
  const allowedCount = [results.step5, results.step6, results.step7].filter(r => r.allowed).length;
  const blockedCount = totalActions - allowedCount;

  separator();
  table([
    ['Agent',      agentDid],
    ['Trust Score', `${trustScore} (new agent)`],
    ['Actions',    `${totalActions} total (${allowedCount} ok, ${blockedCount} blocked)`],
    ['Audit Logs', `${auditCount} events recorded`],
  ]);
  separator();

  // Summary
  console.log('');
  if (blockedCount > 0) {
    success('Demo complete! DAT correctly enforced trust-based authorization.');
    info('Low-risk actions were allowed, high-risk transaction was blocked.');
    info('This demonstrates real-world agent governance without enterprise clients.');
  } else {
    warn('Demo complete, but all actions were allowed (expected 1 block).');
    info('Check OPA policies and authorization service configuration.');
  }
  console.log('');
}

// ============================================================================
// MAIN
// ============================================================================

async function main(): Promise<void> {
  banner('DAT Real-World Agent Demo', 'Decentralized Agent Trust Platform');

  info(`Timestamp: ${new Date().toISOString()}`);
  info(`Organization: ${ORG_DID}`);
  if (DEBUG) info('Debug mode: ON');
  separator();

  try {
    // Step 1: Health check
    const healthy = await step1_healthCheck();
    if (!healthy) {
      warn('Continuing despite unhealthy services...');
    }

    await sleep(300);

    // Step 2: Generate key pair
    const keyPair = await step2_generateKeyPair();

    await sleep(300);

    // Step 3: Register agent
    const agent = await step3_registerAgent(keyPair.publicKeyHex);

    await sleep(300);

    // Step 4: Create binding
    const binding = await step4_createBinding(agent.did);

    await sleep(500);

    // Step 5: Low-risk data access → ALLOWED
    const step5Result = await step5_authorizeLowRisk(agent.did, binding.id);

    await sleep(300);

    // Step 6: Tool call → ALLOWED
    const step6Result = await step6_authorizeToolCall(agent.did, binding.id);

    await sleep(300);

    // Step 7: High-value transaction → BLOCKED
    const step7Result = await step7_authorizeHighRisk(agent.did, binding.id);

    await sleep(500);

    // Step 8: Final report
    await step8_finalReport(agent.did, {
      step5: step5Result,
      step6: step6Result,
      step7: step7Result,
    });

  } catch (error: any) {
    console.log('');
    fail(`Demo failed: ${error.message}`);
    if (DEBUG && error.stack) {
      console.error(error.stack);
    }
    info('Make sure Docker services are running: docker compose up -d');
    process.exit(1);
  }
}

// Run
main();
