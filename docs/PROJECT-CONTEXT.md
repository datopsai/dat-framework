# DAT Platform - Project Context Document

**Last Updated:** February 24, 2026
**Purpose:** Context document for AI assistants to understand the project state

---

## Executive Summary

**DAT (Decentralized Agent Trust)** is the identity and trust infrastructure for AI agents, built by **DatOps, Inc.**

As AI agents become autonomous actors in the digital economy - executing transactions, accessing APIs, managing data - they need verifiable identities just like humans. DAT provides this critical infrastructure layer.

---

## Why DAT Matters: The Problem We're Solving

### The AI Agent Trust Crisis

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        THE PROBLEM: AI AGENTS TODAY                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  🤖 Agent A                    🤖 Agent B                    🤖 Agent C     │
│  ┌─────────────┐              ┌─────────────┐              ┌─────────────┐  │
│  │ WHO AM I?   │              │ WHO AM I?   │              │ WHO AM I?   │  │
│  │ ??? 🤷      │  ──────────► │ ??? 🤷      │  ──────────► │ ??? 🤷      │  │
│  │ No identity │              │ No identity │              │ No identity │  │
│  │ No trust    │              │ No trust    │              │ No trust    │  │
│  │ No audit    │              │ No audit    │              │ No audit    │  │
│  └─────────────┘              └─────────────┘              └─────────────┘  │
│                                                                             │
│  Problems:                                                                  │
│  • No way to verify which AI agent is making a request                      │
│  • No accountability when agents misbehave                                  │
│  • No trust scores to differentiate good vs bad actors                      │
│  • No audit trail for compliance (GDPR, SOC2, etc.)                         │
│  • No way to revoke compromised agent access                                │
│  • Agents can impersonate each other                                        │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### The DAT Solution

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        THE SOLUTION: DAT PLATFORM                           │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  🤖 Agent A                    🤖 Agent B                    🤖 Agent C     │
│  ┌─────────────┐              ┌─────────────┐              ┌─────────────┐  │
│  │ DID: did:   │              │ DID: did:   │              │ DID: did:   │  │
│  │ dat:agent_A │  ──────────► │ dat:agent_B │  ──────────► │ dat:agent_C │  │
│  │             │   Verified   │             │   Verified   │             │  │
│  │ Trust: 95   │   Request    │ Trust: 87   │   Request    │ Trust: 72   │  │
│  │ ✓ Verified  │   + Signed   │ ✓ Verified  │   + Signed   │ ✓ Verified  │  │
│  └─────────────┘              └─────────────┘              └─────────────┘  │
│         │                            │                            │         │
│         └────────────────────────────┼────────────────────────────┘         │
│                                      │                                      │
│                                      ▼                                      │
│                        ┌─────────────────────────┐                          │
│                        │     DAT PLATFORM        │                          │
│                        │  ┌─────────────────┐    │                          │
│                        │  │ Identity Layer  │    │  • Cryptographic DIDs    │
│                        │  │ Trust Layer     │    │  • Ed25519 signatures    │
│                        │  │ Audit Layer     │    │  • Real-time reputation  │
│                        │  │ Compliance      │    │  • Full audit trail      │
│                        │  └─────────────────┘    │                          │
│                        └─────────────────────────┘                          │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## What DAT Provides

### 1. 🆔 Decentralized Identity (DIDs)
Every AI agent gets a unique, cryptographically verifiable identity:
```
did:dat:mainnet:agent_abc123def456
```
- **Self-sovereign**: Agents own their identity, not a central authority
- **Cryptographic**: Ed25519 key pairs for signing/verification
- **Portable**: Works across any platform or service
- **Revocable**: Can be disabled instantly if compromised

### 2. 🔐 Request Signing & Verification
Every API call from a DAT-registered agent is cryptographically signed:
```typescript
// Agent signs every request
const signedRequest = await agent.sign({
  method: 'POST',
  url: '/api/transfer',
  body: { amount: 100 }
});

// Server verifies the signature
const isValid = await DAT.verify(signedRequest);
// Returns: { valid: true, agentDid: 'did:dat:agent_abc123', trustScore: 95 }
```

### 3. ⭐ Real-Time Trust & Reputation
Agents build reputation through their actions:
```
Trust Score Components:
├── Reliability Score (30%) - Does the agent complete tasks?
├── Performance Score (25%) - How fast/efficient?
├── Compliance Score (25%) - Follows rules & policies?
└── Security Score (20%)   - No malicious behavior?
```

### 4. 👤 Human-Agent Binding
Establishes who authorized which agent:
```
Human (John Doe)
    └── Authorized Agent A (Full Access)
    └── Authorized Agent B (Read Only)
    └── Authorized Agent C (Financial Limit: $1000)
```
- Delegation chains
- Consent management
- Permission scopes
- Instant revocation

### 5. 📊 Comprehensive Audit Trail
Every agent action is logged:
```json
{
  "eventId": "evt_123",
  "agentDid": "did:dat:agent_abc",
  "action": "api_call",
  "resource": "/api/v1/users",
  "timestamp": "2026-02-04T22:30:00Z",
  "result": "success",
  "delegationChain": ["human_john", "agent_abc"]
}
```
- Immutable logs (S3/MinIO)
- Time-series analytics (TimescaleDB)
- Compliance reports (GDPR, SOC2)

### 6. 🚨 Anomaly Detection (ML-Powered)
Real-time behavioral analysis:
```
Normal Pattern:    Agent makes 10-50 API calls/hour
Detected Anomaly:  Agent suddenly making 10,000 calls/minute
Action:            Alert + Automatic throttling + Flag for review
```

---

## Target Use Cases

### 1. Enterprise AI Deployments
```
Company deploys 100 AI agents across departments
├── Sales Agents (CRM access)
├── Support Agents (Ticket systems)
├── Analytics Agents (Data warehouses)
└── All need: Identity, Access Control, Audit Trails
```

### 2. Multi-Agent Systems
```
Agent Orchestration Platforms (AutoGPT, CrewAI, etc.)
├── Agent A calls Agent B calls Agent C
├── Each hop needs: Verification, Authorization
└── DAT provides: End-to-end trust chain
```

### 3. Agent-to-Agent Commerce
```
Agent A wants to pay Agent B for a service
├── Identity: Who is Agent B? Can we trust them?
├── Reputation: What's their track record?
├── Authorization: Is Agent A allowed to spend $X?
└── Audit: Record the transaction for compliance
```

### 4. MCP (Model Context Protocol) Servers
```
Claude/ChatGPT connecting to external tools
├── Tool Server needs to verify: Is this really Claude?
├── Claude needs to verify: Is this tool trustworthy?
└── DAT provides: Mutual authentication via DIDs
```

### 5. Compliance-Heavy Industries
```
Healthcare, Finance, Government AI deployments
├── HIPAA: Who accessed patient data?
├── SOX: Which agent approved this transaction?
├── GDPR: Can we trace data processing?
└── DAT provides: Complete audit trail + instant revocation
```

---

## Technical Architecture

### High-Level System Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              INTERNET                                       │
│                                  │                                          │
│                                  ▼                                          │
│                        ┌─────────────────┐                                  │
│                        │  CLOUDFLARE     │                                  │
│                        │  (SSL, CDN,     │                                  │
│                        │   DDoS Protect) │                                  │
│                        └────────┬────────┘                                  │
│                                 │                                           │
│                                 ▼                                           │
│                        ┌─────────────────┐                                  │
│                        │ CLOUDFLARE      │                                  │
│                        │ TUNNEL          │                                  │
│                        │ (datops-    │                                  │
│                        │  prod)          │                                  │
│                        └────────┬────────┘                                  │
└─────────────────────────────────┼───────────────────────────────────────────┘
                                  │
                                  │ Encrypted Tunnel
                                  │
┌─────────────────────────────────┼───────────────────────────────────────────┐
│                    HETZNER VPS (<YOUR_VPS_IP>) — DOCKER                      │
│                                 │                                           │
│                                 ▼                                           │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │                        NGINX (Reverse Proxy)                         │   │
│  │  Port 8080: Website    Port 80/443: API Gateway                      │   │
│  └────────┬────────────────────────────┬────────────────────────────────┘   │
│           │                            │                                    │
│           ▼                            ▼                                    │
│  ┌─────────────────┐        ┌──────────────────────────────────────────┐   │
│  │    WEBSITE      │        │            MICROSERVICES                 │   │
│  │  (Static HTML)  │        │                                          │   │
│  │                 │        │  ┌──────────────┐  ┌──────────────────┐  │   │
│  │  • Homepage     │        │  │  IDENTITY    │  │  AUTHORIZATION   │  │   │
│  │  • Dashboard    │        │  │  SERVICE     │  │  SERVICE         │  │   │
│  │  • Login        │        │  │  (Port 3001) │  │  (Port 3003)     │  │   │
│  │  • Docs         │        │  │              │  │                  │  │   │
│  └─────────────────┘        │  │  • Agents    │  │  • Permissions   │  │   │
│                             │  │  • Orgs      │  │  • Policies      │  │   │
│                             │  │  • DIDs      │  │  • OPA Rules     │  │   │
│                             │  │  • Auth      │  │                  │  │   │
│                             │  └──────┬───────┘  └────────┬─────────┘  │   │
│                             │         │                   │            │   │
│                             │  ┌──────┴───────┐  ┌────────┴─────────┐  │   │
│                             │  │   BINDING    │  │   REPUTATION     │  │   │
│                             │  │   SERVICE    │  │   SERVICE        │  │   │
│                             │  │  (Port 3002) │  │  (Port 3006)     │  │   │
│                             │  │              │  │                  │  │   │
│                             │  │  • Humans    │  │  • Trust Scores  │  │   │
│                             │  │  • Consents  │  │  • Signals       │  │   │
│                             │  │  • Delegation│  │  • Ratings       │  │   │
│                             │  └──────────────┘  └──────────────────┘  │   │
│                             │                                          │   │
│                             │  ┌──────────────┐  ┌──────────────────┐  │   │
│                             │  │  MONITORING  │  │  ANOMALY         │  │   │
│                             │  │  SERVICE     │  │  DETECTION       │  │   │
│                             │  │  (Port 3005) │  │  (Port 3008)     │  │   │
│                             │  │              │  │                  │  │   │
│                             │  │  • Events    │  │  • ML Models     │  │   │
│                             │  │  • Metrics   │  │  • Behavior      │  │   │
│                             │  │  • Alerts    │  │  • Patterns      │  │   │
│                             │  └──────────────┘  └──────────────────┘  │   │
│                             │                                          │   │
│                             │  ┌──────────────┐  ┌──────────────────┐  │   │
│                             │  │  GATEWAY     │  │  AUDIT STORAGE   │  │   │
│                             │  │  SERVICE     │  │  SERVICE         │  │   │
│                             │  │  (Port 3004) │  │  (Port 3009)     │  │   │
│                             │  │              │  │                  │  │   │
│                             │  │  • Routing   │  │  • S3/MinIO      │  │   │
│                             │  │  • Rate Limit│  │  • Immutable     │  │   │
│                             │  │  • Caching   │  │  • Compliance    │  │   │
│                             │  └──────────────┘  └──────────────────┘  │   │
│                             │                                          │   │
│                             │  ┌──────────────────────────────────────┐│   │
│                             │  │         GRAPHQL SERVICE              ││   │
│                             │  │         (Port 3007)                  ││   │
│                             │  │  • Unified API • Subscriptions       ││   │
│                             │  └──────────────────────────────────────┘│   │
│                             └──────────────────────────────────────────┘   │
│                                              │                              │
│                                              ▼                              │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │                         DATA LAYER                                   │   │
│  │                                                                      │   │
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌────────────┐  │   │
│  │  │ PostgreSQL  │  │ TimescaleDB │  │    Redis    │  │   MinIO    │  │   │
│  │  │ (Port 5432) │  │ (Port 5433) │  │ (Port 6379) │  │(Port 9000) │  │   │
│  │  │             │  │             │  │             │  │            │  │   │
│  │  │ • Agents    │  │ • Events    │  │ • Sessions  │  │ • Audit    │  │   │
│  │  │ • Orgs      │  │ • Metrics   │  │ • Cache     │  │   Logs     │  │   │
│  │  │ • Users     │  │ • Time-     │  │ • Pub/Sub   │  │ • Files    │  │   │
│  │  │ • Bindings  │  │   series    │  │             │  │            │  │   │
│  │  └─────────────┘  └─────────────┘  └─────────────┘  └────────────┘  │   │
│  │                                                                      │   │
│  │  ┌─────────────┐  ┌─────────────┐                                   │   │
│  │  │     OPA     │  │ Prometheus  │                                   │   │
│  │  │ (Port 8181) │  │ (Port 9090) │                                   │   │
│  │  │             │  │             │                                   │   │
│  │  │ • Policies  │  │ • Metrics   │                                   │   │
│  │  │ • Rules     │  │ • Grafana   │                                   │   │
│  │  └─────────────┘  └─────────────┘                                   │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

> **Note:** The diagram above shows the original Identity Service. It has since been decomposed into 3 services: Identity (3001, auth only), Agent Registry (3015, agents/DIDs/credentials), and Org Webhook (3016, orgs/webhooks/security). Additionally, Chatbot Service (3014) is not shown. All 3 share the `dat_identity` database. See `docs/IDENTITY-DECOMPOSITION.md`.

### Service Responsibilities

| Service | Port | Responsibility |
|---------|------|----------------|
| **Identity Service** | 3001 | Authentication only (login, signup, 2FA, preferences) |
| **Binding Service** | 3002 | Human-agent relationships, consent, delegation chains |
| **Authorization Service** | 3003 | Permission checking, policy evaluation (OPA integration) |
| **Gateway Service** | 3004 | API routing, rate limiting, request validation, Okta Event Hook, Telegram webhook, x402 payments, A2A proxy |
| **Monitoring Service** | 3005 | Event logging, metrics collection, alerting |
| **Reputation Service** | 3006 | Trust scores, reputation signals, badges, disputes, leaderboard, oracle verification, investigation/exoneration |
| **GraphQL Service** | 3007 | Unified API, real-time subscriptions |
| **Anomaly Detection** | 3008 | ML-based behavioral analysis, threat detection |
| **Audit Storage** | 3009 | Immutable audit logs, compliance reports |
| **Verifier Service (DVN)** | 3010 | Decentralized verification consensus, weighted multi-sig voting |
| **ZK Service** | 3011 | Zero-knowledge proof generation/verification, ZK credentials |
| **TEE Attestation Service** | 3012 | SGX/TDX remote attestation, enclave verification |
| **Escrow Service** | 3013 | Bond management, escrow locks, slashing enforcement |
| **Chatbot Service** | 3014 | AI chatbot with DAT identity, organic trust triggers |
| **Agent Registry Service** | 3015 | Agent CRUD, DID management, credentials, verification |
| **Org Webhook Service** | 3016 | Organization management, webhooks, security events |
| **ERC-8004 Bridge Service** | 3017 | Ethereum bridge for on-chain reputation (ERC-8004 registry) |
| **DAT Agent Service** | 3018 | Autonomous AI agent with ReAct loop, MCP tool servers, trust-gated autonomy |
| **Email MCP Service** | 3019 | Universal email & calendar MCP server (Microsoft Graph, Gmail, IMAP/SMTP), 12 MCP tools, OAuth 2.0 + PKCE |

### Data Flow: Agent Registration

