# DAT Local MCP Bridge

Lightweight MCP server that runs on your laptop and exposes local tools to the DAT agent via the Connected Apps protocol. This lets the remote DAT agent browse files, run commands, check git repos, test local APIs, and inspect your system through a secure tunnel.

## Quick Start

```bash
cd tools/local-mcp-bridge
npm install
cp .env.example .env
# Edit .env — set BRIDGE_SECRET to a random string
npm start
```

The bridge starts on `http://localhost:7077` with 16 tools:

### Filesystem & System
| Tool | What it does |
|------|-------------|
| `list_files` | List files/directories in allowed paths |
| `read_file` | Read text file content (max 50KB) |
| `search_files` | Grep-like content search |
| `system_info` | OS, CPU, memory, uptime |
| `list_processes` | Running processes (ps aux) |
| `disk_usage` | Disk usage summary |
| `run_command` | Execute read-only shell commands |
| `open_url` | Open URL in default browser |

### Git
| Tool | What it does |
|------|-------------|
| `git_status` | Branch, staged/unstaged changes, ahead/behind |
| `git_log` | Recent commits with hash, author, message |
| `git_diff` | Uncommitted changes in unified diff format |

### Dev & Network
| Tool | What it does |
|------|-------------|
| `port_status` | Check if ports are listening (with PID + process name) |
| `curl_local` | HTTP requests to localhost only (test local APIs) |
| `npm_info` | Package count, vulnerabilities, outdated packages |
| `run_test` | Run allowlisted test commands (npm test, vitest, etc.) |

### Environment
| Tool | What it does |
|------|-------------|
| `environment_vars` | List safe env vars (secrets are hidden) |

## Connect to DAT Agent

The DAT agent runs on a remote VPS. Your local bridge needs a public URL for the agent to reach it.

### Option 1: ngrok (Recommended for testing)

```bash
# Terminal 1: Start the bridge
npm start

# Terminal 2: Start ngrok tunnel
ngrok http 7077
```

Copy the `https://` URL from ngrok output (e.g., `https://abc123.ngrok-free.app`).

### Option 2: Cloudflare Tunnel

```bash
cloudflared tunnel --url http://localhost:7077
```

### Register with DAT

**Manual (via Dashboard):**
1. Go to DAT dashboard → Settings → Integrations tab
2. In the MCP Connected Apps card, click "Add Server"
3. Enter:
   - **Name**: `local-bridge`
   - **Server URL**: your tunnel URL (e.g., `https://abc123.ngrok-free.app`)
   - **Auth Header**: `Bearer <your-BRIDGE_SECRET>`
4. Click Register — the agent discovers tools automatically

**Automatic (via .env):**
Set all 4 values in `.env`:
```
DAT_AGENT_URL=https://www.datops.ai
DAT_ADMIN_SECRET=<your-admin-secret>
ORG_DID=<your-org-did>
TUNNEL_URL=https://abc123.ngrok-free.app
```
Restart the bridge — it registers on startup and unregisters on shutdown.

## Test It

```bash
# Check tools are listed
curl http://localhost:7077/tools

# Execute a tool (with auth)
curl -X POST http://localhost:7077/tools/execute \
  -H "Authorization: Bearer <your-secret>" \
  -H "Content-Type: application/json" \
  -d '{"tool": "system_info", "arguments": {}}'

# Git status
curl -X POST http://localhost:7077/tools/execute \
  -H "Authorization: Bearer <your-secret>" \
  -H "Content-Type: application/json" \
  -d '{"tool": "git_status", "arguments": {"path": "~/dat-framework"}}'

# Check ports
curl -X POST http://localhost:7077/tools/execute \
  -H "Authorization: Bearer <your-secret>" \
  -H "Content-Type: application/json" \
  -d '{"tool": "port_status", "arguments": {"ports": [3000, 5432, 7077]}}'
```

Then create a DAT agent task:
> "Check my git status on dat-framework, verify port 7077 is listening, and show my Node environment"

## Security

- **Auth**: Bearer token on all `/tools/execute` requests (tool discovery is public, matching DAT protocol)
- **Filesystem**: Only paths listed in `ALLOWED_PATHS` are accessible (default: Desktop, Documents, Downloads)
- **Blocked files**: `.env`, `.ssh`, `.gnupg`, `credentials`, `*.pem`, `*.key`, and similar sensitive patterns
- **Commands**: Read-only allowlist (`ls`, `cat`, `grep`, `find`, `ps`, etc.) — no write operations
- **Git**: Read-only commands only — no push, pull, commit, reset, or checkout
- **curl_local**: Restricted to localhost/127.0.0.1/::1 only — cannot reach external servers
- **Test runner**: Allowlisted commands only (npm test, vitest, jest, pytest, etc.) — 60s max timeout
- **Env vars**: Sensitive vars (SECRET, PASSWORD, KEY, TOKEN, etc.) are automatically hidden
- **Metacharacters**: `|`, `;`, `&`, `` ` ``, `$()`, `>`, `<` are all blocked
- **Output limits**: 10KB max response, 50KB max file read
- **Tunnel**: ngrok/Cloudflare URLs are temporary and expire when the tunnel stops

## Architecture

```
┌────────────────┐         ┌──────────────────────────┐
│  Your Laptop   │         │  VPS (datops.ai)     │
│                │         │                          │
│  local-mcp-    │  ngrok  │  dat-agent-service       │
│  bridge:7077   │◄───────►│  (port 3018)             │
│                │  tunnel  │                          │
│  GET /tools    │         │  Connected Apps system   │
│  POST /execute │         │  executeExternalHttpTool  │
└────────────────┘         └──────────────────────────┘
```

The DAT agent's `executeExternalHttpTool()` calls your bridge through the tunnel with the stored auth header. The bridge executes the tool locally and returns the result.
