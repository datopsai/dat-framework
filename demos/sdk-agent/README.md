# DAT SDK Agent Demo

A single TypeScript script that demonstrates the complete DAT agent lifecycle against live Docker services. The demo registers an agent, creates a binding, and shows trust-based authorization in action — low-risk actions are **allowed**, high-risk transactions are **blocked**.

## Prerequisites

- Docker services running: `docker compose up -d` (from project root)
- Node.js 18+
- All 13 DAT services healthy

## Quick Start

```bash
cd demos/sdk-agent
npm install
npm run demo
```

### Verbose Mode

```bash
npm run demo:verbose
```

Sets `DAT_DEBUG=true` which prints request payloads and raw API responses.

## What It Does

The demo runs 8 steps against live services:

| Step | Action | Result |
|------|--------|--------|
| 1 | Health check all 13 services | Platform is live |
| 2 | Generate Ed25519 key pair | Cryptographic identity |
| 3 | Register agent via Identity API | Agent gets a real DID |
| 4 | Create human-agent binding | Delegation + scopes |
| 5 | Authorize low-risk data access | **AUTHORIZED** |
| 6 | Authorize tool call | **AUTHORIZED** |
| 7 | Authorize $50K wire transfer | **BLOCKED** — risk too high |
| 8 | Show trust score + audit trail | Full accountability |

## Services Used

| Service | Port | Purpose |
|---------|------|---------|
| Identity | 3001 | Agent registration + DID issuance |
| Binding | 3002 | Human-agent delegation |
| Authorization | 3003 | Policy evaluation via OPA |
| Monitoring | 3005 | Audit event logging |
| Reputation | 3006 | Trust score lookup |
| OPA | 8181 | Policy engine (Rego rules) |

## Why Step 7 Gets Blocked

The wire transfer is blocked because:

1. **Risk score 0.9** exceeds the OPA policy threshold of 0.7
2. **Spending limit** of $1,000/day is exceeded by $50,000
3. **Step-up authentication** (biometric) is required for critical actions

This demonstrates DAT's core value: agents can only act within their authorized boundaries, and high-risk actions require additional verification.

## File Structure

```
demos/sdk-agent/
  package.json            # Dependencies: @noble/ed25519, @noble/hashes, tsx
  tsconfig.json           # ES2022 + ESNext modules
  demo-real-agent.ts      # Main demo script (8 steps)
  utils.ts                # Console output helpers (colors, banners, tables)
  README.md               # This file
```

## Troubleshooting

**Services not running?**
```bash
cd /path/to/dat-platform
docker compose up -d
docker compose ps  # verify all containers are healthy
```

**Registration fails?**
The demo uses the test organization `did:dat:testnet:org_test_org_acab2350`. Ensure the identity service is running and the test org exists.

**All authorizations denied?**
Check that the OPA service has the correct policies loaded. The authorization service should call `dat/authorization` (not `dat/authorization`).