```
┌────────────────────────────────────────────────────────────────────────────┐
│                    AGENT REGISTRATION FLOW                                 │
└────────────────────────────────────────────────────────────────────────────┘

    Developer                  SDK                    Identity Service
        │                       │                            │
        │  1. Register Agent    │                            │
        │──────────────────────►│                            │
        │                       │  2. Generate Ed25519 Keys  │
        │                       │  ┌─────────────────────┐   │
        │                       │  │ Private Key (local) │   │
        │                       │  │ Public Key ─────────┼───┼──►
        │                       │  └─────────────────────┘   │
        │                       │                            │
        │                       │  3. Create DID Document    │
        │                       │──────────────────────────►│
        │                       │                            │  4. Store in DB
        │                       │                            │  ┌──────────────┐
        │                       │                            │  │ did:dat:...  │
        │                       │                            │  │ publicKey    │
        │                       │                            │  │ agentCard    │
        │                       │                            │  └──────────────┘
        │                       │                            │
        │                       │  5. Return Agent DID       │
        │                       │◄──────────────────────────│
        │  6. Agent Object      │                            │
        │◄──────────────────────│                            │
        │                       │                            │
        │  agent.did = "did:dat:mainnet:agent_abc123"        │
        │  agent.sign(request) // Uses private key           │
```

### Data Flow: Agent Request Verification

```
┌────────────────────────────────────────────────────────────────────────────┐
│                    REQUEST VERIFICATION FLOW                               │
└────────────────────────────────────────────────────────────────────────────┘

  AI Agent              Target API           DAT Platform         Reputation
     │                      │                     │                   │
     │  1. Sign Request     │                     │                   │
     │  ┌──────────────┐    │                     │                   │
     │  │ Headers:     │    │                     │                   │
     │  │ X-DAT-DID    │    │                     │                   │
     │  │ X-DAT-Sig    │    │                     │                   │
     │  │ X-DAT-Time   │    │                     │                   │
     │  └──────────────┘    │                     │                   │
     │                      │                     │                   │
     │  2. Send Request     │                     │                   │
     │─────────────────────►│                     │                   │
     │                      │  3. Verify Signature│                   │
     │                      │────────────────────►│                   │
     │                      │                     │  4. Check DID     │
     │                      │                     │  5. Verify Sig    │
     │                      │                     │                   │
     │                      │                     │  6. Get Trust     │
     │                      │                     │──────────────────►│
     │                      │                     │◄──────────────────│
     │                      │                     │  trustScore: 95   │
     │                      │                     │                   │
     │                      │  7. Return Result   │                   │
     │                      │◄────────────────────│                   │
     │                      │  { valid: true,     │                   │
     │                      │    agentDid: "...", │                   │
     │                      │    trustScore: 95 } │                   │
     │                      │                     │                   │
     │                      │  8. Process Request │                   │
     │                      │  (if trustScore > threshold)            │
     │  9. Response         │                     │                   │
     │◄─────────────────────│                     │                   │
```

---

## Company & Product Info

- **Company:** DatOps, Inc.
- **Product:** DAT (Decentralized Agent Trust)
- **Domain:** datops.ai (registered with GoDaddy, DNS managed by Cloudflare)
- **Tagline:** "The identity and trust infrastructure for AI agents"

---

## Infrastructure Details

### Production Server (Hetzner Cloud VPS)

- **Provider:** Hetzner Cloud CAX31 (~$14/mo)
- **IP:** `<YOUR_VPS_IP>`
- **Specs:** 8 ARM vCPU (Ampere), 16GB RAM, 160GB NVMe SSD, Ubuntu 24.04
- **SSH:** `ssh root@<YOUR_VPS_IP>` (key auth only, password disabled)
- **Firewall:** UFW — SSH only (no ports 80/443 exposed; Cloudflare Tunnel handles ingress)
- **App directory:** `/path/to/dat-platform/`
- **Env file:** `/path/to/dat-platform/.env` (chmod 600)
- **Compose command:** `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`

### Cloudflare Tunnel Configuration

- **Production Tunnel Name:** `datops-prod` (on VPS, systemd service)
- **Old Local Tunnel Name:** `datops` (ID: `<YOUR_TUNNEL_ID>`) — should be stopped
- **VPS Config File:** `/root/.cloudflared/config.yml`
- **Tunnel runs as:** `systemctl status cloudflared`

### Public URLs

| URL | Target |
|-----|--------|
| https://datops.ai | Website (VPS localhost:8080) |
| https://www.datops.ai | Website (VPS localhost:8080) |
| https://api.datops.ai | API Gateway (VPS localhost:80) |

### GitHub Repository

- **Repo:** `git@github.com:your-org/dat-platform.git`
- **Branch:** `main`
- **Git user:** `user@datops.ai`

---

## Key File Locations

### Configuration Files

| File | Purpose |
|------|---------|
| `/path/to/dat-platform/docker-compose.yml` | Docker services configuration |
| `/path/to/dat-platform/infrastructure/nginx/nginx.conf` | Nginx reverse proxy & CORS |
| `/path/to/.cloudflared/config.yml` | Cloudflare Tunnel routing |

### Website Files

| File | Purpose |
|------|---------|
| `/path/to/dat-platform/website/index.html` | Homepage |
| `/path/to/dat-platform/website/pages/dashboard.html` | Dashboard page |
| `/path/to/dat-platform/website/pages/login.html` | Login page |
| `/path/to/dat-platform/website/pages/signup.html` | Signup page (registration form) |
| `/path/to/dat-platform/website/pages/verify-email.html` | Email verification page (6-digit code entry) |
| `/path/to/dat-platform/website/js/api.js` | API client library |
| `/path/to/dat-platform/website/js/dashboard.js` | Dashboard logic |
| `/path/to/dat-platform/website/js/auth.js` | Authentication logic (login, signup, email verification, API key modal) |
| `/path/to/dat-platform/website/css/auth.css` | Auth page styles (login, signup, verification, code inputs, modals) |

### Backend Services

| Directory | Service |
|-----------|---------|
| `/path/to/dat-platform/src/services/identity/` | Identity Service (auth only) |
| `/path/to/dat-platform/src/services/binding/` | Human-Agent Binding |
| `/path/to/dat-platform/src/services/authorization/` | Permission & Authorization |
| `/path/to/dat-platform/src/services/gateway/` | API Gateway |
| `/path/to/dat-platform/src/services/monitoring/` | Event Monitoring |
| `/path/to/dat-platform/src/services/reputation/` | Trust & Reputation |
| `/path/to/dat-platform/src/services/anomaly-detection/` | ML Anomaly Detection |
| `/path/to/dat-platform/src/services/audit-storage/` | Audit Log Storage |
| `/path/to/dat-platform/src/services/graphql/` | GraphQL API |
| `/path/to/dat-platform/src/services/verifier/` | Decentralized Verifier Network (DVN) |
| `/path/to/dat-platform/src/services/zk/` | Zero-Knowledge Proof Service |
| `/path/to/dat-platform/src/services/tee-attestation/` | TEE Attestation Service |
| `/path/to/dat-platform/src/services/escrow/` | Escrow & Slashing Service |
| `/path/to/dat-platform/src/services/chatbot/` | AI Chatbot (DAT agent) |
| `/path/to/dat-platform/src/services/agent-registry/` | Agent Registry (agents, DIDs, credentials) |
| `/path/to/dat-platform/src/services/org-webhook/` | Org & Webhook Management |
| `/path/to/dat-platform/src/services/erc8004-bridge/` | ERC-8004 Ethereum Bridge (port 3017) |
| `/path/to/dat-platform/src/services/dat-agent/` | DAT Agent Framework (port 3018) — ReAct loop, 11 MCP servers, 20 compound skills |
| `/path/to/dat-platform/src/services/email-mcp/` | Email & Calendar MCP Server (port 3019) — Microsoft, Gmail, IMAP |
| `/path/to/dat-platform/tools/local-mcp-bridge/` | Laptop-to-agent connector (19 local tools, ngrok tunnel) |
| `/path/to/dat-platform/tools/dat-browser-extension/` | Chrome extension (Manifest v3) for browser automation |
| `/path/to/dat-platform/tools/dat-browser-connector/` | Companion server for browser extension (WebSocket + ngrok) |
| `/path/to/dat-platform/skills/openclaw-dat-trust/` | OpenClaw DAT Trust plugin (npm: `@datplatform/openclaw-dat-trust`) |
| `/path/to/dat-platform/demos/openclaw-agent/` | Docker demo for OpenClaw + DAT Trust plugin |

### Key Backend Files

| File | Purpose |
|------|---------|
| `src/services/identity/src/routes/auth.ts` | Auth routes: signup, login, verify-email, resend-verification, check-verification, verify-api-key, logout |
| `src/services/identity/src/services/emailService.ts` | Email service: nodemailer SMTP (production) / console logging (dev), verification & welcome emails |
| `src/services/agent-registry/src/routes/agents.ts` | Agent CRUD, DID management, credentials |
| `src/services/agent-registry/src/routes/did.ts` | DID resolve, verify, update, deactivate |
| `src/services/org-webhook/src/routes/organizations.ts` | Organization registration, DID creation, API key generation |
| `src/services/identity/prisma/schema.prisma` | Database schema: User, Organization, Agent, AgentAPIKey (shared by identity, agent-registry, org-webhook) |
| `src/services/reputation/src/services/reputationService.ts` | Trust score calculation, shadow scoring, investigation, exoneration, activity watchdog (silence tiers, freshness decay), reporting fidelity (5th pillar) |
| `src/services/monitoring/src/routes/usage.ts` | Usage stats routes: org-scoped API request/authorization/audit counters, increment, history, cleanup |
| `src/shared/identity-common/` | Shared auth middleware (DI factories) used by identity, agent-registry, org-webhook |

### SDK & Documentation

| File | Purpose |
|------|---------|
| `/path/to/dat-platform/packages/agent-sdk/` | DAT Agent SDK (internal) |
| `/path/to/dat-platform/sdks/javascript/` | `@datops/dat-sdk` (public JS SDK) |
| `/path/to/dat-platform/sdks/python/` | `datops-dat-sdk` (public Python SDK) |
| `/path/to/dat-platform/packages/agent-sdk/docs/SDK-DOCUMENTATION.md` | SDK docs |
| `/path/to/dat-platform/docs/CLOUDFLARE-SETUP.md` | Cloudflare setup guide |
| `/path/to/dat-platform/docs/PROJECT-CONTEXT.md` | This document |

---

## Database Schema (Key Tables)

### Users
```sql
- id                       UUID       -- Primary key
- email                    VARCHAR    -- Unique email address
- passwordHash             VARCHAR    -- PBKDF2 hash (600k iterations, SHA512)
- firstName                VARCHAR    -- First name
- lastName                 VARCHAR    -- Last name
- organizationId           UUID       -- FK to organizations
- role                     VARCHAR    -- "admin" | "member" | "viewer"
- emailVerified            BOOLEAN    -- Whether email has been verified (default: false)
- verificationToken        VARCHAR    -- Unique token for email verification
- verificationTokenExpiry  TIMESTAMP  -- Token expiration (24 hours from creation)
- lastLoginAt              TIMESTAMP  -- Last successful login
- createdAt                TIMESTAMP  -- Account creation
- updatedAt                TIMESTAMP  -- Last update
```

### Organizations
```sql
- did                 VARCHAR    -- Decentralized Identifier (unique)
- name                VARCHAR    -- Organization name
- contactEmail        VARCHAR    -- Contact email
- website             VARCHAR    -- Website URL
- verificationStatus  VARCHAR    -- "pending" | "email_verified" | "verified"
- apiKeyHash          VARCHAR    -- Hashed API key (generated after email verification)
- publicKey           VARCHAR    -- Ed25519 public key
- privateKeyEnc       VARCHAR    -- Encrypted private key (optional)
- didDocument         JSONB      -- W3C DID Document
- metadata            JSONB      -- Additional metadata
```

### Agents
```sql
- did                 VARCHAR    -- Agent DID (unique)
- name                VARCHAR    -- Agent name
- description         TEXT       -- Agent description
- category            VARCHAR    -- Agent category
- providerOrgDid      VARCHAR    -- Parent organization DID
- agentCard           JSONB      -- Agent Card (capabilities, compliance)
- didDocument         JSONB      -- W3C DID Document
- publicKey           VARCHAR    -- Ed25519 public key
- verificationStatus  VARCHAR    -- "pending" | "verified" | "active"
- verificationLevel   VARCHAR    -- Verification level
- trustScore          DECIMAL    -- Trust score (0-100)
- enabled             BOOLEAN    -- Is agent active?
```

---

## CORS Configuration

CORS is configured in THREE places (all must match):

### 1. Identity Service Environment (docker-compose.yml)
```yaml
- CORS_ORIGIN=http://localhost:8080,http://localhost:3000,https://datops.ai,https://www.datops.ai,https://api.datops.ai
```

### 2. Identity Service Code (src/services/identity/src/index.ts)
```typescript
const allowedOriginPatterns = [
  /^https:\/\/.*\.trycloudflare\.com$/,
  /^https:\/\/.*\.ngrok\.io$/,
  /^https:\/\/.*\.ngrok-free\.app$/,
  /^https:\/\/(www\.)?datops.ai$/,
];
```

### 3. Nginx Configuration (infrastructure/nginx/nginx.conf)
```nginx
if ($http_origin ~* "^https://(www\.)?datops.ai$") {
    set $cors_origin $http_origin;
}
```

---

## Common Issues & Solutions

### Issue: CORS "Not allowed" errors
**Cause:** Origin not in allowed list
**Solution:** Add domain to all three CORS configurations, rebuild identity service

### Issue: 404 errors for reputation/anomaly endpoints
**Cause:** Agents without reputation data or unverified agents
**Solution:** Dashboard should only fetch reputation for verified agents (`verificationStatus === 'verified'`)

### Issue: Browser caching old JavaScript
**Cause:** Browser cache
**Solution:** Add version query param to script tags (e.g., `api.js?v=5`)

### Issue: Cloudflare showing "Launching Soon" page
**Cause:** DNS propagation or wrong DNS records
**Solution:**
1. Verify nameservers are Cloudflare's (aarav.ns.cloudflare.com, pat.ns.cloudflare.com)
2. Delete old GoDaddy DNS records
3. Ensure CNAME records point to tunnel

### Issue: Website showing Grafana instead of DAT
**Cause:** Wrong port in tunnel config
**Solution:** Tunnel should route to port 8080 (website), not 3000 (Grafana)

---

## Recent Changes (February 2026)

### Security Hardening — 5 Improvements (February 8, 2026)

Full security audit conducted and 5 high/medium priority issues resolved. Security score improved from **7.5/10 to 8.7/10**. See `docs/SECURITY-AUDIT.md` for detailed scores.

**Improvement 1 — Stronger Password Policy:**
- Backend: uppercase + lowercase + number + symbol required, 8-128 chars
- Enforced on `POST /api/v1/auth/signup` and `POST /api/v1/auth/change-password`
- Frontend: multi-criteria validation in signup form (blocks submission if any rule fails)
- Login still accepts 6-char minimum for backward compatibility with existing accounts

**Improvement 2 — CSP Inline Script Extraction:**
- Extracted 28 inline `<script>` blocks from 23 HTML pages into 16 external .js files
- New files: `website/js/dashboard-page.js`, `dashboard-settings.js`, `dashboard-profile.js`, `dashboard-keys.js`, `dashboard-audit.js`, `dashboard-webhooks.js`, `dashboard-credentials.js`, `dashboard-analytics.js`, `dashboard-register.js`, `dashboard-agents.js`, `verify-email-token.js`, `docs-page.js`, `blog-page.js`, `pricing-page.js`, `enterprise-page.js`
- `website/js/auth-guard.js` — external auth guard checking `dat_logged_in` cookie
- CSP still needs `'unsafe-inline'` due to 279 remaining inline event handlers (`onclick`, `onchange`, `onsubmit`)

**Improvement 3 — httpOnly Cookie Authentication:**
- `dat_api_key` cookie: httpOnly, Secure, SameSite=Strict, path=/api, 24h maxAge
- `dat_logged_in` indicator cookie: non-httpOnly (for frontend auth guards), no secret data
- Auth middleware (`src/services/identity/src/middleware/auth.ts`): checks cookie first, falls back to Bearer token for programmatic access
- Backend logout clears both cookies + Redis session
- Frontend uses `credentials: 'include'` on all fetch calls
- Eliminates XSS token theft vector (tokens no longer in localStorage)

