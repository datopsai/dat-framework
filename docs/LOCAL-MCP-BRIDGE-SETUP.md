# Local MCP Bridge — Setup & Operations Guide

> Connect your laptop to the DAT agent so it can browse files, run commands, write files, check git repos, test local APIs, and inspect your system remotely. Write operations require human approval before execution.

---

## What is the Local MCP Bridge?

The DAT agent runs on a remote VPS (datops.ai) inside Docker containers. By itself, it can only access files and data on the server. The **Local MCP Bridge** is a lightweight Node.js server that runs on your laptop and exposes a set of local tools (file browsing, command execution, git operations, port scanning, local API testing, and system inspection) to the DAT agent through a secure tunnel.

### How it works

```
┌─────────────────────────┐              ┌──────────────────────────────┐
│      YOUR LAPTOP        │              │      VPS (datops.ai)     │
│                         │              │                              │
│  ┌───────────────────┐  │    ngrok     │  ┌────────────────────────┐  │
│  │ local-mcp-bridge  │  │◄────────────►│  │   dat-agent-service    │  │
│  │   (port 7077)     │  │   tunnel     │  │     (port 3018)        │  │
│  └───────────────────┘  │              │  └────────────────────────┘  │
│                         │              │                              │
│  19 tools in 6 groups:  │              │  Calls:                      │
│  • Filesystem (5)       │              │  • GET /tools (discovery)    │
│    list, read, search,  │              │  • POST /tools/execute       │
│    run_command, open_url │              │    with Bearer token auth    │
│  • System (3)           │              │                              │
│    system_info,         │              │  Tools appear as:            │
│    list_processes,      │              │  local-bridge/list_files     │
│    disk_usage           │              │  local-bridge/git_status     │
│  • Git (3)              │              │  local-bridge/port_status    │
│    status, log, diff    │              │  local-bridge/write_file     │
│  • Dev & Network (4)    │              │  local-bridge/run_terminal   │
│    port_status,         │              │  ...etc                      │
│    curl_local, npm_info,│              │                              │
│    run_test             │              │  Write tools require human   │
│  • Environment (1)      │              │  approval (HITL) before      │
│    environment_vars     │              │  execution + trust ≥70       │
│  • Write (3) ⚡         │              │                              │
│    write_file,          │              │                              │
│    patch_file,          │              │                              │
│    run_terminal         │              │                              │
└─────────────────────────┘              └──────────────────────────────┘
```

The DAT agent's Connected Apps system calls your bridge through the tunnel URL. The bridge executes the tool locally on your laptop and returns the result. All communication is over HTTPS (via the tunnel) and authenticated with a Bearer token.

---

## Prerequisites

