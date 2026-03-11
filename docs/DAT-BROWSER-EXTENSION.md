# DAT Browser Extension — Setup & Operations Guide

**Version**: 1.0.0
**Status**: Phase 1 (read-only) + Phase 2 (interactive with HITL)

## Overview

The DAT Browser Extension connects your real Chrome browser to the DAT AI agent, enabling trust-gated browser automation with human-in-the-loop approval. Unlike the headless Playwright browser MCP server, this extension operates in your actual browser with live sessions, cookies, and authenticated pages.

### Use Cases
- "What page am I currently looking at?" (read page info)
- "Take a screenshot of this page" (capture viewport)
- "Find all the submit buttons on this form" (DOM inspection)
- "Click the Login button" (interactive, requires approval)
- "Fill out this form with my name and email" (interactive, requires approval)
- "Search for flights on my logged-in account" (multi-step with approvals)

## Architecture

```
┌──────────────────────────┐
│  Chrome Extension        │
│  (Manifest v3)           │
│  • Service Worker        │
│  • Content Script        │
│  • Popup UI              │
└──────────┬───────────────┘
           │ WebSocket (localhost:7078)
           ▼
┌──────────────────────────┐
│  Companion Server        │
│  (Express + WS)          │
│  • MCP endpoints         │
│  • SSE activity stream   │
│  • ngrok tunnel          │
└──────────┬───────────────┘
           │ HTTPS (ngrok tunnel)
           ▼
┌──────────────────────────┐
│  DAT Agent               │
│  (Connected App)         │
│  • Tool discovery        │
│  • Trust-gated execution │
│  • HITL approval flow    │
└──────────┬───────────────┘
           │ SSE
           ▼
┌──────────────────────────┐
│  Dashboard               │
│  • Approval UI           │
│  • Activity panel        │
└──────────────────────────┘
```

**Why a companion server?** Chrome extensions cannot run HTTP servers. The companion bridges between Chrome APIs and the MCP HTTP protocol (`GET /tools`, `POST /tools/execute`) that the DAT agent expects.

## Quick Start

### 1. Install the Chrome Extension

```bash
# Navigate to chrome://extensions in Chrome
# Enable "Developer mode" (top right toggle)
# Click "Load unpacked"
# Select: tools/dat-browser-extension/
```

### 2. Configure & Start the Companion Server

```bash
cd tools/dat-browser-connector
cp .env.example .env
# Edit .env — add NGROK_AUTHTOKEN, DAT_ADMIN_SECRET, ORG_DID
npm install
npm start
```

### 3. Verify Connection

- Click the DAT Browser Extension icon in Chrome toolbar
- Should show green dot + "Connected to companion server"
- Dashboard → Settings → Integrations should show `dat-browser` with 16 tools

### 4. Test

Create an agent task in the Dashboard → Agent Framework chat:

> "What page am I currently looking at?"

The agent should use `dat-browser/get_page_info` and return the URL + title of your active Chrome tab.

## Configuration

### `.env` Reference