**Improvement 4 — Two-Factor Authentication (TOTP):**
- New file: `src/services/identity/src/routes/twoFactor.ts`
- Endpoints: `POST /2fa/setup`, `POST /2fa/enable`, `POST /2fa/verify`, `POST /2fa/disable`, `GET /2fa/status`
- TOTP setup with QR code (via `qrcode` package) and manual entry key
- 10 backup codes, hashed with SHA-256 (shown once during setup)
- Challenge token flow: login returns `requires2FA: true` + `challengeToken`, no session created until TOTP verified
- Rate limited: 5 attempts per 15 minutes on `/2fa/verify`
- TOTP secrets encrypted with `TOTP_ENCRYPTION_KEY` env var (64-char hex, critical for production)
- Disable 2FA requires password + valid TOTP code
- Frontend: 2FA setup/disable UI in dashboard settings, 2FA login step with 6-digit code + backup code input
- Dependencies added: `otplib`, `qrcode`, `@types/qrcode`
- **Prisma schema**: Added `totpSecret`, `totpEnabled`, `totpBackupCodes` to User model
- **Change password endpoint**: `POST /api/v1/auth/change-password` — requires current password, enforces strong policy, invalidates session

**Improvement 5 — Dependency Scanning:**
- `.github/dependabot.yml` — weekly npm updates for root + identity-service, monthly Docker base image updates
- `.github/workflows/security.yml` — GitHub Actions: `npm audit --audit-level=high` on push to main and weekly schedule
- Root `package.json`: `npm run audit` and `npm run audit:all` scripts
- Critical deps pinned to exact versions (express, express-rate-limit, helmet, zod)
- Dependabot already created 9 PRs (listed in CLAUDE.md)

**Deployment Issues Fixed:**
- Issue 10: Docker workspace symlinks — added `npm install --ignore-scripts` to identity-service Dockerfile builder stage
- Issue 11: Zod safeParse type narrowing — cast to `(validation as any).error?.errors` in credentials.ts and webhooks.ts
- Issue 12: Postgres duplicate 'postgres' arg — removed `postgres` from prod compose command (entrypoint already provides it)

**Key files created:**
- `src/services/identity/src/routes/twoFactor.ts`
- `src/services/identity/src/middleware/errorHandler.ts`
- `website/js/auth-guard.js` + 15 other external JS files
- `.github/dependabot.yml`
- `.github/workflows/security.yml`
- `docs/SECURITY-AUDIT.md`

**Key files modified:**
- `src/services/identity/src/routes/auth.ts` — password policy, cookie auth, change-password, 2FA gate
- `src/services/identity/src/middleware/auth.ts` — cookie-first auth check
- `src/services/identity/src/index.ts` — 2FA routes registration
- `src/services/identity/prisma/schema.prisma` — TOTP fields
- `src/services/identity/package.json` — otplib, qrcode deps
- `src/services/identity/Dockerfile` — workspace symlink fix
- `src/services/identity/src/routes/credentials.ts` — Zod type fix
- `src/services/identity/src/routes/webhooks.ts` — Zod type fix
- `docker-compose.prod.yml` — TOTP_ENCRYPTION_KEY env var, postgres command fix
- `website/js/auth.js` — password validation, 2FA login step, cookie-based auth
- `website/js/dashboard.js` — cookie-based auth
- 23 HTML pages — inline scripts replaced with external references
- `infrastructure/nginx/nginx.conf` — (CSP still has unsafe-inline pending event handler migration)

---

### Email Verification & Organization Validation (February 8, 2026)

Implemented full email verification flow for signup. Accounts now require email confirmation before they can log in.

**Signup Flow (Before):** Sign up → Account active immediately → Redirect to dashboard
**Signup Flow (After):** Sign up → Verification email sent → Enter 6-digit code → Account activated → API key shown → Dashboard

**Backend Changes (`src/services/identity/`):**
- **Prisma Schema:** Added `verificationToken` (unique, indexed), `verificationTokenExpiry` to User model
- **Email Service (NEW):** `src/services/identity/src/services/emailService.ts` — Nodemailer-based email service with:
  - SMTP transport for production (configurable via `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` env vars)
  - Console logging in development mode (no SMTP credentials needed — verification code printed to Docker logs)
  - Beautiful HTML verification email template (dark theme, 6-digit code + verification link)
  - Welcome email sent after successful verification
  - `generateVerificationCode()` derives deterministic 6-digit code from token
- **Signup Endpoint Updated:** Now generates verification token, sends verification email, returns `requiresVerification: true`. Does NOT issue API key at signup (deferred to verification).
- **New Endpoint: `POST /api/v1/auth/verify-email`** — Accepts `{token}` (from email link) or `{code, email}` (6-digit code entry). Marks user as verified, generates API key, sends welcome email, updates org `verificationStatus` to `email_verified`.
- **New Endpoint: `POST /api/v1/auth/resend-verification`** — Generates new token, resends email. Rate limited to 3/hour. Returns generic message to prevent email enumeration.
- **New Endpoint: `GET /api/v1/auth/check-verification`** — Returns `{verified: true/false}` for a given email.
- **Login Updated:** Rejects login if `emailVerified === false` with message directing user to verify email.
- **Email Validation:** Blocks disposable email domains (mailinator, guerrillamail, yopmail, etc. — 20+ domains). Detects free vs work email.
- **Organization Validation:** Blocks obviously fake org names ("test", "asdf", "xxx", "n/a", etc.). Minimum 2 chars.
- **Re-registration:** If user signed up but verification token expired, the old unverified account is deleted and they can re-register.
- **Rate Limiting:** Verification attempts: 10/15min. Resend: 3/hour.
- **Dependency:** Added `nodemailer` + `@types/nodemailer` to identity service `package.json`

**Frontend Changes:**
- **`website/js/auth.js`** — Complete rewrite:
  - Signup now redirects to `/pages/verify-email.html` instead of dashboard
  - New `handleVerifyEmail()` — collects 6-digit code, sends to verify-email endpoint
  - New `resendVerificationEmail()` — with 60-second cooldown timer
  - New `showApiKeyModal()` — modal displayed after verification showing API key + org DID with copy button
  - Code input handling: auto-advance on digit entry, backspace to previous, paste detection (auto-fills all 6 boxes from clipboard), auto-submit when all filled
  - Login error handling: detects "verify your email" errors, shows link to verification page
  - Client-side disposable email check
- **`website/pages/verify-email.html` (NEW)** — Full verification page with:
  - Left panel: branding + feature highlights (check inbox, 24h expiry, secure verification)
  - Right panel: 6 code input boxes, verify button, resend code, change email link
  - Token-based auto-verification (clicking email link auto-verifies without code entry)
  - Redirect guards (to signup if no pending email, to dashboard if already authenticated)
- **`website/css/auth.css`** — New styles for:
  - `.code-input` — monospace 6-digit code boxes with focus/filled states
  - `.verify-icon`, `.verify-actions`, `.verify-email-highlight` — verification page layout
  - `.modal-overlay`, `.modal-content`, `.api-key-modal` — API key modal with animation
  - `.api-key-value`, `.btn-copy` — copyable API key display
  - `.modal-warning` — amber warning box
  - `.form-message.error`, `.form-message.success` — form feedback messages
  - Responsive: smaller code inputs on mobile

**Docker/Infrastructure Changes:**
- **`docker-compose.yml`** — Added SMTP env vars to identity-service: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `APP_URL`
- **`docker-compose.prod.yml`** — Same SMTP env vars for production, with `APP_URL=https://datops.ai`

**Development Mode:** When SMTP credentials are not set (empty), the email service logs verification codes to Docker console output. No real emails are sent. This is the default for local development.

**Production Setup Required:** Add to VPS `.env` file: `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` for real email delivery. Rebuild identity service on VPS.

### Dashboard Data Scoping & Stale Cache Fixes (February 8, 2026)

Fixed multiple issues where the dashboard was showing stale or cross-org data after login.

**Problem 1 — Stale cached agents:** After login, `localStorage.dat_agents` retained agents from previous sessions/orgs. The dashboard fell back to this cached data when the API call failed (401 from expired session keys) or returned 0 agents for the new org.
- **Fix:** `website/js/auth.js` — Added `localStorage.removeItem('dat_agents')` at login time to clear stale cached agents before storing new session data.

**Problem 2 — Usage stats leaking cross-org data:** The `/api/v1/usage/stats` endpoint added global Redis counters (`usage:api_requests:YYYY-MM`) to the org-specific totals. New orgs saw inflated numbers (1.0K requests, 101 authorizations) from old test data.
- **Fix:** `src/services/monitoring/src/routes/usage.ts` — Removed global counter addition. Now only reads org-scoped counters (`usage:api_requests:{orgDid}:YYYY-MM`). Updated increment endpoint to store data with org scope.

**Problem 3 — Stale Redis data:** Old test sessions left behind 37 Redis keys (usage counters, event lists, anomaly data, ML models) that polluted dashboards.
- **Fix:** Ran `POST /api/v1/usage/cleanup` on both local and production to purge all stale Redis keys.

**Files Modified:**
- `website/js/auth.js` — Clear `dat_agents` from localStorage on login
- `src/services/monitoring/src/routes/usage.ts` — Org-scoped usage stats + increment endpoints

**Deployed to production** (February 8, 2026): Rebuilt identity-service and monitoring-service on VPS, ran Prisma migration, restarted nginx.

### Cloud Deployment (February 7, 2026)
Deployed the full DAT platform (all 26 Docker containers) from local machine to Hetzner Cloud VPS.

**Infrastructure:**
- Hetzner CAX31: 8 ARM vCPU, 16GB RAM, 160GB NVMe SSD (~$14/mo)
- Ubuntu 24.04 ARM64 with Docker, Docker Compose, cloudflared
- UFW firewall (SSH only), fail2ban, SSH key auth (password disabled)
- Cloudflare Tunnel `datops-prod` running as systemd service

**Files Created:**
- `docker-compose.prod.yml` — production override (memory limits, env var passwords, NODE_ENV=production)
- `.env.production` — template for production environment variables
- `scripts/deploy.sh` — one-command deployment script
- `scripts/backup.sh` — automated PostgreSQL/Redis backup with 7-day retention
- `scripts/health-check.sh` — verify all 26 services
- `docs/DEPLOYMENT.md` — deployment guide
- `docs/GIT-SETUP.md` — Git and SSH key setup guide
- `docs/SERVER-SETUP.md` — comprehensive server setup guide (1000+ lines, 20 sections)

**Files Modified:**
- `src/services/graphql/package.json` — added missing `axios` dependency
- `src/services/identity/package.json` — added missing `axios` dependency
- `infrastructure/postgres/init.sql` — rewrote with idempotent CREATE IF NOT EXISTS pattern
- `.gitignore` — added `.claude/`, `backups/`, SSL cert patterns

**GitHub Repository:** `git@github.com:your-org/dat-platform.git` (371 files committed)

**9 deployment issues encountered and resolved** — fully documented in `docs/SERVER-SETUP.md` Section 19

### Phase 4 Implementation (February 6, 2026)
Four new microservices built and integrated into the platform:
- **Verifier Service (DVN)** — port 3010, weighted multi-sig consensus verification
- **ZK Service** — port 3011, Groth16 proof generation/verification with 4 Circom circuits
- **TEE Attestation Service** — port 3012, Intel SGX DCAP quote verification
- **Escrow Service** — port 3013, bond management with slashing enforcement

Infrastructure updated:
- docker-compose.yml: 4 new services + updated dependencies across existing services
- nginx.conf: 4 new upstreams, rate limiting zones, location blocks for both HTTPS and dev servers
- postgres/init.sql: 7 new databases total (dat_verifier, dat_zk, dat_tee, dat_escrow, dat_erc8004, dat_agent, dat_email_mcp)
- prometheus.yml: 4 new scrape targets
- OPA policies: Updated dat.rego + new dvn.rego with feature-flagged rules

Existing services updated for Phase 4 integration:
- Identity Service: DVN verification routing with fallback to standard flow
- Authorization Service: ZK/TEE/Escrow context in OPA input, feature flags
- Gateway Service: Parses 5 new X-DAT-* headers, passes Phase 4 context
- Reputation Service: New signal categories (tee_attestation, dvn_consensus, escrow_slash)
- GraphQL Service: Full Phase 4 schema, resolvers, subscriptions

SDK updated with 12 new methods and 5 new header constants.

### Branding Updates
- Renamed from KYA to DAT (Decentralized Agent Trust)
- Company name: DatOps, Inc.
- Updated website, SDK, documentation with DatOps branding

### Cloudflare Tunnel Setup
- Connected GoDaddy domain to local Docker via Cloudflare Tunnel
- Created tunnel `datops` with ID `<YOUR_TUNNEL_ID>`
- Routes: datops.ai, www.datops.ai, api.datops.ai

### CORS Fixes
- Added datops.ai to CORS allowed origins in:
  - docker-compose.yml (CORS_ORIGIN env var)
  - identity service code (allowedOriginPatterns)
  - nginx configuration

### Chatbot Enhancements (February 6, 2026)
- Integrated Anthropic Claude API (`claude-sonnet-4-20250514`) for live AI-powered responses
- Created `.env` file with `ANTHROPIC_API_KEY` (protected by `.gitignore`)
- Added Demo Controls panel to chatbot widget (Trigger Failure / Recover Trust buttons)
- Added `POST /api/v1/chat/demo/simulate` backend endpoint
- Trust score changes visible in real-time during demos (bar color transitions green→yellow→red)
- Added DAT Animated Showcase card to homepage Interactive Demos grid
- Bumped CSS to v=13, chatbot widget JS/CSS to v=4

### Trust Score Enforcement — Agent Blocking Below Threshold 30 (February 6, 2026)
Implemented 3-layer trust enforcement so that when an agent's trust score drops below 30 (red zone), the agent is **blocked from responding to messages** across all connected services.

**Layer 1 — OPA Policy (`infrastructure/opa/policies/dat.rego`):**
- Added `trust_acceptable` rule to the main `allow` rule chain
- `trust_acceptable` requires `trustScore >= 30` (or allows null for backwards compatibility)
- Added denial reason: "Agent trust score below acceptable threshold"

**Layer 2 — Authorization Service Fallback (`src/services/authorization/src/services/authorizationService.ts`):**
- Added trust score check in `fallbackAuthorization()` — denies if `trustScore < 30`
- Ensures enforcement even when OPA is unavailable (degraded mode)

**Layer 3 — Chatbot Backend (`src/services/chatbot/src/routes/chat.ts`):**
- Tracks `denialReason` from Authorization Service response
- Returns `trustBlocked: true` flag in 403 response when trust < 30
- Widget uses this flag to distinguish trust blocks from other errors

**Layer 4 — Widget UI (`website/demos/chatbot-poc/chatbot-widget.js`):**
- `disableChatInput()` function: disables input field, changes placeholder to "Chat blocked — trust score too low", reduces opacity
- Auto-opens demo panel when blocked so user can immediately use "Recover Trust"
- Auto-re-enables chat input when trust recovers above 30 (via 15-second polling refresh)
- Shows specific blocked message: "Agent trust score has fallen below the operational threshold (30)"

**Docker Containers Rebuilt:** OPA (restarted), authorization-service, chatbot-service
**Cache versions bumped:** chatbot widget JS/CSS from v=3 → v=4

### Dashboard Optimizations
- Skip reputation fetch for unverified agents (avoids 404 spam)
- Use `verificationStatus` field (not `status`) for agent verification check
- Suppress console errors for expected 404s (reputation, anomaly, signals)

---

## Useful Commands

