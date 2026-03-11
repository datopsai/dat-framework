# IAM & RBAC System (v1.0.0)

> Custom roles, fine-grained permissions, org-scoped API keys
>
> **Status**: Deployed to production (March 10, 2026). All 6 phases complete. System roles seeded for 2 organizations.

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Pre-Existing Infrastructure](#pre-existing-infrastructure)
4. [Permission Model](#permission-model)
5. [Custom Roles](#custom-roles)
6. [Permission Resolution](#permission-resolution)
7. [Org API Keys](#org-api-keys)
8. [SCIM & SAML Integration](#scim--saml-integration)
9. [API Reference](#api-reference)
10. [Dashboard UI](#dashboard-ui)
11. [Security Considerations](#security-considerations)
12. [Migration & Backward Compatibility](#migration--backward-compatibility)
13. [Redis Keys Reference](#redis-keys-reference)
14. [Configuration](#configuration)
15. [Troubleshooting](#troubleshooting)

---

## Overview

### Non-Technical Explanation

Think of the DAT platform like a building with different floors. Previously, we had exactly 3 keycards: Admin (opens every door), Member (opens most doors), and Viewer (opens lobby only). The IAM system replaces these with customizable keycards — an org admin can create an "Engineering Lead" keycard that opens the Agent Framework and Investigations floors but not Billing or Team Management. Each organization can define its own keycards with exactly the doors they need.

### Technical Summary

The IAM system extends DAT's authentication layer with:

- **Custom roles**: Org-scoped role definitions with configurable permission sets (replaces hardcoded admin/member/viewer hierarchy)
- **Fine-grained RBAC**: ~40 resource:action permissions enforced at the middleware level
- **Org API keys**: Multiple scoped API keys per organization with expiry and revocation
- **Permission resolution**: Redis-cached permission lookups with 5-minute TTL
- **SCIM/SAML integration**: Custom roles mapped through existing SCIM group provisioning and SAML JIT

This builds on top of the existing auth infrastructure (SAML SSO, SCIM 2.0, session management, API key scoping) without breaking backward compatibility.

---

## Architecture

```
                                    ┌─────────────────────────┐
                                    │     Identity Service     │
                                    │       (port 3001)        │
                                    ├─────────────────────────┤
                                    │  /auth/roles     (CRUD)  │
                                    │  /auth/org-keys  (CRUD)  │
                                    │  /auth/login  (resolve)  │
                                    │  /auth/team   (assign)   │
                                    └──────────┬──────────────┘
                                               │
                    ┌──────────────────────────┼──────────────────────────┐
                    │                          │                          │
             ┌──────▼──────┐          ┌────────▼────────┐        ┌───────▼───────┐
             │   Prisma    │          │     Redis       │        │  Frontend     │
             │ (dat_identity)│        │  (Permission    │        │ (auth-guard)  │
             │             │          │   Cache)        │        │               │
             │ CustomRole  │          │ dat:role:perms: │        │ localStorage  │
             │ OrgApiKey   │          │ {orgDid}:{role} │        │ .dat_user     │
             │ User.roleName│         │ (300s TTL)      │        │ .permissions  │
             └─────────────┘          └─────────────────┘        └───────────────┘

    Permission Check Flow:
    ┌──────────┐     ┌──────────────────┐     ┌──────────────────┐     ┌──────────┐
    │  Request  │────▶│ authenticateAPIKey │────▶│ resolvePermissions │────▶│ require  │
    │  (cookie/ │     │  (read session/  │     │  (Redis cache →  │     │ Permission│
    │   header) │     │   API key)       │     │   Prisma lookup) │     │ middleware│
    └──────────┘     └──────────────────┘     └──────────────────┘     └──────────┘
```

### Data Flow

1. **Login**: User authenticates → identity service resolves `CustomRole` for user's `roleName` → expands permissions → stores in Redis session + returns in response
2. **Request**: Cookie/API key → `authenticateAPIKey()` reads session → attaches `req.permissions` array
3. **Authorization**: `createRequirePermission('agents:write')` middleware checks `req.permissions` includes required permission (or wildcard `*`)
4. **Cache invalidation**: Role CRUD → `invalidateRoleCache()` deletes Redis keys → next request triggers fresh Prisma lookup

---

## Pre-Existing Infrastructure

The IAM system builds on top of these already-deployed features:

### SAML SSO (Fully Implemented)
- **SP-initiated SSO** with multi-IdP support (Okta, Azure AD, Generic SAML)
- **JIT provisioning**: new users auto-created from SAML assertions
- **X.509 certificate generation** for SP metadata
- **Files**: `identity/src/services/samlService.ts` (566 lines), `identity/src/routes/saml.ts` (550 lines)
- **Schema**: `SamlConfig` model with AES-256-GCM encrypted SP private key

### SCIM 2.0 (Fully Implemented)
- **RFC 7644 compliant** user and group provisioning
- **Bearer token auth** with SHA-256 hash verification
- **Group → Role mapping** via `datRole` field
- **Files**: `identity/src/routes/scimUsers.ts` (399 lines), `scimGroups.ts`, `scimAdmin.ts` (311 lines), `scimDiscovery.ts`
- **Schema**: `ScimConfig`, `ScimGroup`, `ScimGroupMember` models

### Session Management
- **Redis sessions**: `session:{SHA-256(apiKey)}` with 24h TTL
- **Single-session enforcement**: `user_session:{userId}` key ensures one active session
- **3 auth types**: agent API key (16 scopes), org API key (wildcard), session cookie (role-based)

### API Key Scoping (16 scopes)
- `AGENTS_READ/WRITE`, `DID_READ/WRITE`, `CREDENTIALS_READ/WRITE`, `WEBHOOKS_READ/WRITE/TEST`, `VERIFICATION_READ/WRITE`, `ORGANIZATIONS_READ/WRITE`, `SECURITY_READ`, `ALL(*)`
- Enforced via `requireScopes()` middleware in `shared/identity-common/src/scopes.ts`

### Approval Roles (Multi-Sig HITL)
- Separate from base roles: `approvalRoles String[]` on User model
- Used for tool-level multi-sig approval (manager, security, compliance, engineering)
- **Kept separate** from RBAC permissions — different purpose

---

## Permission Model

### Taxonomy (~40 Permissions)

Permissions follow a `resource:action` pattern. The wildcard `*` grants all permissions.

| Resource | Permission | Description |
|----------|-----------|-------------|
| **Agents** | `agents:read` | View registered agents, agent details |
| | `agents:write` | Register new agents, update agent config |
| | `agents:delete` | Remove agents |
| **DID** | `did:read` | Resolve DIDs, view DID documents |
| | `did:write` | Create, update, deactivate DIDs |
| **Credentials** | `credentials:read` | List and view verifiable credentials |
| | `credentials:write` | Issue, revoke credentials |
| **Webhooks** | `webhooks:read` | View webhook configurations |
| | `webhooks:write` | Create, update, delete webhooks |
| | `webhooks:test` | Send test webhook events |
| **Verification** | `verification:read` | View verification status |
| | `verification:write` | Initiate verification, submit evidence |
| **Organizations** | `organizations:read` | View org settings, profile |
| | `organizations:write` | Update org settings |
| **Security** | `security:read` | View security events, login history |
| **Team** | `team:read` | View team members, roles |
| | `team:invite` | Send invitations |
| | `team:manage` | Change roles, remove members |
| **Settings** | `settings:read` | View org configs (DLP, cognitive, budget, etc.) |
| | `settings:write` | Update org configs |
| **Agent Framework** | `agent:tasks:read` | View agent tasks, steps, traces |
| | `agent:tasks:write` | Create new tasks |
| | `agent:tasks:cancel` | Cancel running tasks |
| | `agent:monitors:read` | View monitoring jobs |
| | `agent:monitors:write` | Create, update, delete monitors |
| | `agent:tools:read` | View available tools |
| **Investigations** | `investigations:read` | View investigations, shadow scores |
| | `investigations:write` | Freeze, unfreeze, blacklist agents |
| **Compliance** | `compliance:read` | View compliance reports |
| | `compliance:generate` | Generate new compliance reports |
| **Bridge** | `bridge:read` | View ERC-8004 bridge status, mappings |
| | `bridge:write` | Create/remove mappings |
| | `bridge:sync` | Trigger manual sync |
| **Marketplace** | `marketplace:read` | Browse agent marketplace |
| | `marketplace:write` | Register services, update profile |
| **Payments** | `payments:read` | View micropayment balances, transactions |
| | `payments:seed` | Seed agent balances (admin) |
| **SIEM** | `siem:read` | View SIEM export config |
| | `siem:write` | Configure SIEM endpoints |
| **Roles** | `roles:read` | View custom roles, permission catalog |
| | `roles:write` | Create, update, delete roles |
| **API Keys** | `api-keys:read` | View org API keys |
| | `api-keys:write` | Create, revoke org API keys |
| **Audit** | `audit:read` | View audit logs, user action trail |
| **Platform** | `platform:admin` | Platform-level administration |

### Permission Evaluation

```typescript
// Exact match
hasPermission(['agents:read', 'agents:write'], 'agents:write')  // true

// Wildcard
hasPermission(['*'], 'anything:here')  // true

// Missing
hasPermission(['agents:read'], 'agents:write')  // false

// Any (OR logic)
hasAnyPermission(['agents:read'], ['agents:read', 'agents:write'])  // true

// All (AND logic)
hasAllPermissions(['agents:read'], ['agents:read', 'agents:write'])  // false
```

---

## Custom Roles

### System Roles (Non-Deletable)

Every organization is seeded with 3 system roles on creation:

| Role | Priority | Permissions | Notes |
|------|----------|-------------|-------|
| `admin` | 100 | `['*']` | Full access. Cannot be deleted or renamed |
| `member` | 50 | ~27 permissions | Read + common write operations |
| `viewer` | 10 | ~17 permissions | Read-only across all resources |

**System role restrictions**:
- Cannot be deleted or renamed
- Priority and `isSystem` flag cannot be changed
- Description and permissions CAN be customized per-org (e.g., restrict what `member` can do)

### Custom Roles

Organizations can create additional roles:

```json
{
  "name": "engineering-lead",
  "displayName": "Engineering Lead",
  "description": "Technical lead with agent and investigation access",
  "permissions": [
    "agents:read", "agents:write",
    "did:read", "did:write",
    "agent:tasks:read", "agent:tasks:write", "agent:tasks:cancel",
    "agent:monitors:read", "agent:monitors:write",
    "agent:tools:read",
    "investigations:read", "investigations:write",
    "team:read",
    "audit:read"
  ],
  "priority": 75,
  "isSystem": false
}
```

### Priority System

Priority determines the privilege hierarchy:

- **Admin**: priority 100
- **Custom roles**: priority 1-99
- **Member**: priority 50
- **Viewer**: priority 10

**Escalation prevention**: Users can only create or assign roles with priority **strictly less** than their own. An admin (100) can create any role. A member (50) cannot create a role with priority >= 50.

### Role Lifecycle

```
Create Role → Assign to Users → [Optional: Update Permissions] → [Optional: Delete]
                                                                        │
                                                               Reassign users to 'member'
```

---

## Permission Resolution

### Resolution Flow

```
Request arrives
    │
    ▼
authenticateAPIKey() reads session from Redis
    │
    ▼
Session has permissions[]?  ──Yes──▶  Attach to req.permissions
    │                                        │
    No (legacy session)                      ▼
    │                                  requirePermission() checks
    ▼
resolvePermissions(redis, prisma, orgDid, roleName)
    │
    ├── Check Redis cache: dat:role:perms:{orgDid}:{roleName}
    │       │
    │       ├── Cache hit → return cached permissions[]
    │       │
    │       └── Cache miss → Prisma lookup CustomRole
    │               │
    │               ├── Found → cache in Redis (300s TTL) → return
    │               │
    │               └── Not found → fallback to SYSTEM_ROLES defaults
    │
    ▼
Attach to req.permissions
```

### Redis Caching

- **Key pattern**: `dat:role:perms:{orgDid}:{roleName}`
- **TTL**: 300 seconds (5 minutes)
- **Invalidation**: On role create/update/delete via `invalidateRoleCache()`
- **Fallback**: If Redis is unavailable, falls back to Prisma lookup on every request

### Session Storage

Permissions are stored in the Redis session at login time:

```json
{
  "organizationDid": "did:dat:testnet:org_example_00000000",
  "userId": "user_abc123",
  "expiresAt": 1741564800000,
  "role": "admin",
  "roleName": "admin",
  "approvalRoles": ["manager", "security"],
  "permissions": ["*"]
}
```

When a role's permissions are updated, affected users must re-login (or their session is invalidated) to get the new permissions.

---

## Org API Keys

### Purpose

Organizations need multiple API keys for different integrations (CI/CD, monitoring, external services), each with minimal required permissions.

### Key Format

```
dat_org_<32-char-random-hex>
```

Prefix `dat_org_` distinguishes org keys from agent API keys (`dat_`) and SDK keys (`dat_sdk_`).

### Key Lifecycle

```
Create Key (plaintext shown once)
    │
    ▼
Active (SHA-256 hash stored)
    │
    ├── Update permissions/name
    │
    ├── Expiry reached → auto-reject
    │
    └── Revoke → soft delete (revoked=true)
```

### Auth Flow

```
Request with Authorization: Bearer dat_org_<key>
    │
    ▼
authenticateAPIKey() detects dat_org_ prefix
    │
    ▼
SHA-256 hash → lookup in org_api_keys table
    │
    ├── Not found → 401
    ├── Revoked → 401
    ├── Expired → 401
    │
    └── Valid → attach permissions[] to request
         │
         ▼
    Update lastUsedAt (fire-and-forget)
```

### Escalation Prevention

When creating an org API key, the caller's permissions are checked. The key's permissions must be a **subset** of the caller's permissions. An admin (with `*`) can create keys with any permissions. A member can only create keys with permissions they themselves have.

---

## SCIM & SAML Integration

### SCIM Group → Custom Role Mapping

SCIM groups have a `datRole` field that maps to `CustomRole.name`:

```json
{
  "schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
  "displayName": "Engineering",
  "members": [...],
  "urn:datops:scim:1.0:Group": {
    "datRole": "engineering-lead"
  }
}
```

When a SCIM group is created or updated:
1. Validate `datRole` exists as a CustomRole in the org
2. If role doesn't exist, fall back to `member`
3. Update all group members' `roleName` field

When a user is provisioned via SCIM:
1. Check user's SCIM group membership
2. Map group's `datRole` to `roleName`
3. If no group or no `datRole`, assign `member`

### SAML JIT Provisioning

New users created via SAML JIT provisioning:
1. Default `roleName: 'member'`
2. If SAML assertion includes a group claim matching a SCIM group → use that group's `datRole`
3. Admin must manually assign custom roles or rely on SCIM group sync

---

## API Reference

### Role Management

#### List Roles
```
GET /api/v1/auth/roles
Authorization: Cookie session
Required Permission: roles:read

Response: {
  success: true,
  data: {
    roles: [
      {
        id: "uuid",
        name: "engineering-lead",
        displayName: "Engineering Lead",
        description: "...",
        permissions: ["agents:read", ...],
        isSystem: false,
        priority: 75,
        userCount: 3,
        createdAt: "2026-03-10T..."
      }
    ]
  }
}
```

#### Create Role
```
POST /api/v1/auth/roles
Authorization: Cookie session
Required Permission: roles:write
Content-Type: application/json

Body: {
  name: "engineering-lead",        // lowercase slug, 3-40 chars, /^[a-z][a-z0-9-]{2,39}$/
  displayName: "Engineering Lead", // 1-100 chars
  description: "...",              // optional, max 500 chars
  permissions: ["agents:read", "agents:write"],  // must be subset of PERMISSION_CATALOG
  priority: 75                     // must be < caller's priority
}

Response: { success: true, data: { role: { ... } } }

Errors:
  400: Invalid name format, unknown permissions, priority too high
  409: Role name already exists in this org
```

#### Update Role
```
PUT /api/v1/auth/roles/:name
Authorization: Cookie session
Required Permission: roles:write

Body: {
  displayName?: "New Name",
  description?: "...",
  permissions?: ["agents:read"]   // only for non-system roles (system roles: permissions editable)
}

Response: { success: true, data: { role: { ... } } }
Note: Invalidates Redis permission cache for all users with this role
```

#### Delete Role
```
DELETE /api/v1/auth/roles/:name
Authorization: Cookie session
Required Permission: roles:write

Response: { success: true }

Errors:
  400: Cannot delete system roles
  409: Users still assigned to this role (must reassign first)
```

#### Permission Catalog
```
GET /api/v1/auth/roles/permissions/catalog
Authorization: Cookie session
Required Permission: roles:read

Response: {
  success: true,
  data: {
    permissions: [
      {
        permission: "agents:read",
        resource: "agents",
        action: "read",
        description: "View registered agents and agent details"
      },
      ...
    ]
  }
}
```

### Org API Key Management

#### List Org Keys
```
GET /api/v1/auth/org-keys
Authorization: Cookie session
Required Permission: api-keys:read

Response: {
  success: true,
  data: {
    keys: [
      {
        id: "uuid",
        name: "CI/CD Pipeline",
        keyPrefix: "dat_org_a1b2",
        permissions: ["agents:read"],
        expiresAt: "2026-06-10T..." | null,
        revoked: false,
        lastUsedAt: "2026-03-09T...",
        createdAt: "2026-03-10T..."
      }
    ]
  }
}
```

#### Create Org Key
```
POST /api/v1/auth/org-keys
Authorization: Cookie session
Required Permission: api-keys:write

Body: {
  name: "CI/CD Pipeline",          // 1-100 chars
  permissions: ["agents:read"],     // must be subset of caller's permissions
  expiresInDays?: 90                // optional, null = never expires
}

Response: {
  success: true,
  data: {
    key: { id, name, keyPrefix, permissions, expiresAt },
    plaintext: "dat_org_a1b2c3d4e5f6..."  // shown ONCE, never stored
  }
}
```

#### Revoke Org Key
```
DELETE /api/v1/auth/org-keys/:id
Authorization: Cookie session
Required Permission: api-keys:write

Response: { success: true }
```

---

## Dashboard UI

### Roles & Permissions Page (`/pages/dashboard-roles.html`)

**Access**: `data-admin-only` (any org admin)

#### Stat Cards
- **Total Roles**: count of all roles (system + custom)
- **Custom Roles**: count of non-system roles
- **Users by Role**: breakdown chart

#### Roles Table
| Column | Description |
|--------|-------------|
| Name | Role slug with displayName |
| Priority | Numeric priority badge |
| Users | Count of assigned users |
| System | Badge for system roles |
| Permissions | Grouped count (e.g., "12 permissions") |
| Actions | Edit / Delete buttons |

#### Create/Edit Modal
- DisplayName input (auto-generates name slug)
- Description textarea
- Priority slider (1-99, clamped below caller's priority)
- Permission checkboxes grouped by resource (agents, did, credentials, etc.)
- Warning for system role edits

#### Org API Keys Section
- Key table: name, prefix, permissions count, expiry, last used, status, actions
- Create key modal: name, permission checkboxes, expiry dropdown
- Plaintext key display with copy button (shown once)
- Revoke button with confirmation

---

## Security Considerations

### Privilege Escalation Prevention
1. **Priority-based**: Users cannot create roles with priority >= their own
2. **Permission subset**: Org API keys can only have permissions the creator has
3. **System role protection**: admin/member/viewer cannot be deleted or have their priority/isSystem changed
4. **Session invalidation**: Role changes require re-login to take effect

### Wildcard Permission
- Only the `admin` system role has `*` by default
- Custom roles cannot include `*` in their permissions array
- Wildcard is checked first in `hasPermission()` — if present, all checks pass

### Org Isolation
- Custom roles are scoped to `organizationDid`
- `@@unique([organizationDid, name])` prevents cross-org name collisions
- Permission resolution always includes org context

### Backward Compatibility
- Legacy sessions without `permissions` field: middleware falls back to `role === 'admin'` check
- Existing `createRequireRole()` middleware continues working
- No API key format changes for existing agent/org keys

---

## Migration & Backward Compatibility

### Dual-Mode Operation

During migration, both systems operate simultaneously:

```
New permission check:  req.permissions includes 'settings:write' ?
    │
    ├── Yes → allow
    │
    └── No/undefined → fallback: req.role === 'admin' ?
                            │
                            ├── Yes → allow (legacy admin)
                            │
                            └── No → 403 Forbidden
```

### Migration Steps

1. **Schema migration**: Add CustomRole + OrgApiKey tables, add `roleName` to User
2. **Role seeding**: Seed admin/member/viewer for all existing orgs
3. **Login update**: Resolve and store permissions on login
4. **Gradual rollout**: Add `requirePermission()` to routes one service at a time
5. **Frontend update**: Store permissions in localStorage, use in auth-guard
6. **Cleanup** (future): Remove legacy `role` field, remove fallback checks

### Breaking Changes

**None.** The entire system is additive:
- Existing sessions continue to work (fallback to role check)
- Existing API keys continue to work (scopes unchanged)
- Existing SCIM configs continue to work (datRole maps to roleName)
- Existing frontend guards continue to work (data-admin-only mapped internally)

---

## Redis Keys Reference

| Key Pattern | Type | TTL | Description |
|-------------|------|-----|-------------|
| `dat:role:perms:{orgDid}:{roleName}` | String (JSON) | 300s | Cached permission array for a role |
| `session:{hash}` | String (JSON) | 86400s | Session data (extended with `permissions`) |
| `user_session:{userId}` | String | 86400s | Single-session enforcement key |

### Cache Invalidation Events

| Event | Keys Invalidated |
|-------|-----------------|
| Role created | None (no sessions affected yet) |
| Role updated | `dat:role:perms:{orgDid}:{roleName}` |
| Role deleted | `dat:role:perms:{orgDid}:{roleName}` |
| User role changed | Target user's session invalidated |

---

## Configuration

### Environment Variables

No new environment variables required. The IAM system uses existing infrastructure:

| Variable | Used For | Existing |
|----------|----------|----------|
| `REDIS_URL` | Permission cache, sessions | Yes |
| `DATABASE_URL` | CustomRole, OrgApiKey tables | Yes |
| `COOKIE_SECRET` | Session cookie signing | Yes |
| `CREDENTIAL_ENCRYPTION_KEY` | Not used by IAM (used by SAML) | Yes |

### Prisma Schema

Tables created via `prisma db push` on the existing `dat_identity` database:

- `custom_roles` — CustomRole model
- `org_api_keys` — OrgApiKey model
- `users.role_name` — new column (replaces `role`)

---

## Troubleshooting

### User Can't Access Resources After Role Change

**Symptom**: User was assigned a new custom role but still sees old permissions.

**Cause**: Session contains cached permissions from login time.

**Fix**: User must log out and log back in. Or: admin can invalidate the user's session by changing their role (which deletes their Redis session key).

### Custom Role Not Appearing in SCIM

**Symptom**: SCIM group update with `datRole: custom-role` doesn't apply the role.

**Cause**: Custom role doesn't exist in the target org.

**Fix**: Create the custom role in the org first, then update the SCIM group. SCIM falls back to `member` if the role doesn't exist.

### Org API Key Rejected

**Symptom**: 401 Unauthorized when using an org API key.

**Checklist**:
1. Key prefix is `dat_org_` (not `dat_` or `dat_sdk_`)
2. Key is not revoked (`DELETE /auth/org-keys/:id` was not called)
3. Key is not expired (check `expiresAt`)
4. Key has the required permission for the endpoint

### Permission Cache Stale

**Symptom**: Role was updated but old permissions still apply (even after re-login).

**Cause**: Redis cache (`dat:role:perms:*`) not invalidated.

**Fix**: The role update endpoint automatically calls `invalidateRoleCache()`. If manually needed:

```bash
redis-cli DEL "dat:role:perms:{orgDid}:{roleName}"
```

### Privilege Escalation Attempt

**Symptom**: 403 when creating a role with high priority.

**Cause**: Priority-based escalation prevention. Users cannot create roles with priority >= their own.

**Fix**: Only an admin (priority 100) can create high-priority roles. Members (priority 50) are limited to creating roles with priority 1-49.

---

## File Inventory

### New Files
| File | Lines | Description |
|------|-------|-------------|
| `shared/identity-common/src/permissions.ts` | 320 | Permission catalog (40 perms), resolution, middleware factory |
| `identity/src/routes/roles.ts` | 539 | Custom role CRUD (6 endpoints) + privilege escalation prevention |
| `identity/src/routes/orgApiKeys.ts` | 392 | Org API key management (4 endpoints) + permission subset validation |
| `identity/src/services/roleSeeder.ts` | 68 | System role seeding on startup (idempotent upsert) |
| `website/pages/dashboard-roles.html` | 814 | Roles & permissions dashboard page (roles table, API keys, modals) |
| `website/js/dashboard-roles.js` | 597 | Dashboard page JavaScript (CRUD, permission checkboxes, key management) |

### Modified Files
| File | Lines | Changes |
|------|-------|---------|
| `shared/identity-common/src/auth.ts` | 343 | SessionKeyData extension (+permissions, +approvalRoles), OrgApiKey lookup in authenticateAPIKey(), `req.permissions` attachment |
| `shared/identity-common/src/index.ts` | 74 | Export permissions module (PERMISSION_CATALOG, ALL_PERMISSIONS, SYSTEM_ROLES, hasPermission, resolvePermissions, invalidateRoleCache, createRequirePermission) |
| `identity/src/routes/auth.ts` | — | Login: `resolvePermissions()` call + store in session. Signup: `seedSystemRoles()` after org creation |
| `identity/src/routes/team.ts` | — | Dynamic role validation against CustomRole table, priority-based escalation prevention, session invalidation on role change |
| `identity/src/index.ts` | — | Mount `rolesRoutes` at `/api/v1/auth/roles`, `orgApiKeysRoutes` at `/api/v1/auth/org-keys`, call `seedExistingOrgs()` on startup |
| `identity/prisma/schema.prisma` | — | +CustomRole model (@@unique org+name), +OrgApiKey model (keyHash unique), +User.roleName, +Organization relations |
| `website/js/auth-guard.js` | 228 | `data-require-permission` attribute support, `hasPermission()` client-side check |
| `website/js/auth.js` | — | Store `permissions[]` in `localStorage.dat_user` from login response |
| `website/js/api.js` | — | `DAT_API.roles` (6 methods: list, get, create, update, remove, listPermissions) + `DAT_API.orgKeys` (4 methods: list, create, update, remove) |
| `reputation/src/middleware/admin.ts` | — | Permission check with `role === 'admin'` fallback during migration |
| `identity/src/routes/scimUsers.ts` | 424 | `resolveValidRoleName()` validates role against CustomRole table, falls back to 'member' |
| `identity/src/routes/scimGroups.ts` | — | Validate `datRole` field against CustomRole before mapping |
