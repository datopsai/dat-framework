# DAT-Protected MCP Server

An MCP-compatible tool server that requires DAT authentication for every tool call. Tools have different trust requirements — low-risk tools work for any registered agent, high-risk tools require high trust scores.

## Prerequisites

- Docker services running: `docker compose up -d` (from project root)
- Node.js 18+
- Identity (3001) and Reputation (3006) services healthy

## Quick Start

```bash
# Terminal 1: Start MCP server
cd demos/mcp-server
npm install
npm run dev

# Terminal 2: Run test client
cd demos/mcp-server
npm run test
```

## Trust Level Matrix

| Tool | Risk | Min Trust | New Agent? |
|------|------|-----------|-----------|
| weather | low | 0.0 | Allowed |
| calculator | low | 0.0 | Allowed |
| file_search | medium | 0.5 | **Blocked** |
| transfer | critical | 0.9 | **Blocked** |

## Architecture

```
Client Request
    │
    │  X-DAT-Agent-DID: did:dat:testnet:agent_xxx
    ▼
┌─────────────────────┐
│  DAT Auth Middleware │ ── Verify agent exists (Identity Service)
│                     │ ── Fetch trust score (Reputation Service)
└─────────────────────┘
    │
    ▼
┌─────────────────────┐
│  Trust Gate          │ ── Check trust >= tool requirement
└─────────────────────┘
    │
    ├─ ALLOWED → Execute tool, return result
    │
    └─ BLOCKED → 403 + reason + required/actual trust
```

## API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /health | None | Health check |
| GET | /mcp/v1/capabilities | None | List tools with trust requirements |
| POST | /mcp/v1/tools/weather | DAT | Weather lookup (low risk) |
| POST | /mcp/v1/tools/calculator | DAT | Math operations (low risk) |
| POST | /mcp/v1/tools/file_search | DAT | File search (medium risk) |
| POST | /mcp/v1/tools/transfer | DAT | Financial transfer (critical risk) |

## Response Format

All tool responses follow JSON-RPC 2.0 with DAT metadata:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": { ... },
  "_dat": {
    "tool": "weather",
    "riskLevel": "low",
    "agentDid": "did:dat:testnet:agent_xxx",
    "trustScore": 0
  }
}
```

## File Structure

```
demos/mcp-server/
  package.json
  tsconfig.json
  src/
    index.ts                  # Express server on port 3020
    middleware/
      dat-auth.ts             # Validates X-DAT-Agent-DID, fetches trust
      trust-gate.ts           # Per-tool trust threshold enforcement
      audit.ts                # Logs tool calls to Monitoring Service
    tools/
      weather.ts              # Low risk — simulated weather data
      calculator.ts           # Low risk — math operations
      file-search.ts          # Medium risk — simulated file search
      transfer.ts             # Critical risk — simulated transfers
  test-client.ts              # Registers agent + calls all tools
  README.md
```