| Variable | Default | Description |
|----------|---------|-------------|
| `CONNECTOR_PORT` | `7078` | HTTP + WebSocket server port |
| `CONNECTOR_SECRET` | (none) | Bearer token for auth. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `NGROK_AUTHTOKEN` | (none) | ngrok auth token for built-in tunnel. Get free: [ngrok.com/signup](https://ngrok.com/signup) |
| `DAT_AGENT_URL` | `https://www.datops.ai` | DAT platform URL |
| `DAT_ADMIN_SECRET` | (none) | Admin secret for Connected Apps registration |
| `ORG_DID` | (none) | Your organization DID |
| `TUNNEL_URL` | (none) | Manual tunnel URL (only if not using `NGROK_AUTHTOKEN`) |

## Tools Reference

### Phase 1: Read-Only Tools (ADAPTIVE sandbox, trust 30+)

| Tool | Risk | Description |
|------|------|-------------|
| `connection_status` | low | Check if extension is connected, get companion info |
| `list_tabs` | low | List all open Chrome tabs with ID, URL, title |
| `get_page_info` | low | Active tab URL, title, metadata, form/link/input counts |
| `get_page_content` | low | Extract text/HTML from page (max 50KB), optional CSS selector |
| `find_elements` | low | Find elements by CSS selector with tag, text, attributes, bounds |
| `take_screenshot` | medium | Capture visible viewport as base64 JPEG |
| `navigate_url` | medium | Navigate to URL (blocks chrome://, file://, devtools://) |
| `scroll_page` | medium | Scroll up/down/top/bottom or to a specific element |

### Phase 2: Interactive Tools (OPEN sandbox, trust 70+, HITL required)

| Tool | Risk | Description |
|------|------|-------------|
| `click_element` | high | Click element by CSS selector (highlight + scroll into view) |
| `type_text` | high | Type text into input field (clear + type + dispatch events) |
| `fill_form` | high | Fill multiple form fields at once (selector + value pairs) |
| `press_key` | high | Press keyboard key/shortcut (Enter, Tab, ctrl+a, etc.) |
| `switch_tab` | medium | Switch to a different Chrome tab by ID |
| `create_tab` | medium | Open a new Chrome tab, optionally with URL |
| `go_back` | low | Navigate back in browser history |
| `go_forward` | low | Navigate forward in browser history |

### HITL Approval Flow

Interactive tools (`click_element`, `type_text`, `fill_form`, `press_key`) have `requiresApproval: true`. When the agent attempts to use them:

1. Orchestrator pauses and creates a `TaskApproval` record
2. Dashboard shows an approval card with the tool name, arguments, and risk level
3. User clicks **Approve** or **Reject**
4. If approved, the action executes in Chrome
5. If rejected, the agent receives a rejection message and continues with alternative approaches
6. Auto-rejects after 5 minutes if no response

## Security Model

### What the Extension CAN Do
- Navigate to http:// and https:// URLs
- Read page text content and HTML structure
- Find elements by CSS selector
- Take screenshots of the visible viewport
- Click elements, type text, fill forms (with approval)
- List and switch between tabs

### What the Extension CANNOT Do
- Access cookies, localStorage, sessionStorage, or IndexedDB
- Read saved passwords or autofill data
- Access browser history or bookmarks
- Navigate to `chrome://`, `file://`, `devtools://`, or `about:` URLs
- Execute arbitrary JavaScript without content script sandboxing
- Access other extensions' data
- Modify browser settings

### Security Layers

1. **Trust-gated**: Read tools require ADAPTIVE (trust 30+), interactive tools require OPEN (trust 70+)
2. **Human-in-the-loop**: All page interactions require explicit user approval
3. **URL validation**: Blocked URL schemes prevent access to internal browser pages
4. **Content sanitization**: Output strips Bearer tokens, long hex strings, and password patterns
5. **Output truncation**: Page content capped at 50KB
6. **Companion auth**: Bearer token between companion server and DAT agent
7. **Single connection**: Only one extension can connect at a time
8. **Rate limiting**: Inherited from DAT agent's Connected Apps rate limiting system

## Troubleshooting

### Extension shows "Not connected" (red dot)

1. Make sure the companion server is running: `cd tools/dat-browser-connector && npm start`
2. Check that the WebSocket URL in the popup matches (default: `ws://localhost:7078/ws`)
3. Check the companion server console for errors
4. The extension auto-reconnects with exponential backoff

### Tools not showing in Dashboard

1. Check Dashboard → Settings → Integrations for a `dat-browser` entry
2. If missing, the companion may have failed to auto-register:
   - Verify `DAT_AGENT_URL`, `DAT_ADMIN_SECRET`, and `ORG_DID` in `.env`
   - Verify the ngrok tunnel is active (check companion console output)
3. Click "Refresh" on the `dat-browser` entry to re-discover tools

### "Chrome extension is not connected" error on tool execution

The DAT agent tried to use a browser tool but the extension isn't connected:
1. Open Chrome (it must be running)
2. Check the extension popup — click the icon, verify green dot
3. If showing disconnect, click "Connect"

### Screenshots fail / captureVisibleTab error

- Chrome must be focused and the tab must be active for `take_screenshot`
- The tool auto-activates the target tab before capturing
- Does not work on `chrome://` or extension pages

### Interactive tools rejected by agent

- Interactive tools require OPEN sandbox (trust 70+)
- If the agent's trust score is below 70, it cannot use click/type/fill tools
- The agent can still use read-only tools (navigate, screenshot, extract) at ADAPTIVE (30+)

## File Structure

```
tools/dat-browser-connector/
├── server.js          # Companion MCP server (Express + WS + ngrok)
├── package.json       # Dependencies
└── .env.example       # Configuration template

tools/dat-browser-extension/
├── manifest.json      # Chrome Manifest v3
├── background.js      # Service worker (WebSocket + Chrome API tools)
├── content.js         # Content script (visual feedback overlays)
├── popup.html         # Extension popup markup
├── popup.js           # Popup logic (status, log, settings)
├── popup.css          # Popup styling (DAT dark theme)
└── icons/             # Extension icons (16, 32, 48, 128 px)
```

## How It Works (Request Flow)

1. **User creates task**: "Click the submit button on this page"
2. **DAT agent** receives task, starts ReAct loop
3. **Agent calls tool**: `dat-browser/click_element` with `{ selector: "button[type=submit]" }`
4. **Orchestrator checks**: tool has `requiresApproval: true` → creates TaskApproval, pauses
5. **Dashboard shows** approval card → user clicks **Approve**
6. **Agent sends** HTTP POST to companion server via ngrok tunnel
7. **Companion** forwards to Chrome Extension via WebSocket
8. **Extension** executes `chrome.scripting.executeScript()` → scrolls to element, highlights, clicks
9. **Extension** sends result back via WebSocket
10. **Companion** responds to DAT agent's HTTP request
11. **Agent** receives result, continues ReAct loop