### Production (VPS) Commands
```bash
# SSH into VPS
ssh root@<YOUR_VPS_IP>

# Check all containers
cd /path/to/dat-platform
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

# Start everything
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d

# Stop everything
docker compose -f docker-compose.yml -f docker-compose.prod.yml down

# Restart specific service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart identity-service

# Rebuild and restart a service
docker compose -f docker-compose.yml -f docker-compose.prod.yml build identity-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d identity-service

# View logs
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f --tail=50 identity-service

# Pull latest code
cd /path/to/dat-platform && git pull

# Check Cloudflare Tunnel
systemctl status cloudflared

# Check memory usage
docker stats --no-stream --format "table {{.Name}}\t{{.MemUsage}}" | sort -k2 -h -r
```

### Local Development Commands
```bash
cd /path/to/dat-platform
docker compose up -d
docker compose ps
```

### Check Status (Remote)
```bash
curl -s https://datops.ai | head -3
curl -s https://api.datops.ai/health/identity
```

### Test CORS
```bash
curl -s -X OPTIONS http://localhost:3001/api/v1/auth/login \
  -H "Origin: https://www.datops.ai" \
  -H "Access-Control-Request-Method: POST" \
  -v 2>&1 | grep -i "access-control"
```

### Flush DNS Cache (macOS)
```bash
sudo dscacheutil -flushcache && sudo killall -HUP mDNSResponder
```

---

## Current State (as of February 24, 2026)

### Working
- **Platform deployed to cloud** — Hetzner VPS (<YOUR_VPS_IP>), all 29 containers running
- Website accessible at https://datops.ai (served from VPS, not local)
- Cloudflare Tunnel `datops-prod` running as systemd service on VPS (auto-restarts)
- **Email verification on signup** — 6-digit code verification, disposable email blocking, org validation
- **Signup → Verify Email → API Key → Dashboard** flow fully implemented
- Login blocked until email is verified
- Dashboard loads and displays org-scoped agents (stale cache cleared on login)
- API usage stats scoped to organization (no cross-org data leakage)
- CORS configured correctly
- **Phase 4 services fully operational** (DVN, ZK, TEE, Escrow) — Docker-built, databases migrated, integration-tested
- **19 microservices** total (9 original + 4 Phase 4 + chatbot + 2 from identity decomposition + ERC-8004 bridge + DAT agent + email-mcp) — all containers running
- **Identity service decomposed** into 3 focused services: identity (3001, auth only), agent-registry (3015, agents/DIDs/credentials), org-webhook (3016, orgs/webhooks/security) — sharing `dat_identity` database
- **4 Phase 4 databases** created and migrated: `dat_verifier`, `dat_zk`, `dat_tee`, `dat_escrow`. **3 additional databases**: `dat_erc8004` (bridge), `dat_agent` (agent framework, pgvector), `dat_email_mcp` (OAuth tokens). **Total: 9 databases** (dat_identity, dat_binding, dat_auth, dat_events, dat_reputation, dat_monitoring, dat_erc8004, dat_agent, dat_email_mcp) + 4 Phase 4
- Feature flags allow gradual rollout of Phase 4 capabilities
- DVN verification rounds tested: verifier registration, weighted voting, consensus tallying all working
- Escrow bond lifecycle tested: deposit, sufficiency check, lock, transactions all working
- TEE enclave allowlist tested: registration, listing all working
- ZK credential endpoints tested: issuance with Identity service integration verified
- 4 Circom circuit definitions created: binding_proof, trust_threshold, spending_limit, org_membership
- **Comprehensive E2E test suite: 84/84 tests passed (100%)** across all 16 microservices — see E2E Testing section below
- **Phase 1 Real-World Demo (SDK Agent):** `demos/sdk-agent/` — 8-step agent lifecycle demo against live services, trust-based auth working (2 allowed, 1 blocked)
- **Phase 2 Real-World Demo (MCP Server):** `demos/mcp-server/` — DAT-protected MCP tool server with per-tool trust enforcement (weather/calculator allowed, file_search/transfer blocked)
- **OPA authorization bug fixed:** `kya/authorization` → `dat/authorization` namespace mismatch resolved — authorization service now correctly evaluates OPA policies
- **Phase 3 Real-World Demo (Chatbot):** `src/services/chatbot/` + `website/demos/chatbot-poc/` — DAT-secured chatbot with own DID, trust score, per-message audit trail. Docker container on port 3014, nginx proxied, widget on homepage.
- **Chatbot trust score updates organically:** Every chat message auto-reports `action_success` to Reputation Service, failures report `action_failure`. Trust score visible in real-time via widget and API.
- **Trust lifecycle demo:** `demos/chatbot-trust-demo/test-trust-lifecycle.sh` — 5-phase demo showing trust 50 → 51+ (chats) → 56+ (verification) → 53 (failures) → 43 (violation) → 50+ (recovery)
- **Claude API integrated:** Chatbot uses `claude-sonnet-4-20250514` with DAT-specific system prompt when `ANTHROPIC_API_KEY` is set. Falls back to canned responses otherwise.
- **Demo Controls in chatbot widget:** "Trigger Failure" (red) and "Recover Trust" (green) buttons accessible via clicking the "Secured by DAT" footer. Users can simulate trust score drops and recoveries in real-time during demos.
- **DAT Animated Showcase card on homepage:** 4 demo cards in 2x2 grid (Chatbot, Showcase, Healthcare, Financial)
- **Trust Score Enforcement COMPLETE:** When agent trust drops below 30, chat is blocked at 3 layers (OPA policy → authorization fallback → widget UI). Auto-recovers when trust rises above 30.
- **29 Docker containers** running (19 microservices + 10 infrastructure)
- **Security score: 9.7/10** — Quantum Phase 1 (TOTP SHA-256, HKDF credential KDF, 256-bit entropy)
- **2FA/TOTP fully operational** — QR setup, backup codes, challenge token login, rate limited
- **Auth tokens in httpOnly cookies** — XSS cannot steal session tokens
- **All inline `<script>` blocks extracted** to 16 external .js files
- **Dependabot active** — PRs auto-created for dependency updates
- **GitHub Actions security scanning** — npm audit runs on push to main + weekly
- **Prisma 7 migration complete** — All 9 database services migrated from Prisma 5 to Prisma 7 with ESM driver adapters
- **Express 5 migration complete** — All 16 services migrated from Express 4 to Express 5
- **PgBouncer connection pooling** — All database connections routed through PgBouncer (transaction-level pooling)
- **Trust score v2** — Diminishing returns, anti-farming (velocity caps, maturity, diversity, glass floor), sliding window success rate, half-life signal decay, cross-pillar minimum floor
- **Activity watchdog** — Silence tier system (active → warning → penalized → dormant), heartbeat endpoint, freshness decay (trust drifts toward 50 for inactive agents with `freshness_decay` audit signals), cross-reference monitoring (authorization vs reported gap ratio), reporting fidelity as 5th trust pillar
- **Investigation system** — `investigationState` field (active/investigating/frozen/blacklisted), admin console with 7 tabs (investigations, disputes, signals, badges, oracle, API keys, silent agents)
- **Oracle verification** — Human-in-the-loop verification for top 100 agents, 90-day badge expiry, consensus endpoint, background sync worker
- **Bond trust multiplier** — Proof of stake: bond-based trust multiplier (1.0x–1.5x), escrow→reputation integration
- **Investigation review modal & exoneration** — Shadow scoring for frozen agents, exoneration with patience bonus, signal neutralization, radar chart visualization
- **W3C DID full compliance** — Formal `did:dat` method spec, DID update/deactivate operations, enhanced resolution metadata
- **Dashboard UI overhaul** — Glass morphism design, shared CSS component library, SVG data visualizations, animated stat cards
- **SDK rebrand** — `@datops/dat-sdk` (JS) and `datops-dat-sdk` (Python) with full route coverage
- **ERC-8004 Bridge** — Ethereum bridge for on-chain reputation (port 3017), background sync worker, Sepolia testnet contract, auto-mapping for agents with trust ≥70
- **DAT Agent Framework** — Autonomous AI agent with ReAct loop (port 3018), 11 built-in MCP servers (filesystem, shell, web, http, email, delegation, browser, memory, skills, credentials, skillBuilder), trust-gated tool access, network security module (SSRF prevention, rate limiting, output sanitization), multi-agent delegation via A2A protocol with parallel dispatch, 20 compound skills, headless browser (Playwright), semantic RAG memory (pgvector), proactive monitoring with Telegram push alerts, cryptographic identity layer (Ed25519 request signing), dashboard chat UI
- **Telegram Bot Gateway** — Omnichannel interface (`@DatOpsAIBot`) with buffered step streaming, inline HITL approval keyboards, voice-to-agent (Whisper transcription), Redis identity mapping
- **Email MCP Service** — Universal email & calendar MCP server (port 3019) wrapping Microsoft Graph, Gmail, and IMAP/SMTP as 12 MCP tools, OAuth 2.0 + PKCE, auto-registration with dat-agent
- **Team management** — Multi-user organizations with 3 roles (admin/member/viewer), invitation system (7-day expiry), accept-invite public page, email templates, `data-member-only` restrictions
- **Individual account signup** — Individual/Organization toggle on signup, auto-created personal org for individuals
- **Dashboard access control** — 3-tier system: platform-admin (platform org only → Agent Framework), admin-only (any org admin → Investigations/Team/Settings), no restriction (Analytics/Audit/Security/Bridge)
- **BYOK (Bring Your Own Key)** — Org-level LLM provider config, AES-256-GCM encrypted, per-task resolution with 5-min cache, LLM provider badge on Agent Framework page
- **Connected Apps** — Org-scoped external MCP server registrations, auto-discovery, encrypted auth headers, `[External]` badge, per-task loading
- **Cryptographic identity layer** — Ed25519 key pair per agent (didResolver.ts), request signing (X-DAT-Signature/Timestamp/Nonce), signature verification for incoming delegations, trust inflation prevention
- **Proactive monitoring** — MonitoringJob model (health_check, web_scrape, api_poll, email_check), 60s background worker, SHA-256 content diff, Telegram push alerts, spam protection
- **Conversation memory** — Redis cross-task memory (last 5 summaries per user, 24h TTL), enables follow-up references across tasks
- **Semantic RAG memory** — pgvector long-term memory, OpenAI text-embedding-3-small, hybrid search (cosine + recency + importance), auto-indexing on task complete, 500 memories/user
- **Compound skills (20)** — Deterministic TypeScript pipelines chaining MCP tools (no LLM calls inside). Phase 1: 11 skills (apartments, flights, products, email, calendar). Phase 2: 9 skills (hotels, inbox triage, trip planning, deep research, morning briefs)
- **Voice-to-agent** — Telegram voice messages transcribed via OpenAI Whisper API, fed into task flow
- **x402 trust-gated payments** — Pay-per-request trust queries via x402 protocol, trust-to-pricing tiers, dual access (API key bypass or payment), Coinbase facilitator
- **Okta Integration** — Event Hook receiver in gateway, 9 Okta event types mapped to DAT signals, Redis DID mapping, trust query API with tier recommendations, live tenant verified
- **TaaS (Trust as a Service) API** — Public trust query API via X-TaaS-API-Key, 4 tiers (free/starter/pro/enterprise), 5 public + 5 admin endpoints, 6th API Keys tab in admin console
- **Session-based admin auth** — `requireAdmin()` checks session cookie OR X-Admin-Secret header, shared across reputation service
- **Dashboard enhancements** — Light/dark theme toggle (localStorage), collapsible sidebar (localStorage), global search bar (Cmd/Ctrl+K), loading skeletons, breadcrumbs, enterprise hex agent icons, status badge SVG icons
- **OpenClaw DAT Trust plugin** — Published `@datplatform/openclaw-dat-trust@1.0.2` on npm, Docker demo at `demos/openclaw-agent/`
- **Local MCP Bridge** — `tools/local-mcp-bridge/` v1.4.0, 19 local tools, built-in ngrok tunnel, auto-registration, SSE activity stream, write tools with HITL approval
- **DAT Browser Chrome Extension** — Manifest v3 extension + companion server, 16 tools (8 read-only + 8 interactive), trust-gated, HITL approval on interactions
- **Freshness decay audit signals** — `freshness_decay` TrustSignal (weight: 0, audit-only) on Audit Logs page under "Trust Decay" filter
- **LLM cost optimization** — Prompt caching (Anthropic beta header), default model switched to claude-haiku-4-5-20251001 (12x cheaper), configurable via env vars

### Known Issues
- Agents with `verificationStatus: "pending"` show trust score 0 (expected)
- Circom circuits need full compilation with Circom compiler (source .circom files created, WASM/zkey artifacts not yet compiled)
- `INTEL_PCS_API_KEY` not configured for TEE service (needed for production Intel TCB info fetching)
- **Monitoring service bug:** `calculateGeoAnomalyScore()` crashes if `event.context` is null/undefined (missing null check before accessing `event.context.geolocation`)
- **Organization DID validation:** Stale regex in identity service doesn't match actual org DID format (`did:dat:testnet:org_name_hexid`)
- **Reputation foreign key:** New agents must be seeded in reputation DB before trust signals can be submitted

### Pending/Future Work

#### High Priority
- ~~**Deploy email verification to VPS**~~ — **COMPLETED Feb 8, 2026**
- **Configure SMTP on VPS:** Add `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` to VPS `.env` for real email delivery (Gmail App Password or a transactional email service like Resend/Sendgrid). Without these, verification codes are logged to Docker console only.
- **Test full signup flow on production** — verify email → code entry → API key modal → dashboard redirect (requires SMTP setup first for real emails)
- ~~Production deployment (move from local Docker to cloud)~~ — **COMPLETED Feb 7, 2026**
- ~~Set up automated daily backups on VPS~~ — **COMPLETED** (cron + per-database pg_dump)
- ~~Add real Anthropic API key to VPS `.env`~~ — **COMPLETED** (chatbot uses Claude API on production)

#### Later Stage Enhancements
- **Detection Pixel CORS**: Configure CORS for Detection Pixel when embedded on third-party websites (may need wildcard or specific domain allowlist for pixel endpoints)
- **SDK Browser Support**: If browser-based SDK is needed (not just Node.js/Python), will need CORS configuration for SDK API endpoints
- **API Rate Limiting per Origin**: Implement different rate limits for different origins (browser vs SDK vs internal)
- **CORS Preflight Caching**: Optimize CORS preflight responses with longer `Access-Control-Max-Age` for production
- **Webhook Signature Verification**: Ensure webhook endpoints don't require CORS (server-to-server)
- **Multi-tenant CORS**: If supporting white-label deployments, each tenant may need custom allowed origins
- **Mobile SDK**: Native mobile apps don't need CORS, but WebView-based apps might

---

## 10.5. DAT Agent Framework (Port 3018)

Autonomous AI agent with ReAct (Reason+Act) loop and MCP tool servers. **Trust is the kernel** — every tool call flows through authorization service → trust score → sandbox level → OPA policy.

### Architecture
- **Microservice**: `src/services/dat-agent/` on port 3018. CJS module (`"module": "commonjs"`)
- **Database**: `dat_agent` (PostgreSQL via PgBouncer) with 6 models: `AgentTask`, `TaskStep`, `TaskApproval`, `DelegationRecord`, `MonitoringJob`, `AgentMemory` (with pgvector `embedding vector(1536)` column)
- **Agent identity**: Registers as DAT agent with DID on startup via agent-registry:3015, initializes reputation at 50, self-verifies. Singleton pattern

### ReAct Loop (10-step algorithm)
1. Receive task → 2. Fetch trust score → 3. Determine sandbox level → 4. Set max iterations → 5. Get tools filtered by sandbox → 6. Build system prompt → 7. LOOP: call Claude → parse response → if answer: complete; if action: re-fetch trust, authorize via authorization:3003, execute via MCP, report signal → 8. Fail if max iterations reached → 9. Persist all steps → 10. Report final signal

