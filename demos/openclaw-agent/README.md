# OpenClaw Agent with DAT Trust Plugin

Run an OpenClaw AI agent in Docker with the DAT Trust plugin. The agent auto-registers with the DAT platform, gets a decentralized identity (DID), and reports trust signals from every interaction.

## Prerequisites

- Docker Desktop
- Anthropic API key

## Quick Start

```bash
cd demos/openclaw-agent
cp .env.example .env
# Edit .env — add your ANTHROPIC_API_KEY

docker compose build
docker compose up -d

# Open the web chat UI
open http://localhost:18789
```

## What Happens on Startup

1. OpenClaw starts with the DAT Trust plugin
2. Plugin registers the agent with DAT platform at datops.ai
3. Agent receives a DID (e.g., `did:dat:testnet:agent_abc123`)
4. Reputation initialized at trust score 50
5. Self-verification bumps score to ~55.5
6. Background refresh syncs trust score every 60 seconds

## Things to Try

| Action | What Happens |
|--------|-------------|
| Type `/trust` | Shows your agent's DID and current trust score |
| Ask any question | Tool calls auto-report success/failure signals |
| "What is your trust score?" | Agent uses `dat_my_trust` tool |
| "Check trust of did:dat:testnet:agent_xxx" | Agent uses `dat_trust_check` tool |
| "Report a success event" | Agent uses `dat_report_event` tool |

Watch the agent appear on the DAT dashboard at https://www.datops.ai — navigate to the Agents page and search for "openclaw-dat-demo".

## Commands

```bash
# View logs
docker compose logs -f

# Stop (state persists)
docker compose down

# Full reset (agent re-registers with new DID)
docker compose down -v

# Rebuild after config changes
docker compose build --no-cache
docker compose up -d
```

## Configuration

Edit `config/openclaw.json` to change:

- **Model**: Switch to `anthropic/claude-opus-4-20250514` for stronger reasoning
- **Agent name**: Change `agentName` to identify the agent on DAT dashboard
- **Network**: Use `mainnet` for production (default: `testnet`)
- **Auto-report**: Set `autoReport: false` to disable automatic trust signal reporting

## Architecture

```
Docker Container (isolated)
  └── OpenClaw Gateway (port 18789)
        └── DAT Trust Plugin
              ├── Background service (score refresh every 60s)
              ├── 4 tools (trust_check, my_trust, verify_agent, report_event)
              ├── /trust slash command
              └── Hooks (auto-report tool call outcomes)
                    │
                    └── HTTPS → datops.ai (DAT platform API)
```

## Security

- Docker isolates OpenClaw from host filesystem
- Only `ANTHROPIC_API_KEY` is passed to the container
- Plugin communicates with DAT over HTTPS only
- No access to host secrets, SSH keys, or other credentials
