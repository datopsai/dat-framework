# Universal Email & Calendar MCP Server — Setup & Operations Guide

**Version:** 1.0.0
**Date:** February 19, 2026
**Status:** Built, ready for deployment
**Service:** `email-mcp-service` on port 3019

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Why This Service Exists](#3-why-this-service-exists)
4. [Supported Providers](#4-supported-providers)
5. [MCP Tools Reference (12 Tools)](#5-mcp-tools-reference-12-tools)
6. [Data Flow](#6-data-flow)
7. [OAuth Flow (Microsoft & Google)](#7-oauth-flow-microsoft--google)
8. [IMAP/SMTP Flow](#8-imapsmtp-flow)
9. [Setup — Prerequisites](#9-setup--prerequisites)
10. [Setup — Azure App Registration (Microsoft)](#10-setup--azure-app-registration-microsoft)
11. [Setup — Google Cloud OAuth (Gmail)](#11-setup--google-cloud-oauth-gmail)
12. [Setup — Environment Variables](#12-setup--environment-variables)
13. [Setup — Deploy to VPS](#13-setup--deploy-to-vps)
14. [API Reference](#14-api-reference)
15. [Token Management](#15-token-management)
16. [Auto-Registration with dat-agent](#16-auto-registration-with-dat-agent)
17. [Database Schema](#17-database-schema)
18. [Security](#18-security)
19. [Infrastructure](#19-infrastructure)
20. [Frontend Integration](#20-frontend-integration)
21. [Redis Keys Reference](#21-redis-keys-reference)
22. [Environment Variables Reference](#22-environment-variables-reference)
23. [Monitoring & Logs](#23-monitoring--logs)
24. [Troubleshooting](#24-troubleshooting)
25. [Key Files Reference](#25-key-files-reference)
26. [Future Enhancements](#26-future-enhancements)

---

## 1. Architecture Overview

```
User (Settings Page)
       │
       │ Click "Connect Outlook" / "Connect Gmail" / "Configure IMAP"
       ▼
┌────────────────────────────────────────────────────────────────────────┐
│  nginx (port 443)                                                      │
│  /api/v1/email → email-mcp-service:3019                                │
└──────────┬─────────────────────────────────────────────────────────────┘
           │
           ▼
┌──────────────────────────────────────────────────────────────────────┐
│  email-mcp-service (port 3019)                                        │
│                                                                        │
│  ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐  │
│  │  Auth Routes      │   │  MCP Routes      │   │  Token Manager   │  │
│  │  /api/v1/email/   │   │  GET /tools      │   │  (background     │  │
│  │  auth/*           │   │  POST /tools/    │   │   15-min worker) │  │
│  │                   │   │    execute        │   │                  │  │
│  └────────┬──────────┘   └────────┬─────────┘   └────────┬─────────┘  │
│           │                       │                       │            │
│  ┌────────▼───────────────────────▼───────────────────────▼─────────┐ │
│  │              Provider Adapters                                    │ │
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────────┐  │ │
│  │  │ microsoft.ts │  │  google.ts  │  │       imap.ts           │  │ │
│  │  │ Graph API    │  │ Gmail +     │  │  Raw IMAP + nodemailer  │  │ │
│  │  │ v1.0         │  │ Calendar    │  │  (Yahoo, ProtonMail,    │  │ │
│  │  │              │  │ API         │  │   custom domains)       │  │ │
│  │  └──────┬───────┘  └──────┬─────┘  └───────────┬─────────────┘  │ │
│  └─────────┼─────────────────┼─────────────────────┼────────────────┘ │
│            │                 │                      │                   │
└────────────┼─────────────────┼──────────────────────┼──────────────────┘
             ▼                 ▼                      ▼
      Microsoft Graph   Google APIs           IMAP/SMTP Servers
      (graph.microsoft  (gmail.googleapis     (imap.mail.yahoo.com,
       .com)             .com)                 etc.)
```

**Internal service-to-service:**
```
dat-agent:3018 ──── GET /tools ──────────────▶ email-mcp-service:3019
                ──── POST /tools/execute ────▶
                    (Bearer email-mcp:{orgDid}:{provider}:{secret})
```

---

## 2. How It Works (Non-Technical)

Think of the email-mcp service as a **universal translator** between DAT's AI agent and your email provider. Without it, the AI agent doesn't speak "Microsoft" or "Google" — it only speaks MCP (Model Context Protocol).

**The connection process:**
1. You go to Settings in the dashboard
2. Click "Connect Outlook" (or Gmail, or IMAP)
3. A popup opens to sign in with your email provider
4. You authorize DAT to read/send emails and manage calendar
5. The popup closes — your email is now connected
6. The AI agent can immediately use email and calendar tools

**What happens behind the scenes:**
- Your OAuth tokens are encrypted (AES-256-GCM) and stored in the database
- The service automatically registers itself as a "Connected App" in dat-agent
- Every 15 minutes, a background worker checks if your tokens need refreshing
- When the AI agent needs to read your email, it calls through this service
- The service translates between MCP tool calls and the actual email API

**Security guarantees:**
- Tokens are encrypted at rest — even a database breach doesn't expose them
- PKCE (Proof Key for Code Exchange) prevents OAuth interception attacks
- Service-to-service communication uses shared secrets
- IMAP passwords are encrypted with the same AES-256-GCM scheme

---

## 3. Why This Service Exists

Before this service, users tried connecting Outlook directly as a Custom MCP Server in dat-agent's Connected Apps. This failed because:

1. **Microsoft Graph API requires OAuth 2.0** — you can't just point at `graph.microsoft.com` and get emails
2. **Discovery returned HTML** — calling `GET /tools` on `graph.microsoft.com` returns a web page, not MCP JSON
3. **Token lifecycle management** — OAuth tokens expire (Microsoft: 1 hour, Google: 1 hour), requiring automatic refresh
4. **Different APIs per provider** — Microsoft uses Graph API, Google uses Gmail API, IMAP uses raw socket protocol

This service solves all of these by providing a single MCP-compatible interface that works with all major email providers.

---

## 4. Supported Providers

| Provider | Auth Method | Email | Calendar | Protocol |
|----------|-------------|-------|----------|----------|
| **Microsoft Outlook** | OAuth 2.0 + PKCE | Yes | Yes | Microsoft Graph API v1.0 |
| **Gmail** | OAuth 2.0 + PKCE | Yes | Yes | Gmail API + Google Calendar API |
| **IMAP/SMTP** | Username + Password | Yes | No | Raw IMAP + nodemailer SMTP |

**IMAP/SMTP supports:**
- Yahoo Mail (imap.mail.yahoo.com / smtp.mail.yahoo.com)
- ProtonMail Bridge (127.0.0.1:1143 / 127.0.0.1:1025)
- Custom domains (any IMAP/SMTP server)
- App passwords (recommended over real passwords)

---

## 5. MCP Tools Reference (12 Tools)

### Email Tools (all providers)

| Tool | Risk | Sandbox | Input | Description |
|------|------|---------|-------|-------------|
| `list_messages` | medium | ADAPTIVE+ | `count?`, `folder?` | List recent emails (subject, sender, date, preview). Default 20, max 50 |
| `read_message` | medium | ADAPTIVE+ | `messageId` (required) | Read full email by ID — returns sender, recipients, date, body |
| `send_message` | high | OPEN+ | `to[]`, `subject`, `body` (required); `cc[]?`, `isHtml?` | Send email. Requires human approval in dat-agent |
| `search_messages` | medium | ADAPTIVE+ | `query` (required), `count?` | Search emails by keyword |
| `list_folders` | low | ADAPTIVE+ | *(none)* | List mail folders/labels with unread counts |
| `get_profile` | low | ADAPTIVE+ | *(none)* | Get connected email address + provider info |
| `connection_status` | low | ADAPTIVE+ | *(none)* | Check if connection is active and working |

### Calendar Tools (Microsoft + Google only)

| Tool | Risk | Sandbox | Input | Description |
|------|------|---------|-------|-------------|
| `list_events` | medium | ADAPTIVE+ | `startDate?`, `endDate?`, `count?` | List upcoming calendar events (subject, time, location, attendees) |
| `get_event` | medium | ADAPTIVE+ | `eventId` (required) | Get detailed event information |
| `create_event` | high | OPEN+ | `subject`, `start`, `end` (required); `location?`, `body?`, `attendees[]?`, `isAllDay?` | Create calendar event. Requires human approval |
| `search_events` | medium | ADAPTIVE+ | `query` (required), `count?` | Search events by keyword |
| `list_calendars` | low | ADAPTIVE+ | *(none)* | List available calendars |

**IMAP + Calendar:** Calendar tools return a clear error for IMAP connections: *"Calendar is not supported for IMAP connections. Use Microsoft or Google for calendar features."*

**Risk levels and approval:**
- **Low risk** tools (list_folders, get_profile, connection_status, list_calendars) execute freely in ADAPTIVE+ sandbox
- **Medium risk** tools (list_messages, read_message, search_messages, list_events, get_event, search_events) execute freely in ADAPTIVE+ sandbox
- **High risk** tools (send_message, create_event) require human approval in dat-agent's OPEN+ sandbox level

---

## 6. Data Flow

### Tool Execution Flow (read email example)

```
User: "Show me my recent emails"
  │
  ▼
dat-agent orchestrator
  │ recognizes email-microsoft tool
  │ checks trust score ≥ 30 (ADAPTIVE)
  │ authorizes via authorization:3003
  ▼
POST email-mcp-service:3019/tools/execute
  Authorization: Bearer email-mcp:{orgDid}:microsoft:{secret}
  Body: { tool: "list_messages", arguments: { count: 10 } }
  │
  ▼
email-mcp-service
  │ validates service auth
  │ looks up EmailConnection for org+provider
  │ calls getValidToken() — auto-refreshes if expiring
  │ calls microsoft.listMessages(accessToken, args)
  ▼
Microsoft Graph API
  GET https://graph.microsoft.com/v1.0/me/messages?$top=10
  │
  ▼
Response formatted as human-readable text:
  "📧 Recent Messages (10 of 42)\n
   1. Subject: Q4 Report\n
      From: alice@company.com\n
      Date: Feb 19, 2026 2:30 PM\n
      Preview: Hi team, attached is the...\n"
  │
  ▼
dat-agent returns to user in chat
```

### OAuth Connection Flow

```
User clicks "Connect Outlook" in Settings
  │
  ▼
Frontend opens popup:
  /api/v1/email/auth/connect/microsoft?orgDid=did:dat:...
  │
  ▼
email-mcp-service:
  1. Generate PKCE (code_verifier + code_challenge)
  2. Generate random state
  3. Store OAuthState in DB (10-min expiry)
  4. Redirect to Microsoft login
  │
  ▼
User signs in at login.microsoftonline.com
  Consents to permissions
  │
  ▼
Microsoft redirects to:
  /api/v1/email/auth/callback/microsoft?code=...&state=...
  │
  ▼
email-mcp-service callback:
  1. Validate state matches OAuthState row
  2. Exchange code + code_verifier for tokens
  3. Fetch user profile (email, displayName)
  4. Encrypt tokens (AES-256-GCM)
  5. Upsert EmailConnection
  6. Auto-register with dat-agent (Connected App)
  7. Delete OAuthState row
  8. Return HTML page with postMessage + auto-close
  │
  ▼
Frontend receives message, reloads status
  Card shows: "✓ Connected — user@outlook.com"
```

---

## 7. OAuth Flow (Microsoft & Google)

### Microsoft OAuth 2.0 + PKCE

**Authorize URL:** `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize`
**Token URL:** `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token`
**Scopes:** `Mail.Read Mail.Send Mail.ReadWrite Calendars.Read Calendars.ReadWrite User.Read offline_access`

The `{tenant}` defaults to `common` (multi-tenant), allowing any Microsoft account. For organization-only access, set `MICROSOFT_TENANT_ID` to your Azure AD tenant ID.

### Google OAuth 2.0 + PKCE

**Authorize URL:** `https://accounts.google.com/o/oauth2/v2/auth`
**Token URL:** `https://oauth2.googleapis.com/token`
**Scopes:** `https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/userinfo.email`

Google requires `access_type=offline` and `prompt=consent` to issue a refresh token.

### PKCE (Proof Key for Code Exchange)

Both providers use PKCE to prevent authorization code interception:
1. Generate 32-byte random `code_verifier` (base64url)
2. Compute `code_challenge = SHA256(code_verifier)` (base64url)
3. Send `code_challenge` in authorize URL
4. Send `code_verifier` in token exchange
5. Provider verifies `SHA256(code_verifier) == code_challenge`

---

## 8. IMAP/SMTP Flow

For email providers without OAuth support (Yahoo with app password, ProtonMail Bridge, custom domains):

```
User clicks "Configure IMAP" in Settings
  │
  ▼
IMAP Configuration Modal:
  - IMAP Host, IMAP Port (default 993)
  - SMTP Host, SMTP Port (default 587)
  - Username, Password (app password recommended)
  │
  ▼
POST /api/v1/email/auth/connect/imap
  │
  ▼
email-mcp-service:
  1. Validate input (Zod schema)
  2. Test IMAP connection (LOGIN command)
  3. Test SMTP connection (nodemailer.verify())
  4. Encrypt credentials (AES-256-GCM)
  5. Store EmailConnection
  6. Auto-register with dat-agent
  7. Return success
```

**Important:** IMAP connections have no calendar support. Calendar tools return an error message.

---

## 9. Setup — Prerequisites

1. **DAT platform running** with at least:
   - PostgreSQL (`postgres:5432`)
   - Redis (`redis:6379`)
   - dat-agent-service (`dat-agent:3018`)
   - nginx (reverse proxy)

2. **Azure App Registration** (for Microsoft Outlook) — see Section 10

3. **Google Cloud OAuth Client** (for Gmail) — see Section 11

4. **IMAP/SMTP** works out of the box with no external setup

---

## 10. Setup — Azure App Registration (Microsoft)

1. Go to [portal.azure.com](https://portal.azure.com) → **Azure Active Directory** → **App registrations** → **New registration**

2. Configure:
   - **Name:** `DAT Email Integration`
   - **Supported account types:** Accounts in any organizational directory and personal Microsoft accounts
   - **Redirect URI:** Web → `https://www.datops.ai/api/v1/email/auth/callback/microsoft`

3. After creation, note:
   - **Application (client) ID** → `MICROSOFT_CLIENT_ID`
   - **Directory (tenant) ID** → `MICROSOFT_TENANT_ID` (or use `common` for multi-tenant)

4. **Certificates & secrets** → **New client secret**:
   - Description: `DAT Email MCP`
   - Expires: 24 months
   - Copy the **Value** → `MICROSOFT_CLIENT_SECRET`

5. **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions**:
   - `Mail.Read`
   - `Mail.Send`
   - `Mail.ReadWrite`
   - `Calendars.Read`
   - `Calendars.ReadWrite`
   - `User.Read`
   - `offline_access`

6. Click **Grant admin consent** (optional — users will be prompted to consent individually if not granted)

---

## 11. Setup — Google Cloud OAuth (Gmail)

1. Go to [console.cloud.google.com](https://console.cloud.google.com) → **APIs & Services** → **Credentials**

2. **Create OAuth 2.0 Client ID**:
   - Application type: Web application
   - Name: `DAT Email Integration`
   - Authorized redirect URIs: `https://www.datops.ai/api/v1/email/auth/callback/google`

3. Note:
   - **Client ID** → `GOOGLE_CLIENT_ID`
   - **Client secret** → `GOOGLE_CLIENT_SECRET`

4. **Enable APIs** → **Library**:
   - Search and enable: **Gmail API**
   - Search and enable: **Google Calendar API**

5. **OAuth consent screen**:
   - User type: External (or Internal for Google Workspace)
   - App name: `DAT Email Integration`
   - Scopes: `gmail.modify`, `calendar`, `userinfo.email`
   - If External, add test users during development (Google requires verification for production)

---

## 12. Setup — Environment Variables

Add these to `/path/to/dat-platform/.env` on the VPS:

```bash
# Microsoft OAuth
MICROSOFT_CLIENT_ID=<from Azure portal>
MICROSOFT_CLIENT_SECRET=<from Azure portal>
MICROSOFT_TENANT_ID=common
MICROSOFT_REDIRECT_URI=https://www.datops.ai/api/v1/email/auth/callback/microsoft

# Google OAuth
GOOGLE_CLIENT_ID=<from Google Cloud Console>
GOOGLE_CLIENT_SECRET=<from Google Cloud Console>
GOOGLE_REDIRECT_URI=https://www.datops.ai/api/v1/email/auth/callback/google

# Service secret (generate: openssl rand -hex 32)
EMAIL_MCP_SERVICE_SECRET=<64-char hex>

# Uses existing CREDENTIAL_ENCRYPTION_KEY (shared with dat-agent)
```

---

## 13. Setup — Deploy to VPS

```bash
# 1. SSH to VPS
ssh root@<YOUR_VPS_IP>

# 2. Pull latest code
cd /path/to/dat-platform && git pull

# 3. Generate service secret
echo "EMAIL_MCP_SERVICE_SECRET=$(openssl rand -hex 32)" >> .env

# 4. Add Microsoft + Google OAuth credentials to .env
# (see Sections 10 and 11)

# 5. Install dependencies
cd src/services/email-mcp && npm install

# 6. Generate Prisma client
npx prisma generate

# 7. Create database and push schema
npx prisma db push --url "postgresql://postgres:${POSTGRES_PASSWORD}@localhost:5432/dat_email_mcp"

# 8. Build and start container
cd /path/to/dat-platform
docker compose -f docker-compose.yml -f docker-compose.prod.yml build email-mcp-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d email-mcp-service

# 9. IMPORTANT: Restart nginx (caches upstream IPs at startup)
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# 10. Verify health
curl http://localhost:3019/health
# Expected: { "status": "healthy", "service": "email-mcp", "version": "1.0.0", ... }

# 11. Verify tools endpoint
curl http://localhost:3019/tools
# Expected: { "tools": [ ... 12 tools ... ] }
```

---

## 14. API Reference

### User-Facing Routes (via nginx at `/api/v1/email/auth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/connect/:provider` | Session cookie | Initiate OAuth flow (microsoft/google). Redirects to provider |
| `GET` | `/callback/:provider` | *(none — OAuth callback)* | OAuth callback. Exchanges code, stores tokens, auto-registers |
| `POST` | `/connect/imap` | Session cookie | Register IMAP connection. Tests before saving |
| `POST` | `/disconnect` | Session cookie | Remove connection + unregister from dat-agent |
| `GET` | `/status` | Session cookie | Connection status for all providers |

### MCP Protocol Routes (service-to-service at root `/`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/tools` | *(none)* | Returns 12 tool definitions as MCP JSON |
| `POST` | `/tools/execute` | `Bearer email-mcp:{orgDid}:{provider}:{secret}` | Execute a tool |

### Health Check

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Returns `{ status: "healthy", service: "email-mcp", version: "1.0.0", timestamp }` |

### Status Response Format

```json
{
  "success": true,
  "connections": [
    {
      "provider": "microsoft",
      "status": "active",
      "userEmail": "user@outlook.com",
      "displayName": "John Doe",
      "calendarEnabled": true,
      "lastUsedAt": "2026-02-19T14:30:00.000Z",
      "connectedAt": "2026-02-18T10:00:00.000Z"
    }
  ]
}
```

### Tool Execution Request/Response

**Request:**
```json
{
  "tool": "list_messages",
  "arguments": {
    "count": 5,
    "folder": "Inbox"
  }
}
```

**Response (success):**
```json
{
  "success": true,
  "output": "📧 Recent Messages (5 of 42)\n\n1. Subject: Q4 Report\n   From: alice@company.com\n   Date: Feb 19, 2026 2:30 PM\n   Preview: Hi team, attached is the...\n\n2. ..."
}
```

**Response (error):**
```json
{
  "success": false,
  "error": "Token expired and refresh failed. User needs to reconnect."
}
```

---

## 15. Token Management

### Automatic Token Refresh

OAuth access tokens have short lifespans:
- **Microsoft:** 1 hour (configurable up to 24h via Azure policy)
- **Google:** 1 hour

The token manager handles this transparently:

1. **On tool execution:** `getValidToken(orgDid, provider)` checks if token expires within 5 minutes
2. **If expiring:** Automatically calls the provider's token refresh endpoint using the stored refresh token
3. **If refresh succeeds:** New tokens encrypted and stored, tool execution proceeds
4. **If refresh fails:** Connection marked as `error`, user prompted to reconnect

### Background Refresh Worker

A background worker runs every **15 minutes** with a Redis distributed lock:

1. Finds all connections with tokens expiring within 30 minutes
2. Refreshes each token in sequence
3. Cleans up expired `OAuthState` rows (>10 min old)
4. Lock key: `dat:email-mcp:refresh:lock` (TTL 5 min)

### Token Storage

Tokens are never stored in plaintext:
- `accessTokenEncrypted` — AES-256-GCM encrypted access token
- `refreshTokenEncrypted` — AES-256-GCM encrypted refresh token
- `tokenExpiresAt` — Unencrypted expiry timestamp (needed for refresh scheduling)
- Encryption key derived via HKDF-SHA256 from `CREDENTIAL_ENCRYPTION_KEY` with info string `dat-email-mcp-token-encryption`

---

## 16. Auto-Registration with dat-agent

After a successful OAuth flow or IMAP connection, the service automatically registers as a Connected App in dat-agent:

1. **POST** `{DAT_AGENT_URL}/api/v1/agent/apps` with:
   - `name`: `email-microsoft`, `email-google`, or `email-imap`
   - `displayName`: `Microsoft Outlook (user@example.com)`
   - `serverUrl`: `http://email-mcp-service:3019` (internal Docker URL)
   - `authType`: `bearer`
   - `authToken`: `email-mcp:{orgDid}:{provider}:{EMAIL_MCP_SERVICE_SECRET}`
   - `organizationDid`: the org's DID

2. dat-agent discovers tools via `GET /tools`
3. Tools appear automatically in the agent's available tools
4. The `connectedAppId` from dat-agent's response is stored on `EmailConnection` for later cleanup

**On disconnect:** Calls `DELETE /api/v1/agent/apps/{connectedAppId}` to unregister.

---

## 17. Database Schema

**Database:** `dat_email_mcp`
**Tables:** 2 (`email_connections`, `oauth_states`)

### EmailConnection

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID | Primary key |
| `organization_did` | String | Organization DID |
| `provider` | String | `microsoft`, `google`, or `imap` |
| `user_email` | String? | Connected email address |
| `display_name` | String? | User's display name |
| `access_token_encrypted` | Text? | AES-256-GCM encrypted access token |
| `refresh_token_encrypted` | Text? | AES-256-GCM encrypted refresh token |
| `token_expires_at` | DateTime? | Token expiration timestamp |
| `scopes` | String? | Granted OAuth scopes |
| `imap_host` | String? | IMAP server hostname |
| `imap_port` | Int? | IMAP port (default 993) |
| `smtp_host` | String? | SMTP server hostname |
| `smtp_port` | Int? | SMTP port (default 587) |
| `credentials_encrypted` | Text? | AES-256-GCM encrypted `{user, password}` JSON |
| `status` | String | `active`, `disconnected`, or `error` |
| `last_error` | String? | Last error message |
| `last_used_at` | DateTime? | Last tool execution timestamp |
| `connected_app_id` | String? | dat-agent ConnectedApp ID |
| `calendar_enabled` | Boolean | Whether calendar tools are available |
| `created_at` | DateTime | Creation timestamp |
| `updated_at` | DateTime | Last update timestamp |

**Unique constraint:** `(organization_did, provider)` — one connection per provider per org.

### OAuthState

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID | Primary key |
| `state` | String | Random state parameter (unique) |
| `org_did` | String | Organization DID |
| `provider` | String | `microsoft` or `google` |
| `code_verifier` | Text | PKCE code verifier |
| `redirect_url` | String? | Original redirect URL |
| `expires_at` | DateTime | 10-minute expiry |
| `created_at` | DateTime | Creation timestamp |

OAuthState rows are cleaned up by the background token refresh worker.

---

## 18. Security

### Encryption at Rest

All OAuth tokens and IMAP credentials are encrypted using **AES-256-GCM** with:
- Key derivation: HKDF-SHA256 with `CREDENTIAL_ENCRYPTION_KEY` and info string `dat-email-mcp-token-encryption`
- Random 12-byte IV per encryption
- 16-byte authentication tag
- Stored as `{iv}:{encrypted}:{authTag}` (hex-encoded)

### PKCE (OAuth)

OAuth flows use PKCE to prevent authorization code interception:
- 32-byte random `code_verifier` (base64url)
- SHA-256 `code_challenge` sent to provider
- `code_verifier` never leaves the server

### Service-to-Service Authentication

Tool execution requests from dat-agent use:
```
Authorization: Bearer email-mcp:{orgDid}:{provider}:{EMAIL_MCP_SERVICE_SECRET}
```

The middleware validates:
1. Bearer token format matches expected pattern
2. Secret matches `EMAIL_MCP_SERVICE_SECRET` env var
3. Returns `{ orgDid, provider }` for database lookup

### User Authentication (Dashboard)

OAuth initiation, IMAP configuration, disconnect, and status endpoints require:
- `dat_api_key` cookie → SHA-256 hash → Redis session lookup
- OR `X-Admin-Secret` header matching `REPUTATION_ADMIN_SECRET`

### Rate Limiting

- API endpoints: 100 requests per minute per IP
- Applied to all routes under `/api/`

### Helmet Security Headers

- HSTS, X-Content-Type-Options, X-Frame-Options, etc.
- CSP disabled (needed for OAuth callback HTML pages)

---

## 19. Infrastructure

### Docker Compose

```yaml
# docker-compose.yml
email-mcp-service:
  build:
    context: ./src/services/email-mcp
    dockerfile: Dockerfile
  ports:
    - "3019:3019"
  environment:
    - DATABASE_URL=postgresql://postgres:postgres@postgres:5432/dat_email_mcp
    - REDIS_URL=redis://redis:6379
    - PORT=3019
    # ... Microsoft, Google, encryption env vars
  depends_on:
    postgres: { condition: service_healthy }
    redis: { condition: service_healthy }
```

### Production Overrides

```yaml
# docker-compose.prod.yml
email-mcp-service:
  environment:
    - DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD}@pgbouncer:6432/dat_email_mcp
    - REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379
    - LOG_LEVEL=warn
  deploy:
    resources:
      limits:
        memory: 256M
        cpus: '0.5'
```

### Nginx

```nginx
location /api/v1/email {
    limit_req zone=api_limit burst=20 nodelay;
    set $upstream_email email-mcp-service:3019;
    proxy_pass http://$upstream_email;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_connect_timeout 60s;
    proxy_read_timeout 60s;
}
```

### PostgreSQL

- Database: `dat_email_mcp` (created in `infrastructure/postgres/init.sql`)
- Connection limit: 10
- PgBouncer pool size: 3

---

## 20. Frontend Integration

### Settings Page (`dashboard-settings.html`)

Three pre-built integration cards above the Custom MCP Servers section:

1. **Microsoft Outlook** — envelope icon, "Connect Outlook" button
2. **Gmail** — Gmail icon, "Connect Gmail" button
3. **IMAP/SMTP** — server icon, "Configure" button → opens IMAP modal

Each card shows:
- Connected status badge (green "Connected" / gray "Not Connected" / red "Error")
- Connected email address when active
- "Disconnect" button when connected

### JavaScript Functions (`dashboard-settings.js`)

- `initEmailIntegrations()` — loads status for all 3 providers on page load
- `loadEmailStatus()` — calls `GET /api/v1/email/auth/status`
- `connectEmailProvider(provider)` — opens OAuth popup window
- `disconnectEmailProvider(provider)` — confirms and calls `POST /api/v1/email/auth/disconnect`
- `openImapModal()` / `closeImapModalFn()` — IMAP configuration modal
- `submitImapConfig()` — validates and submits IMAP credentials
- `window.addEventListener('message', ...)` — receives OAuth completion from popup

### API Client (`api.js`)

```javascript
emailIntegration: {
  getStatus: async () => { ... },           // GET /api/v1/email/auth/status
  disconnect: async (provider) => { ... },  // POST /api/v1/email/auth/disconnect
  connectImap: async (config) => { ... },   // POST /api/v1/email/auth/connect/imap
}
```

---

## 21. Redis Keys Reference

| Key | TTL | Purpose |
|-----|-----|---------|
| `dat:email-mcp:refresh:lock` | 300s | Distributed lock for background token refresh worker |

The service also uses the shared Redis instance for the ioredis connection but doesn't create many Redis keys — most state is in PostgreSQL.

---

## 22. Environment Variables Reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | `3019` | HTTP port |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection string |
| `MICROSOFT_CLIENT_ID` | For Microsoft | — | Azure App Registration client ID |
| `MICROSOFT_CLIENT_SECRET` | For Microsoft | — | Azure App Registration secret |
| `MICROSOFT_TENANT_ID` | For Microsoft | `common` | Azure tenant ID (or "common" for multi-tenant) |
| `MICROSOFT_REDIRECT_URI` | For Microsoft | — | OAuth callback URL |
| `GOOGLE_CLIENT_ID` | For Google | — | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | For Google | — | Google OAuth client secret |
| `GOOGLE_REDIRECT_URI` | For Google | — | OAuth callback URL |
| `EMAIL_MCP_SERVICE_SECRET` | Yes | — | Service-to-service auth secret (64-char hex) |
| `CREDENTIAL_ENCRYPTION_KEY` | Yes | — | AES-256-GCM encryption key (shared with dat-agent) |
| `DAT_AGENT_URL` | No | `http://dat-agent-service:3018` | dat-agent internal URL for auto-registration |
| `REPUTATION_ADMIN_SECRET` | For admin auth | — | Admin authentication secret |
| `LOG_LEVEL` | No | `info` | Winston log level |

---

## 23. Monitoring & Logs

### Health Check

```bash
curl http://localhost:3019/health
```

Returns:
```json
{
  "status": "healthy",
  "service": "email-mcp",
  "version": "1.0.0",
  "timestamp": "2026-02-19T14:00:00.000Z"
}
```

### Docker Logs

```bash
# Follow email-mcp logs
docker compose logs -f email-mcp-service

# Check for token refresh activity
docker compose logs email-mcp-service | grep "refresh"

# Check for OAuth errors
docker compose logs email-mcp-service | grep "error"
```

### Key Log Messages

| Message | Meaning |
|---------|---------|
| `Email MCP service listening on port 3019` | Service started successfully |
| `Database connected` | PostgreSQL connection established |
| `Token refresh worker started` | Background worker running |
| `Refreshed token for connection {id}` | Token auto-refreshed |
| `Token refresh failed for connection {id}` | Refresh failed — user may need to reconnect |
| `Auto-registered with dat-agent: {appId}` | Connected App registered |
| `Unregistered from dat-agent: {appId}` | Connected App removed |

---

## 24. Troubleshooting

### "Server returned HTML" error in Connected Apps

**Cause:** User tried to add Outlook/Gmail as a Custom MCP Server directly.
**Fix:** Use the pre-built Email & Calendar integration cards in Settings instead.

### OAuth popup doesn't close

**Cause:** `postMessage` might be blocked by browser CORS policy.
**Fix:** Ensure the OAuth callback redirects to the correct origin (`https://www.datops.ai`).

### "Token expired and refresh failed"

**Cause:** Refresh token has been revoked (user changed password, admin revoked consent).
**Fix:** User needs to disconnect and reconnect the provider.

### IMAP "Connection test failed"

**Causes:**
- Wrong host/port (check provider's IMAP settings)
- Wrong credentials (use app password, not regular password)
- Firewall blocking outbound IMAP connections from Docker
**Fix:** Verify IMAP settings with a desktop email client first.

### Calendar tools return "not supported"

**Cause:** IMAP connections don't support calendar.
**Fix:** Connect via Microsoft Outlook or Gmail for calendar features.

### "Invalid service authentication" on tool execution

**Cause:** `EMAIL_MCP_SERVICE_SECRET` mismatch between email-mcp and dat-agent.
**Fix:** Ensure both services use the same secret in their environment.

### 502 Bad Gateway after deployment

**Cause:** Nginx cached the old container IP.
**Fix:** `docker compose restart nginx`

### Tools not appearing in dat-agent

**Cause:** Auto-registration may have failed (dat-agent unreachable during OAuth).
**Fix:** Check logs for auto-registration errors. Disconnect and reconnect to trigger re-registration.

---

## 25. Key Files Reference

```
src/services/email-mcp/
├── package.json                     # Dependencies and scripts
├── tsconfig.json                    # TypeScript config (CJS, ES2022)
├── prisma.config.ts                 # Prisma 7 config
├── Dockerfile                       # Multi-stage Docker build
├── prisma/
│   └── schema.prisma                # EmailConnection + OAuthState models
└── src/
    ├── index.ts                     # Express entry point, logger, startup
    ├── lib/
    │   ├── prisma.ts                # PrismaPg singleton
    │   ├── redis.ts                 # ioredis ESM shim
    │   └── encryption.ts            # AES-256-GCM encrypt/decrypt
    ├── middleware/
    │   └── auth.ts                  # Session + service auth middleware
    ├── providers/
    │   ├── microsoft.ts             # Microsoft Graph API adapter
    │   ├── google.ts                # Gmail + Google Calendar adapter
    │   └── imap.ts                  # Raw IMAP + nodemailer adapter
    ├── routes/
    │   ├── auth.ts                  # OAuth flow + IMAP registration
    │   └── mcp.ts                   # GET /tools + POST /tools/execute
    └── services/
        ├── tokenManager.ts          # Token refresh + background worker
        └── autoRegister.ts          # Auto-register with dat-agent
```

### Modified Infrastructure Files

| File | Change |
|------|--------|
| `docker-compose.yml` | Added `email-mcp-service` container |
| `docker-compose.prod.yml` | Production overrides (PgBouncer, memory limits) |
| `infrastructure/nginx/nginx.conf` | `/api/v1/email` location block |
| `infrastructure/postgres/init.sql` | `CREATE DATABASE dat_email_mcp` |
| `infrastructure/pgbouncer/pgbouncer.ini` | Pool size 3 for `dat_email_mcp` |

### Modified Frontend Files

| File | Change |
|------|--------|
| `website/pages/dashboard-settings.html` | 3 email provider cards + IMAP modal |
| `website/js/dashboard-settings.js` | OAuth popup + status loading + IMAP config |
| `website/js/api.js` | `emailIntegration` namespace (3 methods) |

---

## 26. Future Enhancements

### Planned

- **Email threading:** Group related messages by conversation ID
- **Attachment support:** Download and preview email attachments
- **Reply/Forward:** Reply to or forward existing messages
- **Draft management:** Save and manage email drafts
- **Contact lookup:** Search contacts/address book
- **Calendar RSVP:** Accept/decline/tentative calendar invitations

### Potential

- **CalDAV support:** Add calendar support for IMAP providers via CalDAV protocol
- **Exchange ActiveSync:** Support older Exchange servers without Graph API
- **Shared mailboxes:** Access to organizational shared mailboxes (Microsoft)
- **Batch operations:** Mark as read, move, delete multiple messages
- **Push notifications:** Webhook-based real-time email notifications instead of polling
- **Multi-account:** Support multiple email accounts per provider per org
