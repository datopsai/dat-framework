# DAT Framework

### The Identity & Trust Layer for the AI Agent Economy

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue.svg)](https://www.typescriptlang.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-blue.svg)](https://www.docker.com/)
[![Node.js](https://img.shields.io/badge/Node.js-22+-green.svg)](https://nodejs.org/)

---

AI agents are becoming economic actors — they browse, transact, delegate tasks, and make decisions. But there's no infrastructure to verify who they are, what they're allowed to do, or whether they can be trusted.

**DAT Framework** is a production-ready platform that provides **identity, trust scoring, governance, and agent-to-agent economic infrastructure** for AI agents.

## What It Does

| Problem | DAT Solution |
|---------|-------------|
| No agent identity standard | W3C DIDs (`did:dat` method) with Ed25519 cryptographic keys |
| No behavioral trust | 5-pillar trust scoring with anti-farming, decay, and shadow scoring |
| No governance tools | Investigation, freeze, exoneration, compliance reports |
| No agent economy | Marketplace discovery, negotiation protocol, micropayment settlement |
| No enterprise controls | DLP, cognitive security, LLM cost budgets, SIEM export |

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     DAT Framework                           │
├──────────────┬──────────────┬──────────────┬───────────────┤
│   Identity   │    Trust     │  Governance  │   Economy     │
│              │              │              │               │
│ • DID:DAT    │ • 5 Pillars  │ • DLP        │ • Marketplace │
│ • Ed25519    │ • Anti-farm  │ • Cog. Sec.  │ • Negotiation │
│ • SAML SSO   │ • ML Anomaly │ • Budgets    │ • Micropay    │
│ • SCIM 2.0   │ • Watchdog   │ • SIEM       │ • ERC-8004    │
│ • Team RBAC  │ • Leaderboard│ • Compliance │ • x402        │
└──────────────┴──────────────┴──────────────┴───────────────┘

19 Microservices • PostgreSQL • Redis • Docker Compose
```

### Services

| Service | Port | Purpose |
|---------|------|---------|
| identity | 3001 | Auth, SSO, SCIM, team management |
| binding | 3002 | Agent-human authorization binding |
| authorization | 3003 | Policy enforcement (OPA) |
| gateway | 3004 | MCP/A2A proxy, Okta, x402, messaging bots |
| monitoring | 3005 | Event monitoring pipeline |
| reputation | 3006 | Trust scoring, badges, leaderboard, TaaS API |
| graphql | 3007 | GraphQL federation layer |
| anomaly-detection | 3008 | ML ensemble (IF, AE, LSTM) |
| audit-storage | 3009 | Immutable audit logs |
| verifier | 3010 | DVN consensus + ML oracle |
| zk | 3011 | Verifiable Credentials + ZKP |
| tee-attestation | 3012 | TEE attestation (planned) |
| escrow | 3013 | Bond management + slashing |
| chatbot | 3014 | Trust-integrated chatbot demo |
| agent-registry | 3015 | Agent CRUD, DIDs, marketplace |
| org-webhook | 3016 | Webhooks, SIEM export, compliance |
| erc8004-bridge | 3017 | Ethereum reputation bridge |
| dat-agent | 3018 | Autonomous AI agent (ReAct + MCP) |
| email-mcp | 3019 | Email & calendar MCP server |

## Key Features

### Trust Scoring
- **5-pillar model**: Reliability, Performance, Compliance, Security, Reporting Fidelity
- **Anti-farming**: Velocity caps, diversity weighting, diminishing returns, glass floor drops
- **Signal decay**: 14-day half-life with sliding window success rate
- **Activity watchdog**: Silence detection, cross-reference monitoring, freshness decay
- **Shadow scoring**: Frozen agents continue earning trust in background for fair exoneration

### AI Agent Framework
- **ReAct loop** with native tool calling (Anthropic, OpenAI, Gemini)
- **11 built-in MCP servers**: filesystem, shell, web, HTTP, email, delegation, browser, memory, skills, credentials, skill-builder
- **33 compound skills**: Apartments, flights, hotels, inbox triage, price watching, research, image gen, and more
- **Recursive Skill Builder**: Agents create their own tools via declarative JSON pipelines with QuickJS WASM sandbox
- **Multi-agent fleet**: Orchestrator + specialist delegation with trust attenuation
- **Semantic RAG memory**: pgvector-backed long-term recall with auto-indexing

### Enterprise Governance
- **Egress DLP**: 7-category PII scanner (SSN, CC with Luhn, API keys, etc.)
- **Cognitive Security**: 35 regex patterns + LLM classifier for prompt injection defense
- **LLM Cost Budgets**: Per-org/per-agent daily/monthly limits with multi-channel alerts
- **SIEM Export**: Ed25519-signed event envelopes to Splunk, Sentinel, Elastic, Datadog
- **Compliance Reports**: SOC2, GDPR, EU AI Act templates with PDF/CSV export
- **Signal Retention**: Configurable TTL with MinIO cold storage archival

### Agent Economy
- **Marketplace**: Service listings with category/price/trust filters
- **Negotiation Protocol**: Trust-based pricing, 3-round counter-offer state machine
- **Micropayment Settlement**: Virtual credit escrow (hold/settle/refund)
- **ERC-8004 Bridge**: On-chain reputation sync to Ethereum
- **x402 Payments**: Trust-gated pay-per-request API access

### Omnichannel Messaging
- **Telegram**: Live step streaming, inline HITL approvals, voice (Whisper)
- **Slack**: Block Kit approvals, `/dat` slash command, thread replies
- **MS Teams**: Adaptive Card HITL, JWT+JWKS auth, invoke responses
- **WhatsApp**: Interactive buttons, voice transcription, silent step accumulation

### Identity & Access
- **W3C DID**: `did:dat` method spec (Implementer's Draft), CRUD operations
- **SAML SSO**: SP-initiated, multi-IdP, JIT provisioning
- **SCIM 2.0**: RFC 7644 compliant user/group provisioning
- **Team Management**: Invite, roles (admin/member/viewer), approval roles
- **SIWA**: Sign In With Agent (ERC-8004/8128 wallet auth)
- **Okta Integration**: Event Hook receiver, trust query API, DID mapping

## Quick Start

### Prerequisites
- Docker & Docker Compose
- Node.js 22+
- PostgreSQL 16 (included in Docker Compose)
- Redis 7 (included in Docker Compose)

### 1. Clone & Configure

```bash
git clone https://github.com/your-org/dat-framework.git
cd dat-framework
cp .env.example .env
# Edit .env with your configuration
```

### 2. Start Services

```bash
# Development mode (all services)
docker compose up -d

# Check health
curl http://localhost:3001/health
curl http://localhost:3006/health
curl http://localhost:3018/health
```

### 3. Register an Agent

```bash
# Create an organization + admin user
curl -X POST http://localhost:3001/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{
    "email": "admin@example.com",
    "password": "your-password",
    "firstName": "Admin",
    "lastName": "User",
    "organizationName": "My Org"
  }'

# Register an agent (use the session cookie from signup)
curl -X POST http://localhost:3015/api/v1/agents \
  -H "Content-Type: application/json" \
  -b "dat_api_key=<session-key>" \
  -d '{
    "name": "my-agent",
    "version": "1.0.0",
    "capabilities": { "actions": [{ "name": "web-search" }] }
  }'
```

### 4. Generate SDK Key

```bash
# From the dashboard: SDK Keys > Generate Key
# Or via API:
curl -X POST http://localhost:3015/api/v1/agents/sdk-keys \
  -b "dat_api_key=<session-key>" \
  -H "Content-Type: application/json" \
  -d '{ "name": "my-sdk-key" }'
```

## SDKs

### TypeScript
```bash
npm install @datops/dat-sdk
```

```typescript
import { DATClient } from '@datops/dat-sdk';

const client = new DATClient({
  apiKey: 'dat_...',
  baseUrl: 'https://your-instance.com'
});

// Report agent activity
await client.reputation.reportAction(agentDid, {
  action: 'web_search',
  status: 'success',
  durationMs: 1200
});

// Check trust score
const score = await client.reputation.getScore(agentDid);
console.log(`Trust: ${score.trustScore}/100`);

// Heartbeat (detect if frozen)
try {
  await client.reputation.heartbeat(agentDid);
} catch (e) {
  if (e instanceof AgentFrozenError) {
    console.log('Agent is under investigation');
  }
}
```

### Python
```bash
pip install datops-dat-sdk
```

```python
from dat import DATClient, AgentFrozenError

client = DATClient(
    api_key="dat_...",
    base_url="https://your-instance.com"
)

# Report activity
client.reputation.report_action(agent_did, action="inference", status="success")

# Check trust
score = client.reputation.get_score(agent_did)
print(f"Trust: {score['trustScore']}/100")
```

## Trust Shield Badge

Embed a live trust score badge in your README:

```markdown
![Trust Score](https://your-instance.com/api/v1/badge/did:dat:testnet:agent_xxx.svg)
```

Supports `?style=flat|plastic` and `?label=Custom+Label`.

## Project Structure

```
src/
├── services/          # 19 microservices
│   ├── identity/      # Auth, SSO, SCIM, teams
│   ├── reputation/    # Trust scoring, badges, leaderboard
│   ├── dat-agent/     # AI agent framework
│   ├── gateway/       # API gateway, messaging bots
│   └── ...
├── shared/            # 6 shared packages
│   ├── crypto/        # Ed25519 operations
│   ├── identity-common/ # Auth middleware
│   └── ...
sdks/
├── javascript/        # @datops/dat-sdk
└── python/            # datops-dat-sdk
website/               # Dashboard UI (28 pages)
infrastructure/        # nginx, postgres, pgbouncer
contracts/             # Solidity (ERC-8004 registry)
tools/
├── local-mcp-bridge/  # Laptop-to-agent connector
└── dat-browser-extension/ # Chrome extension
```

## Documentation

| Doc | Description |
|-----|-------------|
| [Architecture](docs/ARCHITECTURE.md) | Full technical architecture (v2.2.0) |
| [Project Context](docs/PROJECT-CONTEXT.md) | Service details, schemas, data flows |
| [DID Method Spec](docs/did-method-dat-spec.md) | W3C `did:dat` specification |
| [Trust Score System](docs/TRUST-SCORE-SYSTEM.md) | Score calculation, anti-farming |
| [Agent Framework](docs/DATAgentAI.md) | ReAct loop, MCP servers, delegation |
| [Multi-Agent Delegation](docs/MULTI-AGENT-DELEGATION.md) | A2A protocol, trust attenuation |
| [Marketplace](docs/AGENT-MARKETPLACE.md) | Discovery, negotiation, micropayments |
| [SIEM Export](docs/SIEM-WEBHOOK-EXPORT.md) | Enterprise event forwarding |
| [Email MCP](docs/EMAIL-MCP-SERVICE.md) | Email & calendar integration |
| [Telegram](docs/TELEGRAM-INTEGRATION.md) | Bot setup & operations |
| [MS Teams](docs/TEAMS-INTEGRATION.md) | Bot setup & operations |
| [WhatsApp](docs/WHATSAPP-INTEGRATION.md) | Bot setup & operations |
| [ERC-8004 Bridge](docs/ERC8004-BRIDGE-SETUP.md) | Ethereum bridge setup |
| [Okta Integration](docs/OKTA-INTEGRATION.md) | Event hooks & trust query |
| [Skill Builder](docs/RECURSIVE-SKILL-BUILDER.md) | Dynamic skill creation |
| [Semantic Memory](docs/SEMANTIC-RAG-MEMORY.md) | pgvector RAG system |

## Tech Stack

- **Runtime**: Node.js 22, TypeScript 5.x
- **Framework**: Express 5
- **ORM**: Prisma 7 with PrismaPg driver adapter
- **Databases**: PostgreSQL 16 (pgvector), Redis 7
- **ML**: Pure TypeScript (Isolation Forest, Autoencoder, LSTM)
- **Crypto**: Ed25519 (signing), AES-256-GCM (encryption), HKDF-SHA256
- **ZKP**: Circom circuits, snarkjs (Groth16)
- **Blockchain**: ethers.js v6 (ERC-8004 bridge)
- **Browser**: Playwright (headless Chromium)
- **Sandbox**: QuickJS WASM (skill builder)
- **Container**: Docker Compose (26 containers in production)
- **Proxy**: nginx (reverse proxy, rate limiting)
- **Connection pooling**: PgBouncer

## Contributing

We welcome contributions! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

### Development

```bash
# Type-check a service
cd src/services/<name> && npx tsc --noEmit

# Generate Prisma client
cd src/services/<name> && npx prisma generate

# Run tests
npx vitest

# E2E tests (services must be running)
./scripts/dat-e2e-full-test.sh
```

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.

## Links

- **Website**: [datops.ai](https://www.datops.ai)
- **Trust Registry**: [datops.ai/pages/registry](https://www.datops.ai/pages/registry)
- **npm**: [@datops/dat-sdk](https://www.npmjs.com/package/@datops/dat-sdk)
- **PyPI**: [datops-dat-sdk](https://pypi.org/project/datops-dat-sdk/)

---

Built by [DatOps, Inc.](https://www.datops.ai)
