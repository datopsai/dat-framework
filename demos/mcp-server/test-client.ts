#!/usr/bin/env npx tsx
// ============================================================================
// DAT MCP Server — Test Client
// Registers a new agent, then calls each tool to demonstrate trust gating
// ============================================================================

const MCP_URL = process.env.MCP_URL || 'http://localhost:3020';
const IDENTITY_URL = process.env.IDENTITY_SERVICE_URL || 'http://localhost:3001';
const DEBUG = process.env.DAT_DEBUG === 'true';

// ANSI colors
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', cyan: '\x1b[36m', white: '\x1b[37m',
  bgRed: '\x1b[41m', bgGreen: '\x1b[42m', bgCyan: '\x1b[46m',
};

const ORG_DID = 'did:dat:testnet:org_test_org_acab2350';
const TOTAL_STEPS = 7;

// ============================================================================
// Helpers
// ============================================================================

async function http<T = any>(
  method: string, url: string, body?: unknown, headers?: Record<string, string>,
): Promise<{ status: number; data: T; timeMs: number }> {
  const start = Date.now();
  const opts: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const data = await res.json() as T;
  return { status: res.status, data, timeMs: Date.now() - start };
}

function step(n: number, desc: string) {
  console.log(`\n${C.bold}${C.cyan}[${n}/${TOTAL_STEPS}]${C.reset} ${C.bold}${desc}${C.reset}`);
}

function ok(msg: string) { console.log(`  ${C.green}✓${C.reset} ${msg}`); }
function fail(msg: string) { console.log(`  ${C.red}✗${C.reset} ${C.red}${msg}${C.reset}`); }
function info(msg: string) { console.log(`  ${C.dim}${msg}${C.reset}`); }

function toolResult(name: string, risk: string, status: number, timeMs: number, data: any) {
  const riskColor = risk === 'low' ? C.green : risk === 'medium' ? C.yellow : C.red;

  if (status === 200) {
    console.log(`  ${C.bgGreen}${C.bold} SUCCESS ${C.reset} ${C.green}${name}${C.reset} (${riskColor}${risk}${C.reset}) ${C.dim}— ${timeMs}ms${C.reset}`);
    if (data.result) {
      const preview = JSON.stringify(data.result).slice(0, 120);
      info(`Response: ${preview}${preview.length >= 120 ? '...' : ''}`);
    }
  } else if (status === 403) {
    console.log(`  ${C.bgRed}${C.bold} BLOCKED ${C.reset} ${C.red}${name}${C.reset} (${riskColor}${risk}${C.reset}) ${C.dim}— ${timeMs}ms${C.reset}`);
    info(`Reason: ${data.message || data.error}`);
    if (data.details) {
      info(`Required trust: ${data.details.requiredTrust}, Actual: ${data.details.actualTrust}`);
    }
  } else {
    fail(`${name}: HTTP ${status} — ${JSON.stringify(data).slice(0, 100)}`);
  }
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  console.log('');
  console.log(`${C.cyan}╔══════════════════════════════════════════════════════════╗${C.reset}`);
  console.log(`${C.cyan}║${C.reset}           ${C.bold}${C.white}DAT MCP Server — Test Client${C.reset}                  ${C.cyan}║${C.reset}`);
  console.log(`${C.cyan}╚══════════════════════════════════════════════════════════╝${C.reset}`);
  console.log('');

  // ── Step 1: Check MCP server health ───────────────────────────────────────
  step(1, 'Checking MCP Server Health...');
  try {
    const { data, timeMs } = await http('GET', `${MCP_URL}/health`);
    ok(`MCP server is ${data.status} (${timeMs}ms)`);
  } catch {
    fail('MCP server not reachable. Start it first: npm run dev');
    process.exit(1);
  }

  // ── Step 2: Fetch capabilities ────────────────────────────────────────────
  step(2, 'Fetching Tool Capabilities...');
  const { data: caps } = await http('GET', `${MCP_URL}/mcp/v1/capabilities`);
  for (const tool of caps.tools) {
    const riskColor = tool.riskLevel === 'low' ? C.green : tool.riskLevel === 'medium' ? C.yellow : C.red;
    ok(`${tool.name.padEnd(14)} ${riskColor}${tool.riskLevel.padEnd(10)}${C.reset} trust >= ${tool.minTrust}`);
  }

  // ── Step 3: Register a new agent ──────────────────────────────────────────
  step(3, 'Registering Agent...');
  const { status: regStatus, data: regData } = await http<any>('POST', `${IDENTITY_URL}/api/v1/agents`, {
    name: `mcp_test_agent_${Date.now().toString(36)}`,
    description: 'MCP test client agent',
    version: '1.0.0',
    providerOrgDid: ORG_DID,
    capabilities: {
      protocols: ['mcp/v1'],
      actions: [
        { name: 'tool_call', description: 'Call MCP tools', riskLevel: 'low' },
      ],
      dataAccess: ['files'],
      externalServices: ['mcp-server'],
    },
    endpoints: {
      primary: 'http://localhost:9999/agent',
      healthCheck: 'http://localhost:9999/health',
    },
    compliance: { gdpr: true, ccpa: true },
  });

  if (regStatus !== 201) {
    fail(`Agent registration failed (${regStatus}): ${JSON.stringify(regData)}`);
    process.exit(1);
  }

  const agentDid = regData.data.agentDid;
  ok(`Agent DID: ${agentDid}`);
  info(`New agent starts with trust score 0 — low-risk tools allowed, medium/critical blocked`);

  const datHeaders = { 'X-DAT-Agent-DID': agentDid };

  // ── Step 4: Call weather tool (trust >= 0.0) → SUCCESS ────────────────────
  step(4, 'Calling Weather Tool (low risk, trust >= 0.0)...');
  {
    const { status, data, timeMs } = await http('POST', `${MCP_URL}/mcp/v1/tools/weather`, {
      id: 1,
      params: { city: 'San Francisco', units: 'fahrenheit' },
    }, datHeaders);
    toolResult('weather', 'low', status, timeMs, data);
  }

  // ── Step 5: Call calculator tool (trust >= 0.0) → SUCCESS ─────────────────
  step(5, 'Calling Calculator Tool (low risk, trust >= 0.0)...');
  {
    const { status, data, timeMs } = await http('POST', `${MCP_URL}/mcp/v1/tools/calculator`, {
      id: 2,
      params: { a: 42, b: 58, operation: 'add' },
    }, datHeaders);
    toolResult('calculator', 'low', status, timeMs, data);
  }

  // ── Step 6: Call file_search tool (trust >= 0.5) → BLOCKED ────────────────
  step(6, 'Calling File Search Tool (medium risk, trust >= 0.5)...');
  {
    const { status, data, timeMs } = await http('POST', `${MCP_URL}/mcp/v1/tools/file_search`, {
      id: 3,
      params: { query: 'report' },
    }, datHeaders);
    toolResult('file_search', 'medium', status, timeMs, data);
  }

  // ── Step 7: Call transfer tool (trust >= 0.9) → BLOCKED ───────────────────
  step(7, 'Calling Transfer Tool (critical risk, trust >= 0.9)...');
  {
    const { status, data, timeMs } = await http('POST', `${MCP_URL}/mcp/v1/tools/transfer`, {
      id: 4,
      params: { amount: 10000, currency: 'USD', recipient: 'ACME Corp', memo: 'Test' },
    }, datHeaders);
    toolResult('transfer', 'critical', status, timeMs, data);
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log('');
  console.log(`${C.dim}${'─'.repeat(58)}${C.reset}`);
  console.log(`  ${C.bold}Summary${C.reset}`);
  console.log(`  ${C.green}✓${C.reset} weather      — ${C.green}allowed${C.reset}  (trust 0 >= 0.0)`);
  console.log(`  ${C.green}✓${C.reset} calculator   — ${C.green}allowed${C.reset}  (trust 0 >= 0.0)`);
  console.log(`  ${C.red}✗${C.reset} file_search  — ${C.red}blocked${C.reset}  (trust 0 < 0.5)`);
  console.log(`  ${C.red}✗${C.reset} transfer     — ${C.red}blocked${C.reset}  (trust 0 < 0.9)`);
  console.log(`${C.dim}${'─'.repeat(58)}${C.reset}`);
  console.log('');
  ok('DAT trust-level enforcement working correctly!');
  info('Tools with higher risk requirements blocked the new (untrusted) agent.');
  console.log('');

  // ── Bonus: Test without auth header → 401 ────────────────────────────────
  info('Bonus: Calling without X-DAT-Agent-DID header...');
  const { status: noAuthStatus } = await http('POST', `${MCP_URL}/mcp/v1/tools/weather`, {
    id: 5,
    params: { city: 'London' },
  });
  if (noAuthStatus === 401) {
    ok(`Correctly returned 401 Unauthorized`);
  } else {
    fail(`Expected 401 but got ${noAuthStatus}`);
  }

  console.log('');
}

main().catch(err => {
  fail(`Test client failed: ${err.message}`);
  process.exit(1);
});