- **Node.js 18+** installed on your laptop (`node --version`)
- **ngrok** free account (for the tunnel — sign up at [ngrok.com/signup](https://ngrok.com/signup))
- A **DAT platform account** with admin access (to register the Connected App)

---

## Quick Start (One Command)

The bridge has **built-in ngrok** support — no separate terminal or ngrok CLI needed.

```bash
cd tools/local-mcp-bridge
npm install
cp .env.example .env
```

Edit `.env` with your values:

```env
BRIDGE_SECRET=<generate: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
NGROK_AUTHTOKEN=<from https://dashboard.ngrok.com/get-started/your-authtoken>
ALLOWED_PATHS=~/Desktop,~/Documents,~/Downloads
```

Start:

```bash
npm start
```

That's it. One terminal. The bridge starts, opens an ngrok tunnel automatically, and prints the public URL. Register the URL in Dashboard → Settings → Connected Apps, or set up auto-registration (see below).

---

## Detailed Setup

### Step 1: Install the bridge

```bash
cd tools/local-mcp-bridge
npm install
```

This installs `express` (HTTP server), `open` (browser URLs), and `@ngrok/ngrok` (built-in tunnel).

### Step 2: Create your configuration

```bash
cp .env.example .env
```

Generate a random secret for authentication:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy the output and paste it as `BRIDGE_SECRET` in your `.env` file:

```env
BRIDGE_SECRET=<paste-your-64-character-hex-string-here>
BRIDGE_PORT=7077
ALLOWED_PATHS=~/Desktop,~/Documents,~/Downloads
```

### Step 3: Set up the tunnel

**Option A: Built-in ngrok (recommended — one terminal, one command)**

1. Sign up for a free ngrok account at [ngrok.com/signup](https://ngrok.com/signup)
2. Copy your authtoken from [dashboard.ngrok.com/get-started/your-authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)
3. Add it to your `.env`:

```env
NGROK_AUTHTOKEN=2abc123def456_your_authtoken_here
```

That's all. When the bridge starts, it will automatically create an ngrok tunnel.

**Option B: Manual ngrok (separate terminal)**

If you prefer running ngrok yourself (e.g., you use ngrok for other things), skip `NGROK_AUTHTOKEN` and run ngrok manually:

```bash
# Terminal 2
ngrok http 7077
```

Then set the URL in `.env`:

```env
TUNNEL_URL=https://a1b2c3d4.ngrok-free.app
```

#### Customize allowed paths (optional)

By default, the bridge can only access `~/Desktop`, `~/Documents`, and `~/Downloads`. To use git, npm, or test tools on your project folders, add them to `ALLOWED_PATHS`:

```env
# Add your project folder (required for git_status, npm_info, run_test, etc.)
ALLOWED_PATHS=~/Desktop,~/Documents,~/Downloads,~/kya-platform

# Multiple projects
ALLOWED_PATHS=~/Desktop,~/Documents,~/Downloads,~/kya-platform,~/other-project

# Or allow the entire home directory (less restrictive)
ALLOWED_PATHS=~
```

> **Tip:** Git, npm, and test tools require the project directory to be in `ALLOWED_PATHS`. If you see "Path not allowed" errors, add your project path here.

### Step 4: Start the bridge

```bash
npm start
```

With built-in ngrok (`NGROK_AUTHTOKEN` set), you'll see:

```
╔══════════════════════════════════════════════════╗
║         DAT Local MCP Bridge v1.3.0              ║
╚══════════════════════════════════════════════════╝

  Server:   http://localhost:7077
  Tools:    19 tools available
  Auth:     Bearer token required
  Paths:    /Users/you/Desktop, /Users/you/Documents, /Users/you/Downloads

  Tools:
    • list_files — List files and directories in allowed paths...
    • read_file — Read the contents of a text file (max 50KB)...
    ...

  Starting ngrok tunnel...
  Tunnel:   https://a1b2c3d4.ngrok-free.app
  ✓ ngrok tunnel active (built-in — no separate terminal needed)

  ✓ Ready! Create an agent task: "List files on my Desktop"
```

### Step 5: Register with DAT agent

You have two options:

#### Option A: Register via Dashboard (Recommended for first time)

1. Go to **https://www.datops.ai/pages/dashboard-settings.html**
2. Click the **Integrations** tab
3. In the **MCP Connected Apps** card, click **"Add Server"**
4. Fill in:
   - **Name**: `local-bridge`
   - **Server URL**: `https://a1b2c3d4.ngrok-free.app` (the URL from bridge output)
   - **Auth Header**: `Bearer <your-BRIDGE_SECRET-from-.env>`
5. Click **Register**

The system will discover your 19 tools automatically. You should see them listed in the Connected Apps table.

#### Option B: Full auto-registration via .env

Add these values to your `.env` for a completely hands-free experience:

```env
NGROK_AUTHTOKEN=<your-ngrok-authtoken>
DAT_AGENT_URL=https://www.datops.ai
DAT_ADMIN_SECRET=<your-admin-secret-from-VPS>
ORG_DID=<your-organization-DID>
```

**Where to find these values:**
- `DAT_ADMIN_SECRET`: Same as `REPUTATION_ADMIN_SECRET` in `/path/to/dat-platform/.env` on the VPS
- `ORG_DID`: Dashboard → Settings → General tab (or from your agent's DID prefix)

With all values set, `npm start` does everything:
1. Starts the bridge server
2. Opens an ngrok tunnel
3. Registers with the DAT agent automatically
4. Unregisters on shutdown (Ctrl+C)

```
  Starting ngrok tunnel...
  Tunnel:   https://a1b2c3d4.ngrok-free.app
  ✓ ngrok tunnel active (built-in — no separate terminal needed)
  ✓ Registered with DAT agent (app ID: abc123, 19 tools discovered)

  ✓ Ready! Create an agent task: "List files on my Desktop"
```

> **Note:** The ngrok URL changes on each restart (free plan), but since the bridge auto-registers on every startup, this is handled automatically.

### Step 6: Test it!

Create a task in the DAT Agent chat (Dashboard → Agent Framework):

> "List the files on my Desktop and tell me what you find"

The agent will use `local-bridge/list_files` to browse your local filesystem and report back.

**More example tasks:**
- "What's my system info? CPU, memory, OS?"
- "Search for files containing 'TODO' in my Documents folder"
- "Show me the running Node.js processes"
- "Read the file ~/Documents/notes.txt"
- "How much disk space do I have left?"
- "Check my git status on the kya-platform repo"
- "Show me the last 5 commits with author names"
- "What ports are listening on my machine? Check 3000, 5432, 7077"
- "Test my local API at http://localhost:7077/tools"
- "Check for npm vulnerabilities in my project"
- "Run the tests in my project folder"
- "Show me my Node-related environment variables"

---

## Available Tools Reference (19 tools)

### Filesystem & System (8 tools)

| Tool | Description | Arguments | Security |
|------|-------------|-----------|----------|
| `list_files` | List files/directories with size and date | `path` (required), `recursive` (bool) | Allowed paths only |
| `read_file` | Read text file content | `path` (required), `maxLines` (number) | 50KB max, sensitive files blocked |
| `system_info` | OS, CPU, memory, uptime, hostname | (none) | Read-only system info |
| `run_command` | Execute shell commands | `command` (required), `cwd` (dir) | Allowlisted commands only |
| `list_processes` | Running processes (ps aux) | `filter` (name filter) | Read-only |
| `open_url` | Open URL in default browser | `url` (required, http/https) | URL validation |
| `search_files` | Grep-like content search | `query`, `path` (required), `filePattern`, `maxResults` | Allowed paths only |
| `disk_usage` | Disk usage (df -h) | (none) | Read-only |

### Git (3 tools)

| Tool | Description | Arguments | Security |
|------|-------------|-----------|----------|
| `git_status` | Branch, staged/unstaged/untracked changes, ahead/behind | `path` (required) | Read-only, allowed paths |
| `git_log` | Recent commits with hash, author, date, message | `path` (required), `limit` (max 50), `author` | Read-only |
| `git_diff` | Uncommitted changes in unified diff format | `path` (required), `staged` (bool), `file` | Read-only, max 500 lines |

### Dev & Network (4 tools)

| Tool | Description | Arguments | Security |
|------|-------------|-----------|----------|
| `port_status` | Check which ports are listening (PID + process name) | `ports` (array, required, max 20) | Read-only (lsof/ss) |
| `curl_local` | HTTP requests to localhost only (test local APIs) | `url` (required), `method`, `headers`, `body` | localhost/127.0.0.1/::1 only, 5s timeout |
| `npm_info` | Package count, vulnerabilities, outdated packages | `path` (required), `checkOutdated` (bool) | Read-only, no install |
| `run_test` | Run allowlisted test commands | `command`, `cwd` (required), `timeout` (max 60s) | Allowlisted runners only |

### Environment (1 tool)

| Tool | Description | Arguments | Security |
|------|-------------|-----------|----------|
| `environment_vars` | List env vars matching a filter pattern | `filter` (pattern, e.g. "NODE", "PORT") | Sensitive vars hidden |

### Write Tools (3 tools) — Require Human Approval

These tools can modify files and run arbitrary commands. They are **only available at OPEN sandbox level (trust >= 70)** and **every execution requires human approval** via the dashboard chat UI before it runs.

| Tool | Description | Arguments | Security |
|------|-------------|-----------|----------|
| `write_file` | Create or overwrite a file | `path` (required), `content` (required), `createDirectories` (optional) | Path allowed + not blocked, max 100KB, no binary |
| `patch_file` | Search-and-replace edit on existing file | `path` (required), `search` (required), `replace` (required), `all` (optional) | File must exist, search must match, max 200KB file |
| `run_terminal` | Execute any shell command | `command` (required), `cwd` (optional), `timeout` (max 60s) | Catastrophic patterns blocked (rm -rf /, mkfs, fork bombs) |

### Trust sandbox levels

Tools are filtered by the agent's trust score:

| Sandbox Level | Trust Score | Available Tools |
|---------------|-------------|-----------------|
| STRICT | 0–29 | `system_info`, `disk_usage`, `environment_vars` |
| ADAPTIVE | 30–69 | All above + `list_files`, `read_file`, `run_command`, `list_processes`, `search_files`, `git_status`, `git_log`, `git_diff`, `port_status`, `npm_info`, `run_test` |
| OPEN | 70–100 | All above + `open_url`, `curl_local`, `write_file`*, `patch_file`*, `run_terminal`* |

\* Requires human approval before execution

---

## Security

### What the bridge protects

| Protection | Details |
|------------|---------|
| **Authentication** | Bearer token required on all tool executions (tool discovery is public, matching DAT protocol) |
| **Filesystem restriction** | Only directories listed in `ALLOWED_PATHS` are accessible |
| **Sensitive file blocking** | `.env`, `.ssh`, `.gnupg`, `.aws`, `credentials`, `*.pem`, `*.key`, `*.p12` automatically blocked from reading |
| **Command allowlist** | Only read-only commands: `ls`, `cat`, `head`, `tail`, `find`, `grep`, `wc`, `du`, `df`, `ps`, `whoami`, `pwd`, `date`, `which`, `uname`, `sort`, `uniq`, `file`, `stat`, `tree`, `echo` |
| **Metacharacter blocking** | `\|`, `;`, `&`, `` ` ``, `$()`, `>`, `<` are all blocked — no command chaining or piping |
| **Git read-only** | Only status, log, diff — no push, pull, commit, reset, or checkout |
| **localhost-only HTTP** | `curl_local` restricted to localhost/127.0.0.1/::1 — cannot reach external servers |
| **Test runner allowlist** | Only npm test, vitest, jest, pytest, cargo test, go test — 60s timeout |
| **Env var filtering** | Vars containing SECRET, PASSWORD, KEY, TOKEN, CREDENTIAL, etc. are hidden |
| **Output sanitization** | Bearer tokens and hex secrets redacted from output (e.g., process lists) |
| **Output limits** | 10KB max response, 50KB max file read |
| **Tunnel security** | ngrok/Cloudflare URLs are temporary — expire when tunnel stops |

### What the bridge cannot do

- Write, modify, or delete any files
- Execute arbitrary commands (only the allowlist)
- Access paths outside `ALLOWED_PATHS`
- Read sensitive config files (`.env`, SSH keys, etc.)
- Chain shell commands (metacharacters blocked)
- Push, pull, or commit in git repos
- Make HTTP requests to external servers (localhost only)
- Reveal secret environment variables
- Stay accessible after you stop the tunnel

---

## Configuration Reference

All settings are in the `.env` file:

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BRIDGE_SECRET` | Yes | — | Bearer token for authentication |
| `BRIDGE_PORT` | No | `7077` | HTTP server port |
| `ALLOWED_PATHS` | No | `~/Desktop,~/Documents,~/Downloads` | Comma-separated accessible directories |
| `NGROK_AUTHTOKEN` | No | — | ngrok authtoken for built-in tunnel (recommended) |
| `DAT_AGENT_URL` | No | — | DAT platform URL (for auto-registration) |
| `DAT_ADMIN_SECRET` | No | — | Admin secret (for auto-registration) |
| `ORG_DID` | No | — | Organization DID (for auto-registration) |
| `TUNNEL_URL` | No | — | Manual tunnel URL (only if NOT using `NGROK_AUTHTOKEN`) |

---

## Troubleshooting

### Bridge starts but agent can't reach it

1. **Is the tunnel running?** If using built-in ngrok, check the startup output for "ngrok tunnel active". If using manual ngrok, check `ngrok http 7077` is active in another terminal
2. **Is the URL correct?** The ngrok URL changes on every restart. With built-in ngrok + auto-registration this is handled automatically. Otherwise, update the Connected App server URL in the dashboard (Agent Framework page → Local Bridge → Update URL)
3. **Is the auth header correct?** Must be exactly `Bearer <your-BRIDGE_SECRET>` (with space after Bearer)

### ngrok tunnel fails to start

```
✗ ngrok tunnel failed: authentication failed
```

Check that `NGROK_AUTHTOKEN` in `.env` is correct. Get your token from [dashboard.ngrok.com/get-started/your-authtoken](https://dashboard.ngrok.com/get-started/your-authtoken).

### "Path not allowed" errors

The tool tried to access a directory outside your `ALLOWED_PATHS`. Edit `.env` to add the path:

```env
ALLOWED_PATHS=~/Desktop,~/Documents,~/Downloads,~/my-project
```

### "Command not allowed" errors

The agent tried to run a command not in the allowlist. Only read-only commands are permitted for security. If you need additional commands, add them to `ALLOWED_COMMANDS` in `server.js`.

### Agent doesn't see the tools

1. Check the bridge is running: `curl http://localhost:7077/tools`
2. Check tunnel is forwarding: `curl https://your-ngrok-url.ngrok-free.app/tools`
3. Re-discover tools: Dashboard → Settings → Connected Apps → click "Discover" on your bridge entry

### ngrok URL expired

Free ngrok URLs change on restart. Either:
- Update the server URL in Dashboard → Settings → Connected Apps
- Or use auto-registration: set `TUNNEL_URL` in `.env` and restart both ngrok and the bridge

### Auto-registration fails

```
✗ Registration failed: HTTP 403
```

Check that `DAT_ADMIN_SECRET` matches `REPUTATION_ADMIN_SECRET` on the VPS (in `/path/to/dat-platform/.env`).

```
✗ Registration failed: HTTP 409
```

An app named `local-bridge` already exists. Delete it from Dashboard → Settings → Connected Apps, then restart.

---

## Daily Workflow

Once set up with built-in ngrok + auto-registration, your daily workflow is just one command:

```bash
cd tools/local-mcp-bridge && npm start

# Go to Dashboard → Agent Framework
# Create tasks that interact with your local machine!
# When done: Ctrl+C (auto-unregisters and closes tunnel)
```

If using manual ngrok (no `NGROK_AUTHTOKEN`), you'll need two terminals:

```bash
# Terminal 1: Start the bridge
cd tools/local-mcp-bridge && npm start

# Terminal 2: Start the tunnel
ngrok http 7077

# Update the URL in Agent Framework → Local Bridge → Update URL
# When done: Ctrl+C both terminals
```
