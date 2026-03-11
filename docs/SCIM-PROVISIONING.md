# SCIM 2.0 Provisioning — Setup & Operations Guide

**Version**: 1.0.0
**Date**: February 2026
**Status**: Production-ready
**Service**: identity-service (port 3001)

---

## Table of Contents

1. [What is SCIM and Why Do You Need It?](#what-is-scim)
2. [How It Works](#how-it-works)
3. [Architecture](#architecture)
4. [Setup Guide — Okta](#setup-okta)
5. [Setup Guide — Azure AD / Entra ID](#setup-azure)
6. [Setup Guide — Generic SCIM 2.0 Client](#setup-generic)
7. [Dashboard Configuration](#dashboard-configuration)
8. [SCIM User ↔ DAT User Mapping](#user-mapping)
9. [SCIM Group → DAT Role Mapping](#group-mapping)
10. [Filter Syntax Reference](#filter-syntax)
11. [PATCH Operations Reference](#patch-operations)
12. [API Reference](#api-reference)
13. [Security Considerations](#security)
14. [Troubleshooting](#troubleshooting)
15. [Deployment](#deployment)

---

<a name="what-is-scim"></a>
## 1. What is SCIM and Why Do You Need It?

### Non-Technical Explanation

**SCIM** (System for Cross-domain Identity Management) is a standard protocol that lets your company's identity provider (like Okta or Azure AD) automatically manage user accounts in DAT.

**Without SCIM**: When HR hires a new employee, an admin must manually invite them to DAT via the Team page. When someone leaves the company, an admin must manually remove or deactivate them. At scale (50+ employees), this is error-prone and creates security gaps — former employees may retain access for hours or days.

**With SCIM**: When HR adds an employee in Okta/Azure AD, a DAT account is automatically created within seconds. When someone is removed from the IdP, their DAT account is immediately deactivated. No manual steps required.

SCIM complements SAML SSO:
- **SAML** = how users **authenticate** (sign in via SSO)
- **SCIM** = how user accounts are **provisioned** (created, updated, deactivated)

Together, they provide a complete enterprise identity solution.

### Technical Explanation

DAT implements SCIM 2.0 per RFC 7643 (Core Schema) and RFC 7644 (Protocol). The implementation provides:

- `/Users` CRUD — create, read, update, replace, patch, delete
- `/Groups` CRUD — create, read, update, replace, patch, delete with role mapping
- Discovery endpoints — ServiceProviderConfig, ResourceTypes, Schemas
- Filter syntax — `eq`, `co`, `sw`, `and`, `or` operators
- Pagination — 1-based `startIndex` and `count`
- PATCH operations — `add`, `replace`, `remove` with path expressions
- Bearer token authentication (SHA-256 hashed, per-organization)

### IdP Compatibility

| Identity Provider | Status | Notes |
|---|---|---|
| Okta | Tested | Full SCIM 2.0 support, Runscope test suite compatible |
| Azure AD / Entra ID | Tested | Auto-discovery via /Schemas, PATCH active:false for deactivation |
| Google Workspace | Compatible | Standard SCIM 2.0 client |
| OneLogin | Compatible | Standard SCIM 2.0 client |
| JumpCloud | Compatible | Standard SCIM 2.0 client |

---

<a name="how-it-works"></a>
## 2. How It Works

```
                                       DAT Platform
                                  ┌──────────────────────┐
  Okta / Azure AD                 │                      │
  ┌───────────┐   SCIM 2.0       │  nginx (443)         │
  │           │   Bearer Token    │    │                  │
  │  HR Admin │ ───────────────── │ ── ► identity:3001   │
  │  adds/    │   HTTPS           │    │   │              │
  │  removes  │                   │    │   ├─► Users DB   │
  │  employee │                   │    │   ├─► Groups DB  │
  │           │                   │    │   └─► Audit Log  │
  └───────────┘                   │                      │
                                  └──────────────────────┘
```

1. Admin configures SCIM in DAT Settings → Integrations
2. DAT generates a Bearer token (shown once, stored as SHA-256 hash)
3. Admin pastes the token + Base URL into their IdP
4. IdP calls discovery endpoints to learn DAT's capabilities
5. IdP pushes user creates/updates/deletes via SCIM API
6. DAT creates/updates/deactivates users, maps group roles
7. All changes logged as security events and forwarded to SIEM

---

<a name="architecture"></a>
## 3. Architecture

### Data Flow

```
IdP (Okta/Azure) → HTTPS → nginx (burst=50, 60s timeout)
                           → identity-service:3001
                             → verifyScimToken middleware
                               → SHA-256(token) → lookup ScimConfig
                               → attach req.scimOrg context
                             → route handler
                               → Prisma ORM → PostgreSQL (dat_identity)
                               → securityEventService.logEvent()
                               → update ScimConfig.lastSyncAt
```

### Database Models

```
ScimConfig (per-organization)
├── bearerTokenHash    — SHA-256 of Bearer token
├── enabled            — toggle SCIM on/off
├── idpType            — okta | azure | generic
├── defaultRole        — default role for new users
├── autoActivate       — skip email verification
├── lastSyncAt         — timestamp of last IdP sync
└── totalProvisioned   — count of SCIM-created users

ScimGroup (per-organization)
├── displayName        — group name from IdP
├── datRole            — admin | member | viewer
├── externalId         — IdP's identifier
└── members[]          — ScimGroupMember join table

User (3 new fields)
├── externalId         — IdP's identifier for correlation
├── active             — soft-delete (false = deactivated)
└── scimManaged        — true = provisioned via SCIM
```

### RFC Compliance

| Feature | Supported | RFC Section |
|---|---|---|
| Create (POST) | Yes | 7644 §3.3 |
| Read (GET) | Yes | 7644 §3.4 |
| Replace (PUT) | Yes | 7644 §3.5 |
| Partial Update (PATCH) | Yes | 7644 §3.5.2 |
| Delete (DELETE) | Yes | 7644 §3.6 |
| Search (GET with filter) | Yes | 7644 §3.4.2 |
| Pagination | Yes | 7644 §3.4.2.4 |
| Discovery | Yes | 7644 §4 |
| Bulk | No | — |
| ETags | No | — |

---

<a name="setup-okta"></a>
## 4. Setup Guide — Okta

### Step 1: Configure SCIM in DAT

1. Go to **Settings → Integrations** in the DAT dashboard
2. Find the **SCIM Provisioning** card
3. Set **Identity Provider** to **Okta**
4. Set **Default Role** (member recommended)
5. Ensure **Enable SCIM** and **Auto-activate** are checked
6. Click **Save**
7. A **Bearer Token** modal appears — **copy this token immediately** (it won't be shown again)
8. Copy the **SCIM Base URL** shown below the form

### Step 2: Configure Okta

1. In Okta Admin Console, go to **Applications → Browse App Catalog**
2. Search for **SCIM 2.0 Test App (Header Auth)** and add it
3. Go to the **Provisioning** tab → click **Configure API Integration**
4. Check **Enable API Integration**
5. Set:
   - **SCIM 2.0 Base Url**: `https://www.datops.ai/api/v1/scim/v2`
   - **Unique identifier field**: `userName`
   - **Authentication Mode**: HTTP Header
   - **Authorization**: paste the Bearer token from Step 1
6. Click **Test API Credentials** — should show "Verified"
7. Click **Save**

### Step 3: Enable Provisioning Features

1. In the **Provisioning** tab → **To App** section, click **Edit**
2. Enable:
   - **Create Users** ✅
   - **Update User Attributes** ✅
   - **Deactivate Users** ✅
3. Click **Save**

### Step 4: Assign Users

1. Go to the **Assignments** tab
2. Click **Assign → Assign to People** (or Groups)
3. Select users and click **Assign**
4. Okta will immediately push user creates via SCIM

### Step 5: Verify

- Check **Settings → Integrations** in DAT — sync status should update
- Check **Team** page — SCIM-provisioned users should appear
- Check **Audit Logs** — `scim_user_created` events should be visible

---

<a name="setup-azure"></a>
## 5. Setup Guide — Azure AD / Entra ID

### Step 1: Configure SCIM in DAT

Same as Okta Step 1, but select **Azure AD / Entra ID** as the Identity Provider.

### Step 2: Create Enterprise Application

1. In Azure Portal, go to **Microsoft Entra ID → Enterprise Applications**
2. Click **New application → Create your own application**
3. Name it "DAT Platform" and select **Integrate any other application you don't find in the gallery**
4. Click **Create**

### Step 3: Configure Provisioning

1. Go to **Provisioning → Get started**
2. Set **Provisioning Mode** to **Automatic**
3. Under **Admin Credentials**:
   - **Tenant URL**: `https://www.datops.ai/api/v1/scim/v2`
   - **Secret Token**: paste the Bearer token from DAT
4. Click **Test Connection** — should show success
5. Click **Save**

### Step 4: Map Attributes

1. Under **Mappings**, click **Provision Microsoft Entra ID Users**
2. Verify these mappings exist:
   - `userPrincipalName` → `userName`
   - `givenName` → `name.givenName`
   - `surname` → `name.familyName`
   - `Switch([IsSoftDeleted]...)` → `active`
   - `objectId` → `externalId`
3. Click **Save**

### Step 5: Start Provisioning

1. Go back to **Provisioning → Overview**
2. Click **Start provisioning**
3. Azure AD runs an initial full sync (may take 20-40 minutes)
4. After initial sync, incremental syncs run every 40 minutes

### Azure AD Behavioral Differences

Azure AD handles user lifecycle differently from Okta:
- **Deactivation**: Azure sends `PATCH active:false` (soft-delete) before `DELETE`
- **Soft-delete period**: Users remain deactivated for ~30 days before hard delete
- **Group sync**: Azure supports group provisioning; configure under Provisioning → Mappings

---

<a name="setup-generic"></a>
## 6. Setup Guide — Generic SCIM 2.0 Client

For any SCIM 2.0 compatible client:

1. **Base URL**: `https://www.datops.ai/api/v1/scim/v2`
2. **Authentication**: Bearer token in `Authorization` header
3. **Content-Type**: `application/scim+json` (also accepts `application/json`)
4. **Discovery**: `GET /ServiceProviderConfig` for capabilities
5. **Schemas**: `GET /Schemas` for attribute definitions

---

<a name="dashboard-configuration"></a>
## 7. Dashboard Configuration

The SCIM Provisioning card in **Settings → Integrations** provides:

| Field | Description |
|---|---|
| Identity Provider | Okta, Azure AD, or Generic — affects IdP-specific behavior hints |
| Default Role | Role assigned to new SCIM-provisioned users (admin/member/viewer) |
| Enable SCIM | Toggle SCIM endpoints on/off (disabled returns 403) |
| Auto-activate | Skip email verification for SCIM-created users |
| SCIM Base URL | Copy-to-clipboard URL for IdP configuration |
| Rotate Token | Generate new Bearer token (invalidates old immediately) |
| Remove | Delete SCIM configuration (users remain, sync stops) |

**Sync Status** shows:
- Last sync timestamp
- Total provisioned users count
- Active/inactive user counts
- SCIM-managed user count
- Group count

---

<a name="user-mapping"></a>
## 8. SCIM User ↔ DAT User Mapping

| SCIM Attribute | DAT Field | Notes |
|---|---|---|
| `userName` | `email` | Primary identifier, must be email |
| `name.givenName` | `firstName` | Falls back to email prefix on create |
| `name.familyName` | `lastName` | Falls back to empty string |
| `name.formatted` | — | Computed: `firstName lastName` (read-only) |
| `displayName` | — | Computed from name (read-only) |
| `emails[0].value` | `email` | Also accepted as email source |
| `active` | `active` | `false` = deactivated (can't login) |
| `externalId` | `externalId` | IdP's unique identifier for correlation |
| `id` | `id` | DAT's UUID (read-only) |
| `meta.resourceType` | — | Always "User" |
| `meta.created` | `createdAt` | Read-only |
| `meta.lastModified` | `updatedAt` | Read-only |
| `meta.location` | — | Computed URI |

**User creation behavior**:
- Random 32-char password generated (SCIM users authenticate via SSO)
- `authMethod` set to `saml` if SAML is configured, else `password`
- `scimManaged: true` — marks user as SCIM-provisioned
- `emailVerified` set based on `autoActivate` config setting
- Role set to `ScimConfig.defaultRole` (overridden by group membership)

---

<a name="group-mapping"></a>
## 9. SCIM Group → DAT Role Mapping

SCIM Groups map to DAT roles via the `datRole` field on each `ScimGroup`. When a user is in multiple groups, the highest role wins.

### Role Hierarchy

```
admin  (3) — highest priority
member (2)
viewer (1) — lowest priority
```

### Role Resolution

When group membership changes, DAT recalculates the user's effective role:

1. Find all SCIM groups the user belongs to
2. Pick the highest `datRole` across all groups
3. If user is in no groups, fall back to `ScimConfig.defaultRole`
4. Only `scimManaged: true` users are affected (manual role assignments preserved)

### Example

| Group | datRole |
|---|---|
| DAT Admins | admin |
| Engineering | member |
| Contractors | viewer |

- User in "DAT Admins" + "Engineering" → role = `admin`
- User in "Engineering" only → role = `member`
- User in no groups → role = `ScimConfig.defaultRole` (e.g., `member`)

### SCIM Group Attributes

| SCIM Attribute | DAT Field |
|---|---|
| `displayName` | `displayName` |
| `externalId` | `externalId` |
| `members[].value` | User ID |
| `members[].$ref` | User URI |
| `members[].display` | User email (read-only) |

---

<a name="filter-syntax"></a>
## 10. Filter Syntax Reference

SCIM filter expressions are supported on `GET /Users` and `GET /Groups`.

### User Filters

| SCIM Filter | Prisma Where | Example |
|---|---|---|
| `userName eq "john@example.com"` | `{ email: "john@example.com" }` | Exact email match |
| `externalId eq "ext123"` | `{ externalId: "ext123" }` | IdP correlation ID |
| `name.familyName co "doe"` | `{ lastName: { contains: "doe" } }` | Contains (case-insensitive) |
| `name.givenName sw "Jo"` | `{ firstName: { startsWith: "Jo" } }` | Starts with |
| `active eq true` | `{ active: true }` | Active users only |
| `displayName co "John"` | `{ firstName: { contains: "John" } }` | Display name search |

### Group Filters

| SCIM Filter | Prisma Where |
|---|---|
| `displayName eq "Engineering"` | `{ displayName: "Engineering" }` |
| `displayName co "Admin"` | `{ displayName: { contains: "Admin" } }` |
| `externalId eq "grp-123"` | `{ externalId: "grp-123" }` |

### Pagination

| Parameter | Default | Max | Description |
|---|---|---|---|
| `startIndex` | 1 | — | 1-based starting index |
| `count` | 100 | 200 | Items per page |

---

<a name="patch-operations"></a>
## 11. PATCH Operations Reference

SCIM PATCH uses the `urn:ietf:params:scim:api:messages:2.0:PatchOp` schema.

### User PATCH Paths

| Path | Operation | Example Value |
|---|---|---|
| `active` | replace | `false` (deactivation) |
| `userName` | replace | `"new@email.com"` |
| `name.givenName` | replace | `"Jane"` |
| `name.familyName` | replace | `"Smith"` |
| `displayName` | replace | `"Jane Smith"` |
| `emails[type eq "work"].value` | replace | `"jane@work.com"` |
| `externalId` | replace | `"new-ext-id"` |

### Group PATCH Paths

| Path | Operation | Example Value |
|---|---|---|
| `displayName` | replace | `"New Group Name"` |
| `members` | add | `[{ "value": "<userId>" }]` |
| `members` | remove | `[{ "value": "<userId>" }]` |
| `members[value eq "<userId>"]` | remove | — |
| `externalId` | replace | `"new-ext-id"` |

### Example: Deactivate User

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
  "Operations": [
    { "op": "replace", "path": "active", "value": false }
  ]
}
```

### Example: Add Member to Group

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
  "Operations": [
    {
      "op": "add",
      "path": "members",
      "value": [{ "value": "user-uuid-here" }]
    }
  ]
}
```

---

<a name="api-reference"></a>
## 12. API Reference

### Discovery Endpoints (No Auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/scim/v2/ServiceProviderConfig` | Server capabilities |
| GET | `/api/v1/scim/v2/ResourceTypes` | User and Group type definitions |
| GET | `/api/v1/scim/v2/Schemas` | Full attribute schemas |

### User Endpoints (Bearer Token)

| Method | Path | Description | Response |
|---|---|---|---|
| GET | `/Users` | List users (filter, pagination) | ListResponse |
| GET | `/Users/:id` | Get single user | User resource |
| POST | `/Users` | Create user | 201 + User resource |
| PUT | `/Users/:id` | Full replace | User resource |
| PATCH | `/Users/:id` | Partial update | User resource |
| DELETE | `/Users/:id` | Delete user | 204 No Content |

### Group Endpoints (Bearer Token)

| Method | Path | Description | Response |
|---|---|---|---|
| GET | `/Groups` | List groups (filter, pagination) | ListResponse |
| GET | `/Groups/:id` | Get single group with members | Group resource |
| POST | `/Groups` | Create group (optionally with members) | 201 + Group resource |
| PUT | `/Groups/:id` | Full replace (displayName + members) | Group resource |
| PATCH | `/Groups/:id` | Add/remove members | Group resource |
| DELETE | `/Groups/:id` | Delete group + revert user roles | 204 No Content |

### Admin Endpoints (Session Auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/auth/scim/config` | Get SCIM config |
| PUT | `/api/v1/auth/scim/config` | Create/update config (generates token on create) |
| DELETE | `/api/v1/auth/scim/config` | Remove config |
| POST | `/api/v1/auth/scim/config/rotate-token` | Rotate Bearer token |
| GET | `/api/v1/auth/scim/config/status` | Sync status + user counts |

### Authentication

**SCIM endpoints**: Bearer token in `Authorization` header
```
Authorization: Bearer scim_<64-hex-chars>
```

**Admin endpoints**: Session cookie (same as SAML config, Team page)

### Error Format

All SCIM errors use the standard envelope:
```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"],
  "status": "404",
  "scimType": "resourceNotFound",
  "detail": "User abc-123 not found"
}
```

| Status | scimType | When |
|---|---|---|
| 400 | invalidSyntax | Missing Operations array |
| 400 | invalidValue | Missing required field |
| 401 | — | Missing/invalid Bearer token |
| 403 | forbidden | SCIM disabled, or deleting org creator |
| 404 | resourceNotFound | User/Group not found in org |
| 409 | uniqueness | Duplicate email or externalId |
| 500 | serverUnavailable | Internal error |

---

<a name="security"></a>
## 13. Security Considerations

### Token Management

- Bearer token generated as `scim_<64-hex-chars>` (68 characters total)
- Stored as SHA-256 hash in database (never in plaintext after initial generation)
- Shown to admin exactly once (on creation or rotation)
- Token rotation invalidates the old token immediately

### Org-Scoped Access

Each Bearer token resolves to a specific organization. A token can only:
- Create/read/update/delete users within that organization
- Create/read/update/delete groups within that organization
- Cannot access other organizations' data

### Protected Users

- The `isOrgCreator` (founding admin) cannot be deleted via SCIM
- Attempting to delete the org creator returns `403 Forbidden`

### Rate Limiting

- nginx burst=50 for SCIM endpoints (higher than standard API burst=20)
- Accommodates Okta/Azure initial full sync which sends bulk creates
- 60-second proxy timeout per SCIM spec requirements

### Audit Trail

All SCIM mutations are logged as security events:
- `scim_user_created`, `scim_user_updated`, `scim_user_deactivated`, `scim_user_deleted`
- `scim_group_created`, `scim_group_updated`, `scim_group_deleted`
- Events forwarded to SIEM if configured

### Login Guard

Users with `active: false` cannot log in. The login handler checks:
```
if (user.active === false) → 401 "Account is deactivated"
```
Since `active` defaults to `true`, existing users are unaffected.

### Password Security

SCIM-provisioned users get a random 32-byte password (they authenticate via SSO, not password). The password is:
- Generated with `crypto.randomBytes(32)`
- Hashed with PBKDF2-SHA512 (310,000 iterations)
- Never exposed or communicated

---

<a name="troubleshooting"></a>
## 14. Troubleshooting

### Common Issues

**"Verified" failed in Okta test connection**
- Check that the Bearer token is correct (no extra spaces)
- Verify SCIM is enabled in DAT Settings
- Check nginx is routing `/api/v1/scim` to identity-service

**409 Conflict on user creation**
- User with that email or externalId already exists
- Check if user was previously created manually (not SCIM-managed)
- Use `GET /Users?filter=userName eq "email@example.com"` to find existing user

**Users created but can't log in**
- Check `autoActivate` is enabled (skips email verification)
- Check SAML SSO is configured (SCIM users authenticate via SSO)
- Check `active` field is `true`

**Group role not applied**
- Verify the group's `datRole` is set correctly
- Role recalculation only affects `scimManaged: true` users
- Check multi-group role resolution (highest role wins)

**Azure AD provisioning stuck**
- Check Azure Portal → Provisioning → Provisioning Logs for errors
- Verify `/Schemas` endpoint returns valid response (Azure uses it for auto-mapping)
- Initial sync can take 20-40 minutes; incremental every 40 minutes

**Filter not working**
- Ensure filter is URL-encoded: `?filter=userName%20eq%20%22test%40example.com%22`
- Only `eq`, `co`, `sw` operators are supported
- `and`/`or` logical operators are supported

### Debugging with curl

```bash
BASE="https://www.datops.ai/api/v1/scim/v2"
TOKEN="scim_<your_token>"

# Test auth
curl -s -H "Authorization: Bearer $TOKEN" $BASE/Users | jq .totalResults

# Check discovery
curl -s $BASE/ServiceProviderConfig | jq .schemas

# Search for user
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/Users?filter=userName%20eq%20%22test%40example.com%22" | jq .

# Check sync status (requires session auth)
curl -s -b "dat_api_key=<cookie>" \
  "https://www.datops.ai/api/v1/auth/scim/config/status" | jq .data
```

---

<a name="deployment"></a>
## 15. Deployment

### Prerequisites

- `scim2-parse-filter` npm package installed in identity service
- Prisma schema updated with 3 User fields + 3 new models

### Deploy Steps

```bash
# 1. SSH to VPS
ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && git pull"

# 2. Push schema changes (inside container)
docker compose exec identity-service npx prisma db push

# 3. Rebuild identity service
docker compose -f docker-compose.yml -f docker-compose.prod.yml build identity-service

# 4. Restart identity + nginx
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d identity-service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### No New Environment Variables

SCIM tokens are generated per-organization via the dashboard and stored hashed in the database. No new `.env` variables are needed.

### Verification

After deployment, verify with:

```bash
# Discovery (no auth, should return JSON)
curl -s https://www.datops.ai/api/v1/scim/v2/ServiceProviderConfig | jq .schemas

# Unauthorized (should return 401)
curl -s -w "%{http_code}" https://www.datops.ai/api/v1/scim/v2/Users
```

---

## Files Summary

### New Files (8)

| File | Purpose | Lines |
|---|---|---|
| `identity/src/middleware/scimAuth.ts` | Bearer token auth middleware | ~60 |
| `identity/src/services/scimService.ts` | SCIM ↔ DAT converters, filter parser, PATCH parser | ~490 |
| `identity/src/routes/scimUsers.ts` | 6 User CRUD endpoints | ~400 |
| `identity/src/routes/scimGroups.ts` | 6 Group CRUD endpoints + role recalculation | ~340 |
| `identity/src/routes/scimDiscovery.ts` | 3 discovery endpoints | ~260 |
| `identity/src/routes/scim.ts` | Combined router | ~27 |
| `identity/src/routes/scimAdmin.ts` | 5 admin config endpoints | ~310 |
| `docs/SCIM-PROVISIONING.md` | This documentation | ~400 |

### Modified Files (8)

| File | Change |
|---|---|
| `identity/prisma/schema.prisma` | 3 User fields + ScimConfig + ScimGroup + ScimGroupMember + Organization relation |
| `identity/src/index.ts` | Mount SCIM routes, `application/scim+json` body parser |
| `identity/src/routes/auth.ts` | `active === false` login guard |
| `identity/src/services/securityEvents.ts` | 7 SCIM event types |
| `identity/package.json` | `scim2-parse-filter` dependency |
| `infrastructure/nginx/nginx.conf` | `/api/v1/scim` location blocks (both server blocks) |
| `website/pages/dashboard-settings.html` | SCIM Provisioning card HTML |
| `website/js/dashboard-settings.js` | SCIM config load/save/rotate/remove/status functions |
| `website/js/api.js` | `scim` namespace (5 methods) |