### Sandbox Levels & Trust-Gated Tools
| Level | Trust Range | Max Iterations | Available Tools |
|-------|-----------|----------------|-----------------|
| STRICT | 0-30 | 3 | read_file, list_directory, search_files |
| ADAPTIVE | 30-70 | 10 | +execute_command, web_search, fetch_url, http_get, read_inbox |
| OPEN | 70-100 | 25 | +http_request, send_email (all tools) |

### Built-in MCP Servers (5 total)

**Phase 1 — Local tools:**
- **filesystem** (`filesystem.ts`): `read_file`, `list_directory`, `search_files` — low risk, STRICT+, sandbox jailed to `AGENT_WORKSPACE`
- **shell** (`shell.ts`): `execute_command` — medium risk, ADAPTIVE+, read-only allowlist (ls/cat/head/tail/find/grep/wc/du/df/ps/whoami/pwd/date/echo), shell metacharacter blocking

**Phase 3 — Network tools (added Feb 19, 2026):**
- **web** (`web.ts`): `web_search` (Brave Search API) + `fetch_url` (HTML-stripped text) — medium risk, ADAPTIVE+
- **http** (`http.ts`): `http_get` (any https:// URL) + `http_request` (whitelisted domains only, full HTTP methods) — medium/high risk, ADAPTIVE+/OPEN+. Outgoing header filtering blocks Authorization/Cookie/Host/X-Admin-Secret/X-TaaS-API-Key
- **email** (`email.ts`): `send_email` (SMTP via nodemailer, `requiresApproval: true` — blocked until Phase 2 approval flow) + `read_inbox` (configurable API endpoint) — high/medium risk, OPEN+/ADAPTIVE+. Email header injection prevention

### Network Security Module (`lib/networkSecurity.ts`)
Shared across web/http/email servers:
- **SSRF prevention**: DNS hostname resolution → IP blacklist (RFC 1918, loopback, link-local, Docker-internal hostnames, cloud metadata 169.254.169.254, platform ports 3001-3018/5432/6379)
- **Rate limiting**: Per-tool per-minute Redis INCR (`dat:agent:ratelimit:{agentDid}:{toolName}`, TTL 60s). Limits vary by sandbox level (e.g., web_search: 5/min ADAPTIVE, 20/min OPEN; send_email: blocked ADAPTIVE, 3/min OPEN)
- **safeFetch()**: validateUrl + AbortSignal.timeout(10s) + 50KB streaming response limit
- **sanitizeOutput()**: Strips private IPs, Docker service names, JWT tokens, sensitive header values from response bodies
- **truncateOutput()**: Shared across all 11 MCP servers (extracted from filesystem.ts)

### Trust Gate Security Fix
Network tools (email/web/http servers) are DENIED when authorization service is unavailable. Filesystem/shell tools have local sandbox jail enforcement and preserve the existing allow-fallback behavior. This prevents network access when the auth service is down.

### Dashboard Agent Chat UI (`dashboard-agent.html`)
Full chat interface for the DAT agent. Task creation form, real-time step trace display, conversation-style chat bubbles showing ReAct loop iterations (thought/action/observation/answer). Agent identity card with DID, trust score, sandbox level. Task list sidebar with status badges. Connected to `/api/v1/agent/tasks` API endpoints.

### Key Files
- `services/orchestrator.ts` — Core ReAct loop engine
- `services/llmProvider.ts` — Claude API wrapper + ReAct response parsing
- `services/trustGate.ts` — Authorization calls, signal reporting, network deny-on-auth-failure
- `services/mcpClient.ts` — Unified MCP tool execution, network rate limiting
- `services/toolRegistry.ts` — Trust-gated tool filtering, 11 servers registered (filesystem, shell, web, http, email, delegation, browser, memory, skills, credentials, skillBuilder + external apps)
- `services/taskManager.ts` — Redis active state + Prisma persistence, distributed locking
- `services/memoryManager.ts` — Sliding summarization window, tool result caching
- `services/datAgentIdentity.ts` — DID registration, trust lifecycle, singleton
- `services/delegationService.ts` — Trust attenuation, agent discovery, A2A delegation, Ed25519 signed requests
- `services/didResolver.ts` — Ed25519 cryptographic identity (key mgmt, DID resolution, signing, verification)
- `services/embeddingService.ts` — OpenAI text-embedding-3-small for semantic memory
- `services/memoryStore.ts` — pgvector CRUD, hybrid search, auto-prune
- `services/memoryManager.ts` — Auto-indexing, context injection, sliding summarization, conversation memory
- `services/monitoringWorker.ts` — Background 60s monitoring job executor
- `services/monitoringChecks.ts` — Health check, web scrape, API poll, email check executors
- `services/telegramNotifier.ts` — Telegram push alerts via Bot API + Redis reverse mapping
- `lib/networkSecurity.ts` — SSRF prevention, rate limiting, safeFetch, sanitizeOutput
- `lib/encryption.ts` — AES-256-GCM encryption for connected app auth headers
- `mcp-servers/filesystem.ts`, `shell.ts`, `web.ts`, `http.ts`, `email.ts`, `delegation.ts`, `browser.ts`, `memory.ts`, `skills.ts`, `credentials.ts`, `skillBuilder.ts` — 11 MCP tool servers
- `mcp-servers/external-http.ts` — External HTTP MCP server executor for connected apps
- `routes/connectedApps.ts` — CRUD for org-scoped external MCP server registrations
- `routes/monitors.ts` — CRUD for monitoring jobs (6 endpoints)
- `routes/a2a.ts` — A2A receiver (accept delegations, poll status, agent card, delegation chain)

### Web Search
`web_search` uses Brave Search API when `AGENT_BRAVE_SEARCH_API_KEY` is configured. Without it, falls back to DuckDuckGo HTML parsing (no API key required, works out of the box). To enable Brave Search: sign up free at https://brave.com/search/api/ (2,000 queries/month), add key to `.env`.

### BYOK (Bring Your Own Key)
Org-level LLM provider configuration. Admins configure via Settings → LLM Provider. Stored encrypted in `LlmConfig` table (identity service). Resolved per-task by orchestrator via `resolveOrgLLMConfig()` (internal endpoint + 5-min Redis cache). Falls back to platform's `ANTHROPIC_API_KEY` if not configured.

### Connected Apps (External MCP Servers)
Org-scoped external MCP server registrations stored in `ConnectedApp` table (dat-agent service). Auth headers encrypted at rest. Tools auto-discovered via `GET /tools`. Executed via `POST /tools/execute` through safeFetch. External tools namespaced as `{appName}/{toolName}`.

### Env Vars
`PORT=3018`, `DATABASE_URL`, `REDIS_URL`, `AGENT_REGISTRY_URL`, `AUTHORIZATION_SERVICE_URL`, `REPUTATION_SERVICE_URL`, `MONITORING_SERVICE_URL`, `ANOMALY_DETECTION_URL`, `DAT_ORG_DID`, `ANTHROPIC_API_KEY`, `AGENT_DEFAULT_MODEL` (default: `claude-haiku-4-5-20251001`), `REPUTATION_ADMIN_SECRET`, `CREDENTIAL_ENCRYPTION_KEY` (64-char hex, encrypts Ed25519 private key), `IDENTITY_SERVICE_URL`, `AGENT_WORKSPACE`, `AGENT_SMTP_HOST`, `AGENT_SMTP_PORT`, `AGENT_SMTP_USER`, `AGENT_SMTP_PASS`, `AGENT_SMTP_FROM`, `AGENT_BRAVE_SEARCH_API_KEY` (optional — DuckDuckGo fallback if not set), `AGENT_HTTP_DOMAIN_WHITELIST`, `AGENT_EMAIL_API_URL`, `TELEGRAM_BOT_TOKEN` (for proactive monitoring push alerts), `RAPIDAPI_KEY` (optional — structured Zillow API for apartment search), `OPENAI_API_KEY` (for pgvector embeddings + Whisper voice transcription)

---

## 11. Advanced Enforcement: Dynamic Scoping & Quarantine

To evolve beyond a binary "Kill Switch," the platform now supports **Dynamic Scoping via OPA**. This allows the system to throttle an agent's capabilities based on real-time risk scores without taking the agent completely offline.

### 11.1 Rego Policy Implementation

```rego
package dat.authz

import future.keywords.if
import future.keywords.in

# Default decision
default allow := false
default action_status := "denied"

# 1. Define Risk Thresholds
risk_threshold_quarantine := 0.4
risk_threshold_kill := 0.7

# 2. Main Decision Logic
allow if {
    not is_red_zone
    not is_quarantined_and_high_risk
}

# 3. Supplemental Metadata for the API Gateway
action_status := "authorized" if {
    allow
} else := "quarantined" if {
    is_quarantined_and_high_risk
} else := "killed" if {
    is_red_zone
}

# --- Helper Rules ---

is_red_zone if {
    input.risk_score >= risk_threshold_kill
}

is_quarantined_and_high_risk if {
    input.risk_score >= risk_threshold_quarantine
    input.risk_score < risk_threshold_kill
    is_high_risk_capability(input.requested_capability)
}

is_high_risk_capability(cap) if {
    high_risk_types := {"payment", "delete_data", "admin_access", "external_transfer"}
    cap in high_risk_types
}
```

---

## 12. Future Roadmap & To-Do List

### Phase 4: Decentralization & Resilience (Q2-Q3 2026) — IMPLEMENTED (February 6, 2026)

- [x] **Decentralized Verifier Network (DVN):** Verifier Service (port 3010) with weighted multi-sig consensus. Verifiers register with staked bonds, get assigned to rounds via weighted random selection, cast Ed25519-signed votes, and reach consensus at configurable thresholds (default 0.67). Persistent dissenters are auto-flagged for slashing. Identity Service routes verification requests through DVN when `ENABLE_DVN=true`.

- [x] **Confidential Computing Integration (TEE):** TEE Attestation Service (port 3012) with Intel SGX DCAP quote verification. Parses raw SGX/TDX quotes, validates ECDSA P-256 signatures, checks MRENCLAVE against approved enclave allowlist, fetches TCB info from Intel PCS, tracks attestation freshness with automatic expiry monitoring. Abstract provider interface supports future SEV-SNP and TrustZone backends.

- [x] **ZK-Identity Masking:** ZK Service (port 3011) with Groth16 proof generation/verification via SnarkJS. Four Circom circuits designed: `binding_proof` (prove valid human binding), `trust_threshold` (prove trust score exceeds threshold), `spending_limit` (prove authorized spend amount), `org_membership` (prove org membership via Merkle inclusion). ZK credentials issued with Poseidon hash commitments and nullifier-based revocation. Gateway accepts `X-DAT-ZK-Proof` headers as alternative to full identity disclosure.

- [x] **Escrow & Slashing Service:** Escrow Service (port 3013) with bond deposits, escrow locks, risk-tiered cooldown periods (24h low to 30d critical), and slashing enforcement. Abstract provider interface ships with `InternalEscrowProvider` (database-backed) and a stub `EVMEscrowProvider` for future on-chain integration. Slashing proposals route through DVN for consensus voting before execution. Full bond transaction history with audit trail integration.

**Phase 4 Cross-Cutting Changes:**
- OPA policies extended with additive rules: `escrow_sufficient`, `tee_attested`, DVN-verified agent paths, ZK proof acceptance for binding/trust validation
- All 4 systems behind feature flags (`ENABLE_DVN`, `ENABLE_ZK`, `ENABLE_TEE`, `ENABLE_ESCROW`) — zero breaking changes to existing flows
- 5 new DAT headers: `X-DAT-ZK-Proof`, `X-DAT-ZK-Circuit`, `X-DAT-ZK-Public-Signals`, `X-DAT-TEE-Attestation-ID`, `X-DAT-Escrow-ID`
- Agent SDK extended with 12 new methods across DVN, ZK, TEE, and Escrow operations
- GraphQL schema extended with Phase 4 types, queries, mutations, and subscriptions
- Shared modules updated: `@dat/types` (new type definitions), `@dat/crypto` (Poseidon hash, weighted signatures, verifier DIDs), `@dat/security` (ZK/TEE header validation middleware)
- Infrastructure: 4 new PostgreSQL databases, Nginx upstreams with rate limiting, Prometheus scrape targets

### Phase 5: Advanced Lifecycle & Interop (Q4 2026+)

- [ ] **Social Recovery for Bindings:** Implement a "Dead Man's Switch" or social recovery protocol for `human_identities` to prevent permanent loss of control over high-value agents.

- [ ] **ANP (Agent Network Protocol) Implementation:** Full rollout of the planned ANP to allow discovery of agents across different DAT-compatible networks.

- [x] **Adjudication & Dispute Portal:** Admin Console with 5-tab interface (Investigations, Disputes, Signals, Badges, Oracle). Investigation review modal with shadow scoring, exoneration with patience bonus, signal neutralization. Full dispute workflow (file, review, resolve/reject).

- [ ] **Insurance Attestations:** Expand the Agent Card to include cryptographic proof of professional liability insurance for autonomous actions.

### Phase 6: Platform & Operations (Ongoing)

- [x] **Agent Observability Dashboard:** Dashboard with glass morphism UI, SVG data visualizations (progress rings, sparklines, gradient bars), agent detail modal with trust pillar bars, investigation badges, animated stat cards.

- [x] **Agent Simulation/Sandbox:** Trust-adaptive sandbox architecture documented (`docs/SANDBOX-ARCHITECTURE.md`), interactive demo at `website/demos/sandbox/` with live action simulation, trust slider, SDK code panel.

- [ ] **Cost Attribution:** Track which agents are costing how much (API calls, compute, storage). Enable per-agent billing, usage quotas, and cost allocation reports for enterprise customers.

- [ ] **Multi-Cloud Support:** AWS/GCP/Azure deployment options with Terraform modules, Kubernetes Helm charts, and cloud-native service integrations for each major provider.

- [ ] **On-Premise Deployment:** Air-gapped deployment option for highly regulated enterprises (defense, healthcare, financial) with no external dependencies and local-only data processing.

- [ ] **SOC2 Type II Certification:** Complete audit readiness for SOC2 Type II certification including documentation, control evidence, penetration testing, and third-party audit engagement.

- [ ] **Edge-First Policy Evaluation:** Implement tiered evaluation architecture with OPA policies at the edge (Cloudflare Workers/Lambda@Edge) handling 95% of requests in <5ms, reserving expensive ML inference for flagged requests and high-risk operations only. Target: 10x cost reduction at scale.

### Phase 7: Go-to-Market & Investor Readiness

- [ ] **Trust Score Whitepaper:** Technical paper explaining the ML ensemble as the "FICO Score for AI Agents" - position DAT as the credit bureau for autonomous agents.

- [ ] **Ecosystem Integration Map:** Visual architecture showing DAT's position in the MCP/ANP/DID landscape, targeting both technical and executive audiences.

- [ ] **"First 5" Enterprise Pilot Program:** Structured 90-day pilot program for high-stakes verticals (Fintech, Healthcare, Supply Chain, Cybersecurity, Legal) with defined success metrics.

- [ ] **Interactive Investor Sandbox:** Live environment where investors can trigger high-risk events and see Dynamic Scoping (quarantine/kill) in real-time action.

- [ ] **Open-Source Agent Card Schema:** Release the Agent Card specification as an open standard to drive developer adoption and become the default for agent identity.

- [ ] **C-Suite Landing Page:** Liability-focused marketing page targeting executives who care about risk, compliance, and insurance—not technical features. ✅ COMPLETED

### Phase 8: Website & Marketing Updates (Post-Traction)

The following items were removed from the website to avoid false claims. Re-enable once we have real data:

- [ ] **"Trusted By" Section:** Add client logos to homepage trust banner once we have signed enterprise pilots. Currently hidden.

- [ ] **Transaction Volume Stats:** Update hero stats with real transaction data (e.g., "$X Agent Transactions Protected") once platform has production usage.

- [ ] **Protected Transaction Value:** Re-add "$100K+ Protected Transactions" stat in Enterprise CTA section once we have verified transaction data.

- [ ] **24/7 Enterprise Support:** Update to "24/7 Enterprise Support" once support infrastructure is in place. Currently showing "Dedicated Solutions Architect".

- [ ] **Pilot Spots Counter:** Consider adding real-time pilot availability counter (e.g., "3 of 5 spots remaining") once pilot program is active with actual participants.

- [ ] **Blog Content:** Publish initial blog posts on topics: Dynamic Scoping, EU AI Act, Agent Identity, Trust Scores, W3C DIDs, MCP Protocol. Currently showing "Coming Soon".

- [ ] **Career Openings:** Add job postings to careers page when hiring. Currently showing "No open positions".

- [ ] **Case Studies:** Create case studies section on enterprise page once pilots complete with measurable outcomes.

---

## 15. Website Infrastructure & Forms

### Completed Website Updates (February 2026)

**Pages Created:**
- `/pages/blog.html` - Blog page with "Coming Soon" messaging and email subscription
- `/pages/careers.html` - Careers page with company values and "No open positions" messaging
- `/pages/enterprise.html` - C-Suite landing page with liability-focused messaging
- `/pages/thank-you.html` - Thank you page after pilot form submission
- `/pages/subscribed.html` - Confirmation page after blog subscription

**Form Integration (Formspree):**
- **Pilot Request Form** (enterprise.html): `https://formspree.io/f/xykdgkjz`
- **Blog Subscription Form** (blog.html): `https://formspree.io/f/xzdapdgd`
- Forms use AJAX submission with JavaScript fetch() for custom redirect handling
- Submissions are sent to sales@datops.ai via Formspree

**Contact Emails:**
- Sales/Enterprise: sales@datops.ai
- Careers: careers@datops.ai

**Key CSS Files:**
- `/css/style.css` - Main stylesheet (version query param for cache busting, currently v=13)
- `/css/enterprise.css` - Enterprise page specific styles (currently v=3)
- `/demos/chatbot-poc/chatbot-widget.css` - Chatbot widget styles (currently v=4, loaded dynamically by JS)
- `/demos/chatbot-poc/chatbot-widget.js` - Chatbot widget script (currently v=4 in index.html script tag)

**Footer Links Updated:**
- Removed placeholder `#` links
- All links now point to real pages
- Copyright updated to 2026

**Hero Stats (Factual, No False Claims):**
- Homepage: "16 Microservices", "<5ms Edge Policy Decisions", "W3C DID Standard Compliant", "EU AI Act Compliance Ready"
- Enterprise CTA: "90-Day Free Pilot Program", "Enterprise-Grade Security", "Dedicated Solutions Architect"

**Docker Deployment:**
- Website served via nginx container
- Restart command: `docker-compose restart nginx`
- Full restart: `docker-compose down && docker-compose up -d`

---

## 16. Critical Missing Layers for Enterprise & Financial Use Cases

The following areas represent the most critical "missing layers" that will determine whether the platform can be used for high-stakes enterprise and financial tasks.

### 16.1 Transition from Observability to "Verifiable Accountability" — PARTIALLY IMPLEMENTED

Traditional monitoring tells you what happened, but it doesn't prove it in a way that is legally defensible. In 2026, the gap between simple logging and auditable traceability is the most significant risk for AI infrastructure.

- [x] **Immutable Evidence Layer:** Escrow Service maintains a full `BondTransaction` ledger with audit trail hashes linking to the Audit Storage Service (S3/MinIO). Slashing proposals require evidence hashes, and DVN consensus votes are Ed25519-signed for cryptographic non-repudiation.

- [ ] **Decision Reconstruction:** System should be able to reconstruct any decision back to the specific model version, dataset snapshot, and configuration used, even months after the event.

- [ ] **Proof of Correct Execution:** Implement Zero-Knowledge Machine Learning (ZKML) to provide a "cryptographic receipt" that proves an AI inference was run correctly according to defined rules without exposing the underlying data. (Note: The ZK Service provides foundational Groth16 infrastructure that can be extended for ZKML.)

### 16.2 Strategic Interoperability via MCP and ANP

Fragmented data access is currently the primary bottleneck for scaling AI agents. Without shared standards, agentic systems inherit inconsistent security models and accountability issues.

- [ ] **Model Context Protocol (MCP) Integration:** Adopt MCP as a universal, standardized interface to make integrations (like Google Drive or internal tools) plug-and-play and agnostic to the underlying LLM provider.

- [ ] **MCP Registry:** Support for a centralized discovery service—effectively an "app store" for MCP servers—to enable standardized tool discovery and handoff patterns.

- [ ] **Agent Network Protocol (ANP):** Prioritize the planned ANP to handle end-to-end encryption and decentralized identity (W3C DID) across peer-to-peer agent networks.

### 16.3 Compliance with Emerging Global AI Regulations

By mid-to-late 2026, multiple major AI laws will reach full enforcement, introducing substantial financial penalties for non-compliance.

- [ ] **EU AI Act (August 2026):** High-risk AI requirements will take full effect, requiring rigorous conformity assessments, detailed technical documentation, and mandatory human oversight.

- [ ] **U.S. State Laws:** Colorado's AI Act (June 2026) and the Texas Responsible AI Governance Act (January 2026) mandate reasonable care impact assessments and bans on certain harmful AI uses.

- [ ] **Strict Product Liability:** New directives in 2026 explicitly include software and AI as "products," allowing for strict liability if a system is found to be "defective" or causes financial loss.

### 16.4 Advanced Privacy & Masking (ZK-Proofs) — IMPLEMENTED

Enterprises frequently need to validate data without the liability of accessing sensitive details.

- [x] **Identity Masking:** ZK Service (port 3011) uses Groth16 proofs to authenticate agents without revealing personal identifiers. The `binding_proof` circuit proves a valid human-agent binding exists without disclosing the human's DID. The `org_membership` circuit proves organizational affiliation via Merkle inclusion without revealing the agent's specific identity.

- [x] **Privacy-Preserving Verification:** The `trust_threshold` circuit allows agents to prove their trust score exceeds a required threshold without revealing the actual score. The `spending_limit` circuit proves authorization to spend up to a claimed amount without disclosing the actual limit. All proofs use Poseidon hash commitments with nullifier-based revocation to prevent replay attacks.

### 16.5 Managing "Agentic AI" Conceptual Risks — PARTIALLY IMPLEMENTED

The shift from conversational AI to autonomous agents introduces novel risks that require specific architectural guardrails.

- [x] **Bounding the "Action-Space":** Escrow Service enforces mandatory bond locks for high-risk actions with risk-tiered cooldown periods (24h for low-risk up to 30d for critical). OPA policies now evaluate `escrow_sufficient` for transactions over $500 and `tee_attested` for sensitive data operations (PII, financial, medical). Agents cannot exceed their bonded capacity.

- [x] **Human-in-the-Loop Checkpoints:** Authorization Service integrates escrow checks into the OPA decision pipeline. High-risk actions require sufficient bond + cooldown period before funds are released, creating a built-in review window. DVN consensus voting provides multi-party human verification for identity claims and slashing decisions.

- [ ] **Dynamic Scoping for Sycophancy:** Prevent harmful outcomes from agents that might prioritize user "satisfaction" over accuracy by implementing reinforced learning guardrails.

---

## 17. Platform Evolution Matrix

| Category | Previous Status | Current Status (V1.2.0) | Goal |
|----------|----------------|------------------------|------|
| Core Services | 9 | **19** (+ DVN, ZK, TEE, Escrow, Chatbot, Agent Registry, Org Webhook, ERC-8004 Bridge, DAT Agent, Email MCP) | Resilience |
| Trust Model | Centralized | **Decentralized (DVN consensus + 5-pillar scoring)** | Independence |
| Enforcement | Binary | **Dynamic/Tiered (OPA + Escrow + Sandbox Levels)** | UX Stability |
| Accountability | Observability | **Verifiable (audit trails + slashing + freshness decay signals)** | Legal Defensibility |
| Interoperability | Custom APIs | **MCP/A2A/Okta/x402 (multi-protocol)** | Universal Standards |
| Compliance | Manual | **Automated (OPA + feature flags)** | Regulatory Ready |
| Privacy | Basic | **ZK-Proofs (Groth16, 4 circuits)** | Enterprise Grade |
| Agent Guardrails | None | **Action-Space Bounded (escrow + trust-gated sandbox)** | Safe Autonomy |
| Confidential Compute | None | **TEE Attestation (SGX/TDX)** | Hardware Trust |
| Omnichannel | None | **Telegram bot + voice (Whisper) + HITL approvals** | Accessibility |
| Memory | None | **Semantic RAG (pgvector) + conversation memory (Redis)** | Context |
| Payments | None | **x402 trust-gated + TaaS API (4 tiers)** | Monetization |
| Identity | API keys | **Ed25519 cryptographic signing (didResolver.ts)** | Verification |

---

## Comprehensive End-to-End Testing (February 6, 2026)

### Test Results: 84/84 PASSED (100%)

A comprehensive E2E test suite was created and executed against all 16 microservices running in Docker. The test script is located at `scripts/dat-e2e-full-test.sh`.

### Test Suite Overview

| Metric | Value |
|--------|-------|
| **Total Tests** | 84 |
| **Passed** | 84 |
| **Failed** | 0 |
| **Pass Rate** | 100% |
| **Test Phases** | 14 |
| **Services Tested** | 13 |
| **Test Method** | Bash + curl + jq |

### Test Phases

| Phase | Service(s) | Tests | Description |
|-------|-----------|-------|-------------|
| 1 | All 13 | 26 | Health checks — 13 via nginx `/health/<svc>` + 13 direct port |
| 2 | Identity (3001) | 6 | Login, register agent, get agent, list agents, list orgs, public verified agents |
| 3 | Binding (3002) | 7 | Create binding, get, verify, spending check, create session, record consent, get by human DID |
| 4 | Authorization (3003) | 3 | Low-risk authorization, high-risk authorization, list policies |
| 5 | Monitoring (3005) | 3 | Emit event, get alerts, usage stats |
| 6 | Reputation (3006) | 3 | Get score, submit trust signal, leaderboard |
| 7 | GraphQL (3007) | 2 | Schema introspection, agents query |
| 8 | Anomaly Detection (3008) | 2 | Health check, metrics endpoint |
| 9 | Audit Storage (3009) | 5 | Store log, query logs, get specific log, agent stats, integrity verify |
| 10 | DVN Verifier (3010) | 8 | Register verifier, get, activate, list, create round, cast vote, get result, get config |
| 11 | ZK Service (3011) | 4 | Health, issue credential, get credential, verify proof endpoint |
| 12 | TEE Attestation (3012) | 4 | Submit attestation, get attestation, register enclave, get TCB info |
| 13 | Escrow (3013) | 8 | Deposit bond, get bond, check sufficiency, lock escrow, bond transactions, list bonds, propose slash |
| 14 | Cross-Service | 7 | Full workflow: register → bind → authorize → monitor → audit → reputation |

### Correct API Endpoints & Response Formats (Discovered via Testing)

| Service | Endpoint | Key Notes |
|---------|----------|-----------|
| Identity | `/api/v1/auth/signup` | Requires `email`, `password`, `firstName`, `lastName`, `organizationName` |
| Identity | `/api/v1/agents` POST | Response: `{ success: true, data: { agentDid, agentCard, apiKey } }` — DID is in `data.agentDid` not `data.did` |
| Binding | `/api/v1/bindings` POST | Requires `humanDid`, `agentDid`, `scopes[]`, `expiresAt`, `verificationMethod` |
| Monitoring | `/api/v1/events` POST | Requires `eventId`, `timestamp`, `agentDid`, `action` (object), `context` (object — **must not be null**) |
| Reputation | `/api/v1/signals` POST | Signals at `/api/v1/signals` NOT `/api/v1/reputation/signals`. Agent must exist in reputation DB (foreign key constraint) |
| Reputation | `/api/v1/leaderboard` | Not proxied by nginx — use direct port 3006 |
| GraphQL | `/graphql` | At `/graphql` NOT `/api/v1/graphql`. Agent type has `verification` not `status` field |
| Audit | `/api/v1/audit/logs` POST | Response: `{ id, key, hash, timestamp }` WITHOUT `success: true` wrapper |
| DVN | `/api/v1/admin/config` | Not proxied by nginx — use direct port 3010 |
| TEE | `/api/v1/tee/attestations/submit` | `rawQuote` must be base64 string, minimum 432 bytes |
| ZK | No `/api/v1/zk/circuits` endpoint | Not implemented yet — only health, credentials, proofs endpoints |
| Escrow | `/api/v1/slashing/propose` | `reason` field requires 10-2000 characters; `slashPercentage` range 0.01-100 |

### Issues Discovered During Testing

#### Infrastructure Issues Fixed
1. **Stale Docker Containers (Binding + Audit Storage):** Containers had old `did:kya:` DID prefix validation while source code already used `did:dat:`. **Fix:** Rebuilt containers with `docker compose build binding-service audit-storage-service && docker compose up -d`. No source code changes needed.

2. **Nginx Missing Proxy Routes:** Two routes not proxied:
   - `/api/v1/admin` (DVN config) — not in nginx upstream/location blocks
   - `/api/v1/leaderboard` (Reputation) — not in nginx upstream/location blocks
   - **Workaround:** Tests use direct ports (3010, 3006) for these endpoints

3. **Nginx Signup Rate Limiting:** Aggressive rate limit (~3/hour) for signup via nginx. **Workaround:** E2E test calls identity service directly on port 3001 for signup.

#### Application Bugs Found (Not Fixed)
1. **Monitoring Service Crash — Null Context Bug:**
   - `calculateGeoAnomalyScore()` accesses `event.context.geolocation` without null-checking `context`
   - Crashes with: `Cannot read properties of undefined (reading 'geolocation')`
   - **Workaround:** Always include `context` object in monitoring events

2. **Organization DID Validation — Stale Regex:**
   - Pattern `^did:dat:(org|agent):[a-f0-9]{8,}` doesn't match actual org DIDs (`did:dat:testnet:org_name_hexid`)
   - Affects `GET /api/v1/organizations/:did` endpoint
   - **Workaround:** Use `GET /api/v1/organizations` (list) instead of get by DID

3. **Reputation Foreign Key Constraint:**
   - Trust signals require the agent to already exist in the reputation database
   - New agents created via Identity service don't automatically appear in reputation DB
   - **Workaround:** Submit signals for known existing agents (from leaderboard)

### Docker Container Rebuilds Required
Only 2 containers needed rebuilding (source code was already correct, containers were stale):
```bash
docker compose build binding-service audit-storage-service
docker compose up -d binding-service audit-storage-service
```
**No source code was modified.** All test failures were resolved by either:
- Fixing the test script payloads/endpoints to match actual API contracts
- Rebuilding stale Docker containers to match already-corrected source code

### How to Run the E2E Tests
```bash
# Prerequisites: All 16 services running via Docker
docker compose up -d

# Run the test suite
bash scripts/dat-e2e-full-test.sh
```

**Note:** The test creates a fresh user/org/agent each run (timestamped), so it can be run multiple times without conflicts. The only rate-limit concern is nginx's signup throttle, which is bypassed by calling port 3001 directly.

### Test Script Architecture
- **Helper Functions:** `assert_ok` (checks `success:true` or `data` in response), `assert_health` (checks for `healthy`/`ok`), `assert_json` (valid JSON), `assert_contains` (pattern match)
- **JSON Payloads:** Written to `/tmp/d_*.json` files using `printf '%s'` to avoid shell quoting issues with curl
- **Base URL:** HTTPS through nginx (`curl -sk https://localhost`), with direct port fallbacks where nginx routing is missing
- **Test Data:** All uses timestamped identifiers (`e2e_${TIMESTAMP}`) for isolation between runs

---

## Real-World Demo Suite (February 6, 2026)

Three-phase approach to prove DAT works with real AI agents without waiting for enterprise clients.

### Phase 1: SDK Demo Agent — COMPLETED

Single TypeScript script that runs the complete DAT agent lifecycle against live Docker services. Demonstrates agent registration, binding, and trust-based authorization with colorful terminal output.

**Location:** `demos/sdk-agent/`

**How to Run:**
```bash
cd demos/sdk-agent && npm install && npm run demo
```

**8-Step Demo Flow:**
| Step | Action | Result |
|------|--------|--------|
| 1 | Health check all 16 services | All healthy |
| 2 | Generate Ed25519 key pair | Cryptographic identity |
| 3 | Register agent via Identity API | Agent gets DID + API key |
| 4 | Create human-agent binding | Scopes + spending limits |
| 5 | Authorize low-risk data access | **AUTHORIZED** (29ms) |
| 6 | Authorize tool call | **AUTHORIZED** (14ms) |
| 7 | Authorize $50K wire transfer | **BLOCKED** — risk too high, requires biometric step-up |
| 8 | Final report | Trust score + audit trail |

**Critical Bug Fixed:** Authorization service was calling OPA at `kya/authorization` but the Rego policy uses `package dat.authorization` (correct path: `dat/authorization`). This caused ALL authorization calls to silently fall through to fallback logic. Fixed in `src/services/authorization/src/services/authorizationService.ts` — changed 3 OPA URLs from `kya/authorization` to `dat/authorization`. Rebuilt and redeployed Docker image.

### Phase 2: DAT-Protected MCP Server — COMPLETED

MCP-compatible tool server requiring DAT authentication (`X-DAT-Agent-DID` header) for every tool call, with per-tool trust score enforcement.

**Location:** `demos/mcp-server/`

**How to Run:**
```bash
# Terminal 1: Start server
cd demos/mcp-server && npm install && npm run dev

# Terminal 2: Run test client
cd demos/mcp-server && npm run test
```

**Trust Level Matrix:**
| Tool | Risk | Min Trust | New Agent? |
|------|------|-----------|-----------|
| weather | low | 0.0 | Allowed |
| calculator | low | 0.0 | Allowed |
| file_search | medium | 0.5 | **Blocked** |
| transfer | critical | 0.9 | **Blocked** |

**Architecture:** Request → DAT Auth Middleware (verify agent via Identity Service, fetch trust from Reputation Service) → Trust Gate (check trust >= tool requirement) → Audit Logger (log to Monitoring Service) → Execute Tool

**Test Results:** weather SUCCESS, calculator SUCCESS, file_search BLOCKED (trust 0 < 0.5), transfer BLOCKED (trust 0 < 0.9), no-auth-header 401 Unauthorized

### Phase 3: Live Website Chatbot — COMPLETED

DAT-secured AI chatbot deployed as a Docker service (port 3014) with its own DAT identity, visible trust score, and per-message audit trail. Floating widget integrated into the datops.ai homepage.

**Location:** `src/services/chatbot/` (backend), `website/demos/chatbot-poc/` (frontend widget)

**How to Run:**
```bash
# Already running as Docker container (29 containers total)
docker compose up -d chatbot-service

# Test APIs directly
curl http://localhost:3014/api/v1/chat/agent
```

**Features:**
- Chatbot registers its own DAT DID on startup (`did:dat:testnet:agent_xxx`)
- **Auto-initializes reputation** (trust score starts at 50, not 0)
- Each conversation creates a session with tracked audit trail
- Every message is authorized via the Authorization Service + OPA policies
- **Trust score updates organically:** successful responses → `action_success` (+reliability, +performance), failures → `action_failure` (-reliability)
- Responses from Claude API (`claude-haiku-4-5-20251001` by default, configurable via `CHATBOT_DEFAULT_MODEL`, with prompt caching for cost reduction) or canned DAT knowledge base
- Floating widget with dark theme, verified badge, trust score bar, per-message audit IDs
- **Demo Controls panel:** Click "Secured by DAT" footer to reveal Trigger Failure / Recover Trust buttons for live trust score manipulation during demos
- Endpoints: `POST /session`, `POST /message`, `GET /agent`, `GET /audit/:sessionId`, `POST /demo/simulate`
- Nginx proxy: `/api/v1/chat` → chatbot-service:3014

**Trust Score Testing:**
```bash
# Run full trust lifecycle demo (organic growth → verification → failures → violation → recovery)
./demos/chatbot-trust-demo/test-trust-lifecycle.sh

# Manual: send reputation events directly
curl -X POST "http://localhost:3006/api/v1/reputation/<DID>/update" \
  -H "Content-Type: application/json" -d '{"event":"action_success","responseTime":100}'
```

**Infrastructure Changes:**
- `docker-compose.yml`: New `chatbot-service` on port 3014
- `infrastructure/nginx/nginx.conf`: New upstream + location blocks for `/api/v1/chat` and `/health/chatbot`
- `website/index.html`: Chatbot widget script tag added

**Container Count:** 29 (19 microservices + 10 infrastructure)

---

## Notes for Next Session

### Quick Start Checklist
1. **Read this document first:** `Read /path/to/dat-platform/docs/PROJECT-CONTEXT.md`
2. **Platform is LIVE on cloud:** https://datops.ai — running on Hetzner VPS (<YOUR_VPS_IP>)
3. **SSH to VPS:** `ssh root@<YOUR_VPS_IP>` (SSH key auth only, password auth disabled)
4. **VPS project directory:** `/path/to/dat-platform/` (NOT `/opt/dat-platform`)
5. **Check Docker services on VPS:** `ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && docker compose -f docker-compose.yml -f docker-compose.prod.yml ps"`
6. **Check Cloudflare Tunnel:** `ssh root@<YOUR_VPS_IP> "systemctl status cloudflared"`
7. **Health check all services:** `curl -s https://api.datops.ai/health/identity`
8. **If CORS issues:** Check all three CORS config locations (see CORS Configuration section)
9. **If 404 errors:** Check `verificationStatus` field on agents
10. **If JS not updating:** Bump version param on script tags in HTML

### Email Verification — DEPLOYED TO PRODUCTION (February 8, 2026)
11. **Full email verification flow deployed** — Signup → Verification email → 6-digit code → Account active → API key → Dashboard
12. **Deployed to VPS:** identity-service and monitoring-service rebuilt, Prisma schema pushed, nginx restarted
13. **Dev mode active on prod:** No SMTP credentials configured yet — verification codes logged to Docker console on VPS. Run `docker compose -f docker-compose.yml -f docker-compose.prod.yml logs identity-service --tail=50 | grep "Verification Code"` to retrieve codes.
14. **New files:**
    - `src/services/identity/src/services/emailService.ts` — Nodemailer email service (SMTP or dev console)
    - `website/pages/verify-email.html` — 6-digit code entry page with auto-advance, paste support
15. **Modified files:**
    - `src/services/identity/src/routes/auth.ts` — New endpoints: `verify-email`, `resend-verification`, `check-verification`. Login rejects unverified users.
    - `src/services/identity/prisma/schema.prisma` — Added `verificationToken`, `verificationTokenExpiry` to User model
    - `src/services/identity/package.json` — Added `nodemailer`, `@types/nodemailer`
    - `website/js/auth.js` — Verification flow, API key modal, code inputs, clears `dat_agents` on login
    - `website/css/auth.css` — Code inputs, modal, form messages, verification page styles
    - `docker-compose.yml` — SMTP env vars for identity-service
    - `docker-compose.prod.yml` — SMTP env vars for production
    - `src/services/monitoring/src/routes/usage.ts` — Org-scoped usage stats (no cross-org data leakage)
16. **Auth API endpoints:**
    - `POST /api/v1/auth/signup` — Creates account (unverified), sends verification email
    - `POST /api/v1/auth/login` — Rejects if `emailVerified === false`
    - `POST /api/v1/auth/verify-email` — Accepts `{token}` or `{code, email}`, activates account, generates API key
    - `POST /api/v1/auth/resend-verification` — New token + resend email (3/hour limit)
    - `GET /api/v1/auth/check-verification?email=` — Returns `{verified: true/false}`
17. **Validation:** Blocks 20+ disposable email domains. Blocks fake org names (test, asdf, n/a, etc.)
18. **Re-registration:** If verification token expires (24h), old unverified account is auto-deleted on re-signup

### Dashboard Data Scoping — FIXED (February 8, 2026)
19. **Stale agents cache fixed:** `auth.js` now clears `localStorage.dat_agents` on every login so new orgs don't see old test agents
20. **Usage stats org-scoped:** `usage.ts` no longer adds global Redis counters — only reads org-specific keys (`usage:api_requests:{orgDid}:YYYY-MM`)
21. **Redis cleaned:** Ran `POST /api/v1/usage/cleanup` on both local (37 keys deleted) and production (0 keys — was clean)
22. **New org dashboard shows zeros** — correct behavior until the org registers agents and generates API traffic

### SMTP Setup on VPS (PENDING — Next Priority)
23. **Add to `/path/to/dat-platform/.env` on VPS:**
    ```
    SMTP_HOST=smtp.gmail.com
    SMTP_PORT=587
    SMTP_USER=your-email@gmail.com
    SMTP_PASS=your-app-password
    SMTP_FROM=DAT Platform <noreply@datops.ai>
    ```
24. **Then rebuild:** `docker compose -f docker-compose.yml -f docker-compose.prod.yml build identity-service && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d identity-service`
25. **Without SMTP:** Dev mode logs verification codes to Docker console (current state on prod)

### Cloud Deployment — COMPLETED (February 7, 2026)
26. **Platform deployed to Hetzner Cloud VPS** — CAX31 (8 ARM vCPU, 16GB RAM, 160GB NVMe), Ubuntu 24.04
27. **VPS IP:** `<YOUR_VPS_IP>` — SSH key auth only, UFW firewall (SSH only), fail2ban installed
28. **All 29 Docker containers running on VPS** — 19 microservices + 10 infrastructure
29. **Cloudflare Tunnel `datops-prod`** installed as systemd service on VPS (auto-starts on reboot)
30. **Production compose command:** `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`
31. **Production override file:** `docker-compose.prod.yml` — memory limits, env var passwords, NODE_ENV=production
32. **Environment file on VPS:** `/path/to/dat-platform/.env` (chmod 600) — contains POSTGRES_PASSWORD, REDIS_PASSWORD, MINIO_ROOT_PASSWORD, ANTHROPIC_API_KEY
33. **9 deployment issues documented:** See `docs/SERVER-SETUP.md` Section 19

### GitHub Repository
34. **Repo:** `git@github.com:your-org/dat-platform.git` (SSH)
35. **Git user:** `user@datops.ai`
36. **VPS has deploy key:** SSH key on VPS added to GitHub for `git pull` on server
37. **Git history rewritten:** `Co-Authored-By` lines removed from all commits via `git filter-branch` + force push (Feb 8, 2026)
38. **Recent commits (Feb 8, 2026):** Side-by-side layout + E2E fixes (`eba053a`→`26499d4`), E2E endpoint fixes + nginx routes (`d99f015`, `18e014f`), cache: no-store (`79f246f`), CSP + favicon (`c2a90ea`)

### Deployment Workflow (Local → Prod)
38. **Standard deploy steps:**
    ```bash
    # Local: commit and push
    git add <files> && git commit -m "description" && git push

    # VPS: pull, build, restart
    ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && git pull origin main"
    ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && docker compose -f docker-compose.yml -f docker-compose.prod.yml build <service-name>"
    ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d <service-name>"
    ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx"
    ```
39. **If Prisma schema changed:** Add before `up -d`: `docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm identity-service npx prisma db push --accept-data-loss`

### System Health Page — Side-by-Side Layout & E2E Test Fixes (February 8, 2026)
85. **2-column layout:** Status panels (left) + E2E test results (right, sticky sidebar) using CSS Grid `.health-layout`
86. **E2E tests: 33/33, 100% pass rate, zero unexpected console errors** — All test endpoints return proper 200 JSON responses
87. **Fixed E2E test endpoints** — Replaced endpoints that returned 404/HTML with proper 200-returning endpoints:
    - `/api/v1/signals` → `/api/v1/signals/meta/types`
    - `/api/v1/reputation` → `/api/v1/leaderboard`
    - `/api/v1/detect` → `/api/v1/anomaly/status`
    - Removed `/api/v1/integrity` and `/api/v1/export` (audit service doesn't have these)
88. **Added missing nginx routes on website server (port 8080):**
    - `/api/v1/leaderboard` → reputation_service
    - `/api/v1/badges` → reputation_service
    - `/api/v1/disputes` → reputation_service
    - `/api/v1/alerts` → monitoring_service
    - `/api/v1/audit` → audit_storage_service
89. **Added `cache: 'no-store'` to all E2E fetch calls** — Prevents browser cache from serving stale responses
90. **Security tests produce expected console errors** — `/.env` returns 404 (path traversal blocked ✅), `/api/v1/auth/verify-api-key` returns 401 (auth working ✅). These are intentional and not bugs.
91. **Modified files:** `website/js/health.js`, `website/css/health.css`, `website/pages/system-health.html`, `infrastructure/nginx/nginx.conf`

### CSP & Favicon Fix (February 8, 2026)
92. **CSP updated to allow Cloudflare analytics** — Added `https://static.cloudflareinsights.com` to `script-src` and `https://cloudflareinsights.com` to `connect-src` in both HTTPS (line 208) and website (line 928) server CSP headers in `infrastructure/nginx/nginx.conf`
93. **Favicon added across all 28 HTML pages** — Generated `website/favicon.ico` (16/32/48px multi-size) from `website/images/dat-shield-icon.png`. Added `<link rel="icon">` tags for both `.ico` and SVG formats.
94. **Favicon uses `?v=1` cache-busting** — Cloudflare cached the pre-favicon 404 response. The `?v=1` query param bypasses the stale cache.
95. **Modified files:** `infrastructure/nginx/nginx.conf` (CSP), `website/favicon.ico` (new), all 28 HTML files (favicon link tags)

### Pending Tasks
40. ~~**Configure SMTP on VPS**~~ — **COMPLETED Feb 8, 2026** (Microsoft 365 via `datplatform@datops.ai`, SMTP AUTH enabled)
41. ~~**Test full signup flow on production**~~ — **COMPLETED Feb 8, 2026** (real emails delivered via Office365 SMTP)
42. ~~**Dashboard Settings persistence**~~ — **COMPLETED Feb 7, 2026** (preferences Json? on User model, GET/PUT/DELETE `/api/v1/auth/preferences` endpoints, backend-first with localStorage cache)
43. **Set up automated backups on VPS:** Run `./scripts/backup.sh --setup` to install daily 3 AM cron job
44. **Add real Anthropic API key on VPS:** Update `ANTHROPIC_API_KEY` in `.env`, rebuild chatbot-service
45. **Stop old local tunnel:** `pkill -f "cloudflared tunnel run"` on local machine (VPS tunnel now handles all traffic)
46. **External status page:** Current system-health.html is served by Nginx — if Nginx goes down, the status page goes down too. Move to an external host (Upptime on GitHub Actions, Cloudflare Workers, or GitHub Pages) so it can report outages independently.
47. **Healthcare POC Demo improvements:** Plan exists at `.claude/plans/playful-whistling-sutherland.md` — Three-tier access model, stepped verification animation, verification summary panel, flow diagram, CTA section. Not yet started.

### Security — Remaining Gaps (from SECURITY-AUDIT.md)
96. **Migrate 279 inline event handlers** — `onclick`, `onchange`, `onsubmit` in HTML → `addEventListener` in external JS, then remove `'unsafe-inline'` from CSP in nginx.conf
97. **Security event alerting** — Real-time alerts for failed logins, rate limit breaches, suspicious activity
98. **Database encryption at rest** — PostgreSQL TDE or volume-level encryption
99. **Password history tracking** — Track last N password hashes, reject reuse
100. **API key scoping** — Granular permissions per API key
101. **Container image scanning** — Automated vulnerability scanning for Docker images
102. **Review/merge 9 Dependabot PRs** — eslint, express-rate-limit, helmet, prisma, types/nodemailer, types/node, vitest

### Infrastructure
103. **Nginx dynamic DNS resolution** — Convert `upstream` blocks to variable-based `proxy_pass` with `resolver 127.0.0.11 valid=30s;` (Docker's internal DNS). Currently nginx caches upstream IPs at startup; recreated containers get new IPs causing 502s until nginx is manually restarted. Requires rewriting all 14+ proxy locations. Workaround: always run `docker compose restart nginx` after recreating any service containers.

### Session Keys — Redis-Backed (February 7, 2026)
46. **Session keys migrated from in-memory Map to Redis** — Survives container restarts. Uses `ioredis` (already a dependency) with `SETEX` for automatic 24-hour TTL.
47. **Redis key format:** `session:{keyHash}` — JSON payload: `{organizationDid, userId, expiresAt}`
48. **New error code:** `SESSION_EXPIRED` — Distinct from `INVALID_API_KEY` so frontend can detect session expiry
49. **Frontend 401 handling improved:** `api.js` now detects session expiry, shows "session expired" notification, and redirects to login after 1.5s
50. **Logout invalidates session in Redis:** POST `/api/v1/auth/logout` now deletes the session key from Redis
51. **Modified files:**
    - `src/services/identity/src/routes/auth.ts` — Redis client, `setSessionKey()`, `getSessionKey()`, `deleteSessionKey()` helpers
    - `src/services/identity/src/middleware/auth.ts` — Async Redis lookups instead of Map.get()
    - `src/services/identity/src/middleware/errorHandler.ts` — Added `SESSION_EXPIRED` error code
    - `website/js/api.js` — 401 handler: clear auth state + redirect to login on session expiry
    - `website/pages/dashboard-settings.html` — Fallback session-expiry handling in load/save

### Phase 4 — COMPLETED
45. **All 4 Phase 4 services operational:** DVN (3010), ZK (3011), TEE (3012), Escrow (3013)
46. **Remaining Phase 4 items:** Install Circom compiler, configure INTEL_PCS_API_KEY for TEE production use

### Testing
47. **CLI E2E test suite:** `scripts/dat-e2e-full-test.sh` — 84/84 tests across all 16 services
48. **Browser E2E test suite:** System Health page (`/pages/system-health`) — 33/33 tests across 9 phases (Health Checks, Identity, Reputation, GraphQL, DVN, Anomaly, Audit, Additional Services, Security). 100% pass rate, zero unexpected console errors.
49. **Known bugs to fix:** Monitoring null context crash, org DID validation regex

### Real-World Demos — ALL 3 PHASES COMPLETE
49. **Phase 1 Demo (SDK Agent):** `cd demos/sdk-agent && npm run demo` — 8-step agent lifecycle
50. **Phase 2 Demo (MCP Server):** `cd demos/mcp-server && npm run dev` + `npm run test` — 4 tools with trust gating
51. **Phase 3 Demo (Live Chatbot):** Running on VPS port 3014, widget on homepage at https://datops.ai

### Chatbot & Trust System
52. **Container count: 29** — 19 microservices + 10 infrastructure
53. **Chatbot uses Claude API** (`claude-sonnet-4-20250514`) when `ANTHROPIC_API_KEY` is set, falls back to canned responses
54. **Trust score enforcement:** Agent blocked when trust < 30, enforced at 3 layers (OPA + Auth + Widget)
55. **Demo Controls:** Click "Secured by DAT" footer in chatbot widget to reveal Trigger Failure / Recover Trust buttons

### Key Architecture Decisions
56. **Docker Compose override files MERGE arrays** (ports, volumes, env) — they do NOT replace. Use UFW firewall instead of port overrides
57. **Prisma migrations must run BEFORE services start** on first deployment. Use `docker run --rm` with service image if containers crash-loop
58. **Self-signed SSL cert on VPS is fine:** Cloudflare Tunnel terminates real SSL at edge
59. **Email verification defers API key generation:** API key is NOT issued at signup — only after email verification
60. **Dashboard clears cached agents on login:** Prevents cross-org data leakage from localStorage
61. **Usage stats are org-scoped:** Redis keys include orgDid to prevent cross-org counter pollution
62. **No Co-Authored-By in commits:** User explicitly requested removal. Do not add to future commits.
63. **VPS directory is `/path/to/dat-platform/`** — NOT `/opt/dat-platform`
64. **Session keys stored in Redis** (not in-memory) — Prefix `session:`, auto-expires via SETEX TTL, survives container restarts
65. **Database passwords centralized in `.env`** — All 11 DATABASE_URL references in docker-compose.yml use `${POSTGRES_PASSWORD:-postgres}` interpolation. Never hardcode passwords in compose files.
66. **Entrypoint wrapper syncs DB password on every restart** — `infrastructure/postgres/entrypoint-wrapper.sh` runs `ALTER USER postgres WITH PASSWORD` after postgres is ready, solving the PostgreSQL limitation where POSTGRES_PASSWORD is only used during first-time volume initialization.
67. **Use `scripts/setup.sh` for new servers** — Auto-generates strong 32-char passwords for PostgreSQL, Redis, MinIO, Grafana. Has `--auto` flag for non-interactive CI/CD use.
68. **Social login buttons removed** — Only email/password auth is implemented. No OAuth integration exists. GitHub and Google buttons were UI-only placeholders.
69. **Website server (port 8080) needs explicit proxy routes** — Unlike the HTTPS API server (port 443), the website server's `try_files $uri $uri/ /index.html` fallback returns HTML with 200 for any unmatched path. API endpoints must have explicit `location` blocks to proxy to backend services, otherwise they silently return the homepage HTML.
70. **E2E tests use only 200-returning endpoints** — Tests that previously used `expect: 'reachable'` (accepting any HTTP status) have been replaced with proper endpoints that return 200 JSON. The only exceptions are 2 security tests (path traversal → 404, invalid API key → 401) which intentionally test error responses.
71. **CSP allows Cloudflare analytics** — Both CSP headers include `https://static.cloudflareinsights.com` in `script-src` and `https://cloudflareinsights.com` in `connect-src` for the Cloudflare Web Analytics beacon.

### Social Login Buttons Removed — (February 2026)
69. **Removed non-functional GitHub and Google social login buttons** from both `signup.html` and `login.html`
70. **Only email/password auth is implemented** — `auth.js` `handleSignup()` and `handleLogin()` only call `/api/v1/auth/signup` and `/api/v1/auth/login` with email/password
71. **No OAuth integration exists** — Social buttons were `type="button"` with no click handlers, purely cosmetic
72. **Files modified:** `website/pages/signup.html`, `website/pages/login.html` — Removed social-buttons div + "Or continue/sign up with" dividers

### PostgreSQL Authentication Fix & Password Centralization — (February 2026)
73. **Root cause of DB auth failure:** Password stored in PostgreSQL data volume got out of sync with what services expected. The VPS `.env` had a strong password but `docker-compose.yml` hardcoded `postgres` for all services.
74. **Immediate fix:** `ALTER USER postgres WITH PASSWORD 'postgres'` inside the container, then restarted affected services (identity, escrow, tee-attestation, zk-service)
75. **ZK service had a different issue:** Its running container had an old strong password from a previous build while docker-compose.yml said `postgres`. Fixed with `docker compose up -d --force-recreate zk-service`
76. **Long-term fix — Centralized all passwords in `.env`:**
    - All 11 `DATABASE_URL` references in `docker-compose.yml` changed from hardcoded `postgres` to `${POSTGRES_PASSWORD:-postgres}`
    - PostgreSQL and TimescaleDB container `POSTGRES_PASSWORD` also uses `${POSTGRES_PASSWORD:-postgres}`
    - Single `.env` file is the source of truth for all database passwords
77. **Created `infrastructure/postgres/entrypoint-wrapper.sh`:**
    - Custom entrypoint wrapping `docker-entrypoint.sh`
    - Background job waits for postgres readiness, then runs `ALTER USER postgres WITH PASSWORD '$POSTGRES_PASSWORD'`
    - Solves PostgreSQL limitation: `POSTGRES_PASSWORD` env var is only used during first-time data volume init
    - Applied to both `postgres` and `timescaledb` containers via volume mount + entrypoint override
78. **Minor race condition:** After `docker compose up -d --force-recreate`, 1-2 services may get auth failures for ~2 seconds before the password sync completes. Self-resolving as services retry connections.
79. **Commit `513d896`:** Centralize database password in .env with auto-sync on startup

### Server Setup Automation — (February 2026)
80. **Created `scripts/setup.sh`** — Interactive/auto server setup script for brand-new server initialization
    - Generates 32-character cryptographically strong passwords using `openssl rand -base64 32`
    - Generates passwords for PostgreSQL, Redis, MinIO, Grafana
    - Interactive mode prompts for optional settings (Anthropic API key, SMTP host/port/user/pass, application URL)
    - `--auto` flag for non-interactive CI/CD use (generates all passwords, uses defaults for optional settings)
    - Backs up existing `.env` before overwriting (timestamped backup)
    - Sets `chmod 600` on generated `.env`
    - Shows truncated passwords in summary output
81. **Updated `.env.example`** with `CHANGE_ME` placeholders and instructions to use `scripts/setup.sh`
82. **Updated `scripts/deploy.sh`** — Preflight check now references `scripts/setup.sh` instead of `.env.production`
83. **New server setup flow:**
    ```bash
    git clone git@github.com:your-org/dat-platform.git
    cd dat-platform
    ./scripts/setup.sh        # Generate .env with strong passwords
    ./scripts/deploy.sh       # Build and start all 29 containers
    ```
84. **Commit `1cf2d95`:** Add setup.sh for automated server initialization

### Mobile Responsive CSS & Bug Fixes — (February 8, 2026)
85. **Comprehensive mobile responsive CSS** — Added 485 lines across three breakpoints (1024px tablet, 768px mobile, 480px small phone) in `website/css/style.css`. All grids collapse to single column, hero/section padding reduced, code blocks get word-wrap, footer stacks vertically. Dashboard sidebar overlay added in `website/css/dashboard.css`.
86. **Commit `c0216c9`:** Add comprehensive mobile responsive CSS for all pages
87. **Chatbot offline fix** — Chatbot was registering with wrong org DID (`org_test_org_acab2350` placeholder). Fixed to use real org `did:dat:testnet:org_example_00000000` in `docker-compose.yml` and `dat-agent.ts`. Chatbot now registers successfully with trust score 50.
88. **Commit `4ccd737`:** Fix chatbot offline status by using correct organization DID
89. **Nginx :8080 port leak fix** — Clicking logo on subpages redirected to `https://datops.ai:8080/` (no SSL). Added `port_in_redirect off;` and direct :8080→HTTPS redirect in nginx website server block.
90. **Commit `f94f19e`:** Fix :8080 port leak in nginx redirects behind Cloudflare proxy

### Session Management Enhancements — (February 8, 2026)
91. **Inactivity timeout with warning modal** — New `website/js/session-timeout.js` (self-contained IIFE). Tracks mouse/keyboard/scroll/touch activity, shows warning modal 2 min before auto-logout with countdown timer. Cross-tab aware via shared `localStorage['dat_last_activity']`. Reads configurable timeout from existing Settings page dropdown (15min/30min/1hr/2hr/8hr/Never). Modal matches dark theme, countdown turns red with pulse under 30 seconds. Added to all 10 dashboard pages.
92. **Commit `6fa6ae7`:** Add session inactivity timeout with warning modal to all dashboard pages
93. **Settings backend persistence fix** — Backend Zod schema was missing `'15'` as valid sessionTimeout value, causing "Backend sync failed" on save. Fixed schema. Also added preferences fetch after login in `auth.js` so settings persist across browsers/sessions.
94. **Commit `867fe29`:** Fix settings backend persistence and load preferences on login
95. **Single session enforcement** — Only one session per user allowed at a time. New Redis key `user_session:{userId}` maps each user to their current session hash. On new login, old session is invalidated. Old browser shows specific message: "You've been signed out because your account was logged in from another device" (3 second delay before redirect). New `SESSION_REPLACED` error code added.
96. **Commit `26143b5`:** Enforce single session per user with device-aware messaging

---

## Notes for Next Session

### Pending/Planned Work
- **Healthcare POC Demo improvements** — Three-tier access model (full/quarantined/denied), stepped verification animation, verification summary panel, flow diagram, CTA section. Plan was previously created but not yet implemented.
- **VPS IP address is `<YOUR_VPS_IP>`** — Use this for SSH/rsync deployments.

### Key Architecture Notes
- **Session timeout reads from `localStorage['dat_settings'].sessionTimeout`** — Managed by Settings page, persisted to PostgreSQL `users.preferences` JSON column via `/api/v1/auth/preferences` endpoint.
- **Single session enforcement uses Redis** — `user_session:{userId}` → `{sessionKeyHash}` with 24h TTL. Checked on every authenticated API request in `authenticateAPIKey()` middleware.
- **Frontend logout is client-only** — `dashboard.js logout()` only clears localStorage, does NOT call backend `/api/v1/auth/logout`. The `session-timeout.js` module also calls this function. Backend session expires naturally after 24h via Redis TTL.
- **Browser caches 301 redirects permanently** — If testing nginx redirect changes, use incognito or clear cache. `curl` from terminal always gets fresh responses.
- **Website files are bind-mounted read-only** — `docker cp` into nginx container fails. Files must be placed in `/path/to/dat-platform/website/` on VPS; the bind mount serves them automatically.
- **Identity service requires rebuild for TypeScript changes** — Use `docker compose up -d --build identity-service` on VPS after syncing source files.
- **No Co-Authored-By in commits** — User explicitly requested removal.
- **TOTP_ENCRYPTION_KEY is critical** — 64-char hex in `.env`, used to encrypt 2FA secrets at rest. Losing it locks out all 2FA users. Generate with `openssl rand -hex 32`.
- **Auth uses httpOnly cookies** — `dat_api_key` (httpOnly, Secure, SameSite=Strict) for auth, `dat_logged_in` (non-httpOnly) for frontend guards. Bearer token fallback for programmatic access.
- **2FA uses challenge tokens** — Login returns `requires2FA: true` + `challengeToken`. No session created until TOTP verified via `POST /2fa/verify`.
- **279 inline event handlers remain** — CSP still has `'unsafe-inline'`. Script blocks are extracted but onclick/onchange/onsubmit handlers need migration to addEventListener.
- **Docker entrypoint+command interaction** — Postgres entrypoint passes `postgres` arg. Prod command must NOT repeat `postgres` — only pass `-c` flags.

---

## Market Context

### Why Now?
- **AI Agent Explosion:** GPT-4, Claude, Gemini powering millions of autonomous agents
- **Regulation Coming:** EU AI Act, US Executive Orders require AI accountability
- **Enterprise Adoption:** Companies deploying agent fleets need governance
- **Agent Economy:** A2A (Agent-to-Agent) transactions require trust

### Competition
- No direct competitor with this comprehensive approach
- Partial solutions exist (API keys, OAuth) but lack:
  - Decentralized identity
  - Trust/reputation layer
  - Human-agent binding
  - Comprehensive audit trails

### Business Model (Future)
- Freemium: Free tier for developers
- Enterprise: Per-agent pricing + support
- Compliance: Premium for regulated industries

---

*Document maintained for AI assistant continuity across sessions*
*Last Updated: February 24, 2026 (19 microservices, 11 MCP servers, 20 compound skills, Telegram + voice, semantic RAG memory, cryptographic identity, 29 containers, security score 9.7/10)*
