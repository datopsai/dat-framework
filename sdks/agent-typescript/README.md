# @datplatform/agent-sdk

Drop-in trust enforcement for AI agent frameworks — Vercel AI SDK, and more.

Add DatOps trust-gated execution to your existing AI agent in **2 lines of code**. Every tool call is authorized against the agent's live trust score, sandboxed by risk level, and reported as a trust signal — no Docker, no Redis, no infrastructure changes.

> **[Try it live in the browser](https://stackblitz.com/github/scloud57185/datops-agent-sdk-demo)** — drag the trust slider and watch tools get blocked in real-time. No install required.

## Install

```bash
npm install @datplatform/agent-sdk
```

## Getting Your API Key

1. **Sign up** at [datops.ai/pages/signup.html](https://www.datops.ai/pages/signup.html)
   — choose Individual (personal workspace) or Organization
2. **Log in** at [datops.ai/pages/login.html](https://www.datops.ai/pages/login.html)
3. Go to **SDK Keys** in the dashboard sidebar
4. Click **Generate New Key** — give it a name, copy the key (shown once)
5. Use the key in your code or set it as an environment variable:
   ```bash
   export DAT_API_KEY="dat_xxx"
   ```

## Trust Shield Badge

Show your agent's live trust score with a clickable badge that links to your public profile on the [DAT Trust Registry](https://www.datops.ai/pages/registry.html):

```markdown
[![DAT Trust](https://www.datops.ai/api/v1/badge/<your-agent-did>.svg)](https://www.datops.ai/pages/registry?agent=<your-agent-did>)
```

Options: `?style=flat|plastic` and `?label=Custom+Label`

Your agent DID and ready-to-paste badge markdown are shown on the **SDK Keys** dashboard page after generating a key.

## Quick Start

### Vercel AI SDK

```typescript
import { DatOps } from '@datplatform/agent-sdk';

const tools = DatOps.wrapVercelTools(myTools, {
  apiKey: 'dat_xxx',
  toolRiskLevels: { search: 'medium', email: 'high' },
});
```

### Generic Function Wrapping

```typescript
import { DatOps } from '@datplatform/agent-sdk';

const datops = new DatOps({ apiKey: 'dat_xxx' });

const searchWeb = datops.wrapTool(
  (query: string) => fetch(`https://api.search.com?q=${query}`).then(r => r.text()),
  'search_web',
  'medium',
);

// Tool call is now trust-gated
const result = await searchWeb('weather in NYC');
```

### Wrap Multiple Tools

```typescript
const datops = new DatOps({ apiKey: 'dat_xxx' });

const tools = datops.wrapTools(
  { readFile, searchWeb, sendEmail },
  { readFile: 'low', searchWeb: 'medium', sendEmail: 'high' },
);

await tools.readFile('data.txt');   // Allowed at STRICT+
await tools.searchWeb('flights');   // Allowed at ADAPTIVE+
await tools.sendEmail('hi');        // Allowed at OPEN only
```

## How It Works

```
Your Agent Code
      │
      ▼
┌─────────────┐
│  DatOps SDK  │  ← 2 lines of code
├─────────────┤
│  Pre-check   │  Is this tool allowed at this trust level?
│  Execute     │  Run the tool
│  Post-report │  Report success/failure as trust signal
└─────────────┘
      │
      ▼
  DatOps Platform (trust score, reputation, sandbox level)
```

**Before each tool call:**
- Fetch the agent's trust score (cached, 60s TTL)
- Map score to sandbox level: **STRICT** (0-30), **ADAPTIVE** (30-70), **OPEN** (70-100)
- Check if the tool's risk level is allowed in the current sandbox
- Block execution if trust is too low

**After each tool call:**
- Report success or failure as a trust signal (fire-and-forget)
- Signals feed back into the agent's reputation score

## Sandbox Levels

| Trust Score | Sandbox    | Allowed Risk Levels |
|-------------|------------|---------------------|
| 0 - 30      | STRICT     | Low only            |
| 30 - 70     | ADAPTIVE   | Low + Medium        |
| 70 - 100    | OPEN       | All (Low/Medium/High) |

New agents start at trust score **50** (ADAPTIVE). As the agent demonstrates reliability, its trust grows and more tools become available.

## Configuration

```typescript
const datops = new DatOps({
  apiKey: 'dat_xxx',                          // Required
  baseUrl: 'https://www.datops.ai',           // Platform URL
  agentName: 'my-agent',                      // Display name
  network: 'testnet',                         // testnet | mainnet
  trustCacheTtl: 60,                          // Cache trust score (seconds)
  heartbeatInterval: 300,                     // Heartbeat interval (seconds)
  minTrustForTool: 10.0,                      // Minimum trust to use any tool
  trustThresholdHighRisk: 70.0,               // Minimum trust for high-risk tools
  autoInitialize: true,                       // Auto-register on construction
  debug: false,                               // Enable debug logging
});
```

## Risk Levels

Assign risk levels to control which sandbox levels can execute each tool:

```typescript
// Low risk — available in all sandbox levels (STRICT+)
const readFile = datops.wrapTool(readFileFn, 'read_file', 'low');

// Medium risk — requires ADAPTIVE or OPEN sandbox
const searchWeb = datops.wrapTool(searchFn, 'search_web', 'medium');

// High risk — requires OPEN sandbox (trust >= 70)
const sendEmail = datops.wrapTool(emailFn, 'send_email', 'high');
```

For Vercel AI tools, set per-tool risk levels:

```typescript
const tools = DatOps.wrapVercelTools(myTools, {
  apiKey: 'dat_xxx',
  toolRiskLevels: {
    search: 'low',
    web_browse: 'medium',
    send_email: 'high',
  },
  defaultRisk: 'medium',
});
```

## Error Handling

```typescript
import { DatOps, ToolBlockedError } from '@datplatform/agent-sdk';

const datops = new DatOps({ apiKey: 'dat_xxx' });

const dangerousTool = datops.wrapTool(fn, 'danger', 'high');

try {
  await dangerousTool();
} catch (err) {
  if (err instanceof ToolBlockedError) {
    console.log(`Blocked: ${err.reason}`);
    console.log(`Trust: ${err.trustScore}, Sandbox: ${err.sandboxLevel}`);
  }
}
```

## Inspecting Trust State

```typescript
const datops = new DatOps({ apiKey: 'dat_xxx' });
await datops.ready(); // Wait for initialization

// Current trust score
console.log(datops.trustScore);  // 55.0

// Sandbox info
const info = await datops.getSandboxInfo();
console.log(info);
// { trustScore: 55.0, sandboxLevel: 'ADAPTIVE', allowedRiskLevels: ['low', 'medium'] }

// Agent DID
console.log(datops.did);  // did:dat:testnet:agent_abc123

// Force refresh
const score = await datops.getTrustScore(true);
```

## Initialization

The SDK auto-registers your agent on construction by default. Use `ready()` to ensure registration is complete:

```typescript
const datops = new DatOps({ apiKey: 'dat_xxx' });
await datops.ready(); // Resolves when agent is registered
```

For manual initialization:

```typescript
const datops = new DatOps({ apiKey: 'dat_xxx', autoInitialize: false });
const identity = await datops.initialize();
console.log(identity.did);        // did:dat:testnet:agent_xxx
console.log(identity.trustScore); // 55.0
```

## Shutdown

```typescript
const datops = new DatOps({ apiKey: 'dat_xxx' });
await datops.ready();

// ... use tools ...

datops.shutdown(); // Stop heartbeat, clear caches
```

## Architecture

```
src/
  index.ts              # DatOps class (public API)
  core.ts               # Registration, trust cache, signal reporting
  trust-gate.ts         # Pre/post tool call middleware
  cache.ts              # TTL cache (no Redis)
  heartbeat.ts          # Background heartbeat worker
  types.ts              # Enums, interfaces, exceptions
  adapters/
    vercel-ai.ts        # Vercel AI SDK wrapper
    generic.ts          # Generic function wrapper
```

**No Redis. No Docker. No infrastructure.** Pure TypeScript with zero runtime dependencies.

## Exports

The SDK exports everything you need:

```typescript
import {
  // Main class
  DatOps,
  // Enums
  SandboxLevel,
  RiskLevel,
  SignalEvent,
  // Errors
  ToolBlockedError,
  RegistrationError,
  // Helpers
  getSandboxLevel,
  parseRiskLevel,
  // Internal (advanced)
  TrustCache,
  DatOpsCore,
  TrustGate,
} from '@datplatform/agent-sdk';

// Types
import type { GateDecision, AgentIdentity, DatOpsConfig } from '@datplatform/agent-sdk';
```

## Development

```bash
git clone https://github.com/datops-ai/agent-sdk-typescript.git
cd agent-sdk-typescript
npm install
npm test         # Run tests (96 tests)
npm run build    # Compile TypeScript
```

## License

MIT
