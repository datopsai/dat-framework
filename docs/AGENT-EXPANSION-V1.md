# DAT Agent Expansion v1.0 — Write Capabilities, Browser MCP, SaaS Integrations

> Three-phase expansion adding write tools to the Local Bridge, a headless browser MCP server with Playwright, and a SaaS integration discovery catalog.

**Date**: February 20, 2026
**Commits**: `78e7e45`, `f90160f`, `7d5c1a6`
**Files changed**: 16 (1 new file, 15 modified)
**Lines added**: ~1,206

---

## Table of Contents

1. [Overview](#overview)
2. [Phase A — Write Capabilities (Local Bridge v1.4.0)](#phase-a--write-capabilities-local-bridge-v140)
3. [Phase B — Browser MCP Server (7th Built-in Server)](#phase-b--browser-mcp-server-7th-built-in-server)
4. [Phase C — SaaS Integration Catalog UI](#phase-c--saas-integration-catalog-ui)
5. [Security Model](#security-model)
6. [Deployment](#deployment)
7. [Verification](#verification)

---

## Overview

Before this expansion, the DAT agent had 6 built-in MCP servers (filesystem, shell, web, http, email, delegation) and could connect to external MCP servers via the Connected Apps system. However, three capability gaps existed:

| Gap | Problem | Solution |
|-----|---------|----------|
| **Write access** | Agent could read files and run read-only commands on the user's laptop but couldn't write files or run arbitrary commands | Phase A: 3 new write tools in Local Bridge |
| **Browser autonomy** | Agent could fetch URLs and parse HTML but couldn't interact with web pages (click, fill forms, take screenshots) | Phase B: 6-tool Browser MCP server with Playwright |
| **SaaS discovery** | Users had to manually configure community MCP servers with no guidance | Phase C: Catalog UI with setup guides and pre-filled registration |

All three phases preserve the existing security model: trust-gated sandbox levels control which tools are available, and human-in-the-loop (HITL) approval gates protect write/interaction operations.

---

## Phase A — Write Capabilities (Local Bridge v1.4.0)

**Commit**: `78e7e45` — *Add write tools to local bridge v1.4.0 (write_file, patch_file, run_terminal)*
**Files**: `tools/local-mcp-bridge/server.js` (+283 lines), `docs/LOCAL-MCP-BRIDGE-SETUP.md`, `tools/local-mcp-bridge/package.json`

### What Changed

The Local MCP Bridge (the lightweight Node.js server that runs on the user's laptop and tunnels tools to the DAT agent via ngrok) was upgraded from v1.3.0 to v1.4.0 with 3 new write tools.

### New Tools

| Tool | Risk | Sandbox | Approval | Description |
|------|------|---------|----------|-------------|
| `write_file` | high | OPEN | yes | Create or overwrite a text file |
| `patch_file` | high | OPEN | yes | Search-and-replace edit on an existing file |
| `run_terminal` | critical | OPEN | yes | Execute any shell command (not limited to read-only allowlist) |

The bridge now has 19 tools across 7 groups (filesystem: 5, system: 3, git: 3, dev/network: 3, environment: 1, write: 3, meta: 1).

### write_file

Creates or overwrites a file within the configured `ALLOWED_PATHS`.

**Security checks**:
- Path must pass `isPathAllowed()` (within configured allowed directories)
- Path must NOT match `BLOCKED_FILE_PATTERNS` or `BLOCKED_FILE_EXTENSIONS` (blocks `.env`, `.pem`, `.key`, `.ssh/`, credentials files)
- Max content size: 100KB
- Binary content rejected (checks for `\x00` null bytes)
- If `createDirectories: true`, parent directories are created — but only if the parent path is within allowed paths

**Parameters**:
- `path` (string, required) — file path to write
- `content` (string, required) — text content
- `createDirectories` (boolean, optional) — create parent directories if they don't exist

### patch_file

Applies a search-and-replace edit to an existing file. Designed for code editing — the agent proposes specific text replacements that the user approves.

**Security checks**:
- Same path/blocked checks as `write_file`
- File must exist (prevents creating files via side effect)
- Search string must be found in the file (errors if not found, preventing silent no-ops)
- Max file size for patching: 200KB

**Parameters**:
- `path` (string, required) — file to patch
- `search` (string, required) — exact text to find
- `replace` (string, required) — replacement text
- `all` (boolean, optional) — replace all occurrences vs. first only

### run_terminal

Executes an arbitrary shell command. Unlike the existing `run_command` tool (which is restricted to a read-only allowlist of safe commands like `ls`, `cat`, `grep`), `run_terminal` allows any command. Human approval is the primary safety gate.

**Security checks**:
- 9 catastrophic command patterns are blocked even after HITL approval:
  - `rm -rf /` (and `rm -fr /`) — recursive root deletion
  - `mkfs` — filesystem formatting
  - `dd if=` — raw disk writes
  - Fork bombs (`:(){ :|:& };:`)
  - Device overwrites (`> /dev/sda`, `> /dev/nvme`)
  - `chmod 777 /` and `chown -R` on root
- Working directory must be within `ALLOWED_PATHS` (defaults to first allowed path)
- Timeout: max 60 seconds, default 30 seconds
- Max output buffer: 100KB (10x the standard read-only limit)

**Parameters**:
- `command` (string, required) — shell command to execute
- `cwd` (string, optional) — working directory
- `timeout` (number, optional) — timeout in seconds

### How HITL Approval Works

All three write tools have `requiresApproval: true` and `minSandboxLevel: 'OPEN'`. The flow:

```
Agent proposes tool call → Orchestrator sees requiresApproval
  → Creates TaskApproval record in database
  → Publishes approval_required event via Redis Pub/Sub
  → SSE pushes event to user's browser
  → User sees tool name + arguments in chat UI
  → User clicks Approve or Reject
  → Response flows back via Redis Pub/Sub
  → Orchestrator resumes or skips the tool call
```

No changes were needed in the backend — the bridge is a Connected App. Its tools are auto-discovered via `GET /tools`, and the `requiresApproval` and `minSandboxLevel` fields flow through the existing orchestrator HITL pipeline.

---

## Phase B — Browser MCP Server (7th Built-in Server)

**Commit**: `f90160f` — *Add Browser MCP server with 6 Playwright tools (7th built-in server)*
**Files**: `src/services/dat-agent/src/mcp-servers/browser.ts` (new, 538 lines), + 8 modified files

### What Changed

A new built-in MCP server gives the DAT agent a headless Chromium browser via Playwright. The agent can navigate to URLs, take screenshots for visual analysis, extract structured data via CSS selectors, click elements, and fill forms — all with trust-gated access control and SSRF protection.

### New Tools

| Tool | Risk | Sandbox | Approval | Description |
|------|------|---------|----------|-------------|
| `browse_url` | medium | ADAPTIVE | no | Navigate to URL, return page text (HTML stripped) |
| `screenshot_page` | medium | ADAPTIVE | no | Take screenshot, return base64 JPEG for LLM vision |
| `extract_data` | low | ADAPTIVE | no | Extract text/attributes by CSS selector |
| `get_page_info` | low | ADAPTIVE | no | Get current URL, title, and all links |
| `click_element` | high | OPEN | yes | Click element by CSS selector or visible text |
| `fill_form` | high | OPEN | yes | Fill form fields, optionally submit |

### Architecture

```
┌──────────────────────────────────────────────────────┐
│                    dat-agent:3018                     │
│                                                      │
│  Orchestrator → mcpClient → browser.ts               │
│                                                      │
│     ┌────────────────────────────────────────┐       │
│     │        Browser MCP Server              │       │
│     │                                        │       │
│     │  ┌─────────┐    Lazy-loaded singleton  │       │
│     │  │ Chromium │◄── via Playwright API     │       │
│     │  │(headless)│    (1 browser, 1 page)   │       │
│     │  └─────────┘                           │       │
│     │                                        │       │
│     │  SSRF: validateUrl() before navigation │       │
│     │  Rate: per-tool per-minute Redis limits │       │
│     │  Output: sanitizeOutput() + truncate   │       │
│     └────────────────────────────────────────┘       │
└──────────────────────────────────────────────────────┘
```

**Browser lifecycle**:
- Single headless Chromium instance, lazy-launched on first `browse_url` call
- Module-level singleton (`let browser`, `let page`)
- `getBrowser()` creates the browser instance if not running or disconnected
- `getPage()` creates a new page/context if the current one is closed
- `closeBrowser()` exported and called by the orchestrator in `executeTask()`'s `finally` block after each task completes
- Media, fonts, and images are blocked via `page.route()` for speed (stylesheets kept for layout)

**Viewport**: 1280x720, custom user agent `DAT-Agent-Browser/1.0 (Headless Chromium)`

### Tool Details

#### browse_url

1. Validates URL via `validateUrl()` from `networkSecurity.ts` (SSRF protection — blocks private IPs, Docker hostnames, cloud metadata endpoints)
2. Navigates with `page.goto()` using `domcontentloaded` wait strategy (30s timeout)
3. Optionally waits for a CSS selector (`waitFor` parameter, 10s timeout)
4. Waits 1s for dynamic content rendering
5. Extracts `page.innerText('body')`, sanitizes (strips internal IPs, Docker names, JWTs), truncates to 50KB

#### screenshot_page

- JPEG format, quality 50 (balances size vs. readability)
- Max size: 200KB (returns error if exceeded)
- Returns base64-encoded data URL for LLM vision analysis
- Full page scrollable screenshot available via `fullPage: true`

#### extract_data

- CSS selector-based extraction (e.g., `h1`, `.price`, `a[href]`)
- Can extract text content (default) or a specific attribute (`href`, `src`, etc.)
- Returns up to 50 elements (configurable `limit` parameter, default 20)

#### get_page_info

- Returns current URL, title, and all links (up to 100)
- Each link includes visible text (truncated to 80 chars) and href

#### click_element

- Requires human approval (`requiresApproval: true`, OPEN sandbox)
- Supports two targeting methods: CSS selector or visible text
- Waits for navigation/load after click (10s timeout)
- Returns the new URL and title after navigation

#### fill_form

- Requires human approval (`requiresApproval: true`, OPEN sandbox)
- Takes an array of `{selector, value}` field descriptions (max 20)
- Uses Playwright's `page.fill()` (clears existing value, types new one)
- Optional form submission via `submit: true` with configurable submit button selector
- Returns per-field success/failure messages

### Rate Limits

Added to `networkSecurity.ts`:

```
browse_url:      STRICT: 0, ADAPTIVE: 10/min, OPEN: 30/min
screenshot_page: STRICT: 0, ADAPTIVE: 5/min,  OPEN: 15/min
extract_data:    STRICT: 0, ADAPTIVE: 15/min, OPEN: 30/min
get_page_info:   STRICT: 0, ADAPTIVE: 15/min, OPEN: 30/min
click_element:   STRICT: 0, ADAPTIVE: 0/min,  OPEN: 10/min
fill_form:       STRICT: 0, ADAPTIVE: 0/min,  OPEN: 5/min
```

Read-only tools (`browse_url`, `screenshot_page`, `extract_data`, `get_page_info`) are available at ADAPTIVE sandbox level. Interactive tools (`click_element`, `fill_form`) are blocked at ADAPTIVE (rate = 0) and only available at OPEN (trust >= 70).

### Files Modified

| File | Change |
|------|--------|
| `dat-agent/src/mcp-servers/browser.ts` | **New file** — 6 tools, browser lifecycle, tool executor |
| `dat-agent/src/services/toolRegistry.ts` | Import `BROWSER_TOOLS`, register `'browser'` server, add to `BUILTIN_SERVERS` |
| `dat-agent/src/services/mcpClient.ts` | Import `executeBrowserTool`, add `case 'browser'` in switch, add to `NETWORK_SERVERS` |
| `dat-agent/src/lib/networkSecurity.ts` | Add 6 browser tool entries to `RATE_LIMITS` |
| `dat-agent/src/services/orchestrator.ts` | Import `closeBrowser`, call in `finally` block of `executeTask()` |
| `dat-agent/Dockerfile` | Add `chromium nss freetype harfbuzz ca-certificates ttf-freefont` APK packages, set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` and `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` env vars |
| `dat-agent/package.json` | Add `"playwright": "^1.58.2"` dependency |
| `package-lock.json` | Updated with playwright resolution |

### Alpine Linux Compatibility

Playwright normally bundles its own Chromium binary, but it doesn't work on Alpine Linux (musl libc). The solution:

1. **Base stage**: Install Alpine's system Chromium via APK (`chromium` package + font/rendering dependencies)
2. **Deps stage**: Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` to prevent downloading the bundled browser during `npm install`
3. **Runner stage**: Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser` to tell Playwright to use the system binary
4. **Code**: `getBrowser()` reads `process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` and passes it to `pw.chromium.launch({ executablePath })`

This approach keeps the Docker image smaller (no duplicate Chromium) and ensures Alpine compatibility.

---

## Phase C — SaaS Integration Catalog UI

**Commit**: `7d5c1a6` — *Add SaaS integration catalog UI (Community Connectors)*
**Files**: `website/pages/dashboard-settings.html` (+138 lines), `website/js/dashboard-settings.js` (+132 lines)

### What Changed

A new "Community Connectors" card on the Settings > Integrations tab provides a discovery catalog of 6 popular MCP servers. Each entry includes a setup guide and a "Register" button that pre-fills the existing Connected Apps registration modal.

### Catalog Entries

| Connector | Icon | npm Package | Description |
|-----------|------|-------------|-------------|
| GitHub | `🐙` | `@modelcontextprotocol/server-github` | Repos, issues, PRs, actions, code search |
| PostgreSQL | `🐘` | `@modelcontextprotocol/server-postgres` | Query databases, inspect schemas, run SQL |
| Slack | `💬` | `@modelcontextprotocol/server-slack` | Send/read messages, list channels, search |
| Notion | `📝` | `@anthropics/notion-mcp` | Pages, databases, search, create content |
| Google Drive | `📁` | `@anthropics/gdrive-mcp` | Files, folders, search, permissions |
| Linear | `📐` | `@modelcontextprotocol/server-linear` | Issues, projects, cycles, team management |

### UI Design

The catalog is rendered as a 3-column responsive grid (2 columns on tablets, 1 on mobile) with purple-themed glass morphism cards matching the existing dashboard aesthetic.

Each card shows:
- Icon + name header
- Short description
- **Register** button — opens the existing "Connect MCP Server" modal pre-filled with the connector's name, display name, and server URL hint
- **Setup Guide** button — toggles an expandable section with step-by-step instructions for getting API keys and running the MCP server

### Implementation

**HTML** (`dashboard-settings.html`):
- New `community-connectors-card` div placed between the MCP Servers card and Email card
- Card spans full grid width (`grid-column: 1 / -1`)
- `communityConnectorsGrid` div populated by JavaScript
- CSS styles added inline (matching existing dashboard pattern): grid layout, card hover effects, register/guide buttons, expanded guide state, light theme overrides, responsive breakpoints

**JavaScript** (`dashboard-settings.js`):
- `COMMUNITY_CONNECTORS` array — 6 entries, each with `name`, `displayName`, `icon`, `description`, `serverCommand`, `setupGuide`, `serverUrlHint`
- `renderCommunityConnectors()` — creates card DOM elements, wires register and guide toggle event listeners
- `openRegisterConnectorModal(connector)` — pre-fills the existing Add App modal fields (`appName`, `appDisplayName`, `appServerUrl`, `appSandboxLevel`) and opens it
- Called from `DOMContentLoaded` handler

### stdio vs HTTP Transport Note

Community MCP servers typically use **stdio transport** (the process communicates via stdin/stdout). The DAT Connected Apps system uses **HTTP** (`GET /tools`, `POST /tools/execute`). For stdio servers, users need an HTTP adapter like `mcp-proxy` or `supergateway` that wraps the stdio process as an HTTP server. Each connector's setup guide mentions this requirement. Native stdio transport support in the DAT agent is deferred to future work.

---

## Security Model

All three phases operate within the existing DAT trust-gated security framework:

### Trust → Sandbox → Tools

```
Trust Score    Sandbox Level    Available Tools
─────────     ──────────────   ────────────────────────────────────────
 0–29         STRICT           filesystem only (read_file, list, search)
30–69         ADAPTIVE         + shell, web, http, email (read), browser (read)
70–100        OPEN             + all write tools, click, fill_form, run_terminal
```

### HITL Approval Matrix

| Tool | Phase | Approval Required | Rationale |
|------|-------|-------------------|-----------|
| `write_file` | A | Yes | Modifies files on user's laptop |
| `patch_file` | A | Yes | Edits existing files |
| `run_terminal` | A | Yes | Arbitrary command execution |
| `click_element` | B | Yes | Interacts with web pages (could trigger purchases, logins) |
| `fill_form` | B | Yes | Enters data into web forms |
| `browse_url` | B | No | Read-only page content extraction |
| `screenshot_page` | B | No | Read-only visual capture |
| `extract_data` | B | No | Read-only CSS selector extraction |
| `get_page_info` | B | No | Read-only link enumeration |

### Defense in Depth

1. **Trust gate**: Tools filtered by sandbox level before the agent can even see them
2. **Rate limiting**: Per-tool per-minute Redis counters prevent abuse
3. **SSRF protection**: DNS resolution + IP blacklist blocks access to private networks, Docker internals, cloud metadata
4. **HITL approval**: Write and interaction tools pause for human review
5. **Catastrophic pattern blocking**: Known dangerous commands blocked even after approval (Phase A)
6. **Path allowlisting**: Bridge tools restricted to configured directories
7. **Output sanitization**: Internal IPs, Docker hostnames, JWTs stripped from all outputs
8. **Resource limits**: File sizes, timeouts, buffer sizes capped

---

## Deployment

### Local Bridge (Phase A)

```bash
# Restart the bridge to pick up v1.4.0
cd tools/local-mcp-bridge
npm start

# Verify 19 tools appear (was 16)
curl -H "Authorization: Bearer $BRIDGE_SECRET" http://localhost:7077/tools | jq '.tools | length'
```

### Browser MCP Server (Phase B)

```bash
# Install playwright (downloads Chromium types)
cd src/services/dat-agent
npm install

# Type-check
npx tsc --noEmit

# Rebuild Docker image
cd /path/to/dat-platform
docker compose -f docker-compose.yml -f docker-compose.prod.yml build dat-agent-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d dat-agent-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### SaaS Catalog UI (Phase C)

No backend deployment needed — frontend-only change. Clear browser cache or hard-refresh the Settings page (`dashboard-settings.js?v=8`).

---

## Verification

### Phase A — Write Tools

1. Start bridge: `cd tools/local-mcp-bridge && npm start`
2. On dashboard Settings > Integrations, verify Connected Apps shows the bridge with updated tool count
3. On Agent Framework page, verify Tools panel shows `write_file`, `patch_file`, `run_terminal` with `[External]` badge
4. Create task: *"Create a file called hello.txt on my Desktop with 'Hello World' content"*
5. Verify HITL approval prompt appears in chat UI before execution
6. Approve — verify file created on laptop
7. Create task: *"In hello.txt on my Desktop, replace 'Hello World' with 'Hello DAT'"*
8. Approve — verify file patched
9. Create task: *"Run 'ls -la ~/Desktop' in my terminal"*
10. Approve — verify command output displayed

### Phase B — Browser MCP Server

1. Verify tools endpoint: `curl http://localhost:3018/api/v1/agent/tools | jq '.browser'`
2. Create task: *"Search Google for 'DAT platform trust scoring' and tell me the top 3 results"*
3. Agent should use `browse_url` → `extract_data` to get results (no approval needed — read-only)
4. Create task: *"Go to example.com and click the 'More information' link"*
5. Verify HITL approval prompt for `click_element` — approve and verify navigation
6. Docker build: `docker compose build dat-agent-service` — verify Chromium installs via APK

### Phase C — SaaS Catalog

1. Navigate to Settings > Integrations tab
2. Scroll to "Community Connectors" section — verify 6 cards displayed in 3-column grid
3. Click "Setup Guide" on GitHub — verify guide expands with instructions
4. Click "Register" on GitHub — verify Add App modal opens pre-filled with `github`, `GitHub`, `http://localhost:8100`
5. Verify responsive layout: resize to tablet width (2 columns) and mobile (1 column)
6. Verify light theme: toggle theme — cards should have appropriate light-mode colors

---

## Summary

| Phase | Commit | Files | Lines | Key Change |
|-------|--------|-------|-------|------------|
| A | `78e7e45` | 4 | +314 | 3 write tools in Local Bridge v1.4.0 |
| B | `f90160f` | 9 | +621 | 6-tool Browser MCP server (Playwright + Chromium) |
| C | `7d5c1a6` | 3 | +271 | 6-entry SaaS connector catalog UI |
| **Total** | | **16** | **+1,206** | |

The DAT agent now has **7 built-in MCP servers** (filesystem, shell, web, http, email, delegation, browser), the Local Bridge exposes **19 tools** (up from 16), and users can discover and register community MCP servers from the dashboard.
