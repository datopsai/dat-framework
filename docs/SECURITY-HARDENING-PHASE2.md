# Security Hardening Phase 2 + Identity Decomposition: Why We Did It

## Table of Contents

- [Executive Summary (Non-Technical)](#executive-summary-non-technical)
- [What Changed](#what-changed)
- [Item 1: Password History Tracking](#item-1-password-history-tracking)
- [Item 2: API Key Scoping](#item-2-api-key-scoping)
- [Item 3: Container Image Scanning](#item-3-container-image-scanning)
- [Item 4: Identity Service Decomposition](#item-4-identity-service-decomposition)
- [Security Score Impact](#security-score-impact)
- [Technical Details](#technical-details)
- [Risk Assessment](#risk-assessment)
- [Verification](#verification)

---

## Executive Summary (Non-Technical)

This update addresses four improvements to the DAT platform's security posture and architecture. Here's what changed and why, in plain language:

**1. Password History Tracking** prevents users from recycling old passwords. If someone changes their password, the system remembers the last 5 passwords and blocks reuse. This stops the common pattern of toggling between two passwords to satisfy "change your password" policies, which defeats the purpose of password rotation.

**2. API Key Scoping** adds fine-grained permissions to API keys. Previously, every API key had full access to everything. Now, keys can be restricted to specific actions (for example, "read agents only" or "manage webhooks only"). This follows the security principle of least privilege: give each key only the access it actually needs, so if a key is compromised, the damage is limited.

**3. Container Image Scanning** adds automated vulnerability checks to our build pipeline. Every time code is pushed, the system scans our Docker images and npm packages for known security vulnerabilities. This runs on a schedule (Monday and Thursday mornings) and on every pull request, catching problems before they reach production.

**4. Identity Service Decomposition** begins splitting our largest service into three smaller, focused services. The identity service currently handles 8 different areas of functionality (authentication, agents, webhooks, organizations, etc.) in a single process. This makes it a bottleneck and a single point of failure. Phase 1 creates the shared foundation and two new service shells. Phase 2 (future) will migrate the actual functionality.

**Bottom line:** These changes raise the platform's security score from 9.0 to 9.5 out of 10, close the remaining gaps identified in our security audit, and begin the architectural work needed for the platform to scale.

---

## What Changed

| Item | Commit | Files Changed | Purpose |
|------|--------|---------------|---------|
| Password History | `4db1af3` | 2 files | Prevent password reuse |
| API Key Scoping | `3ef43d9` | 11 files, +265 lines | Granular API permissions |
| Container Scanning | `1543ddc` | 1 file | Automated vulnerability detection |
| Identity Decomposition | `e2c518b` | 28 files, +1,721 lines | Service architecture split |

Total: 42 files changed across 4 commits, deployed with zero downtime.

---

## Item 1: Password History Tracking

### The Problem

Without password history, users can change their password and immediately change it back to the original. This defeats password rotation policies entirely. A user asked to change their password every 90 days could simply toggle between "Password1!" and "Password2!" forever, never actually improving their security.

This is a well-known gap. NIST SP 800-63B and OWASP both recommend password history tracking as a standard control for any system with password-based authentication.

### What We Built

The system now stores a rolling window of the last 5 password hashes per user. When a user changes their password:

1. The new password is checked against the current password (already existed)
2. The new password is checked against the last 5 historical passwords (new)
3. If the new password matches any of them, the change is rejected with a clear error message
4. If accepted, the old password hash is saved to history before the update
5. History beyond 5 entries is automatically pruned

When a new user signs up, their initial password is seeded into the history so they can't immediately "change" to the same password.

### Why 5 Passwords?

Five is a standard balance between security and usability. Fewer than 5 makes cycling too easy (a user could burn through 3 dummy passwords and return to their favorite). More than 5 creates frustration without meaningful security gain. Microsoft Active Directory defaults to 24, but that's for enterprise environments with mandatory rotation policies. For a developer-facing platform, 5 provides effective reuse prevention without burdening users.

### Technical Implementation

- **Database**: New `PasswordHistory` table with `userId`, `passwordHash`, and `createdAt` columns. Indexed on `(userId, createdAt)` for efficient lookups. Cascade delete when user is deleted.
- **Hash verification**: Each historical hash is verified using the same PBKDF2-SHA512 (600,000 iterations) function used for login. This means hashes are never compared directly; the original password is re-derived and compared using constant-time comparison to prevent timing attacks.
- **Pruning**: After inserting a new history entry, entries beyond the 5-password limit are deleted by sorting on `createdAt` and removing the oldest.
- **No plaintext storage**: Only hashes are stored. The original passwords cannot be recovered from the history table.

### What Happens to Existing Users

Existing users have no password history entries. Their first password change after this update will seed the history. They are not affected until they actively change their password.

---

## Item 2: API Key Scoping

### The Problem

Every agent API key previously had identical permissions: full read and full write access to every endpoint. This violates the principle of least privilege. If an agent only needs to read its own DID document, it shouldn't have permission to delete webhooks, modify organizations, or manage other agents' credentials.

The risk: if any single API key is compromised (leaked in logs, committed to a repository, exposed in a client application), the attacker gains full access to every operation the key's owner can perform. With scoping, a compromised read-only key cannot modify or delete anything.

### What We Built

**16 granular scopes** organized by resource and action:

| Resource | Read Scope | Write Scope | Special |
|----------|-----------|-------------|---------|
| Agents | `agents:read` | `agents:write` | `agents:keys:manage` |
| DIDs | `did:read` | `did:write` | |
| Credentials | `credentials:read` | `credentials:write` | |
| Webhooks | `webhooks:read` | `webhooks:write` | `webhooks:test` |
| Verification | `verification:read` | `verification:write` | |
| Organizations | `organizations:read` | `organizations:write` | |
| Security | `security:read` | | |
| Wildcard | `*` (full access) | | |

**Scope enforcement middleware** (`requireScopes()`) is applied to every authenticated route. Each route declares which scopes it requires. The middleware checks the requesting key's scopes against the route's requirements and returns a 403 Forbidden if insufficient.

**New endpoints:**
- `GET /api/v1/auth/scopes` returns all available scopes and their categories, enabling clients to discover and display scope options dynamically.
- `POST /api/v1/agents/:did/api-keys` generates additional API keys with custom scope sets, enabling agents to create restricted keys for specific integrations.

### Backward Compatibility

This was the critical design constraint. Hundreds of existing API keys have permissions stored as `["read", "write"]`. Breaking these would lock out every existing agent.

The solution is automatic legacy expansion. When the system encounters the old `"read"` or `"write"` permission strings, it transparently expands them to the full set of corresponding granular scopes:

- `"read"` expands to all `:read` scopes plus `security:read`
- `"write"` expands to all `:write` scopes plus `agents:keys:manage` and `webhooks:test`

This means every existing key continues to work identically. New keys can optionally use granular scopes for tighter control.

Organization-level keys and browser session keys automatically receive the `*` wildcard scope (full access), since they represent the organization owner and should not be restricted.

### Scope Enforcement by Route

Every protected route now declares its required scopes:

- **Agent routes**: `agents:read` for GET, `agents:write` for POST/PUT/DELETE, `agents:keys:manage` for key operations
- **DID routes**: Public (no auth required)
- **Credential routes**: `credentials:read` for GET, `credentials:write` for POST/PUT/DELETE
- **Webhook routes**: `webhooks:read` for GET, `webhooks:write` for POST/PUT/DELETE, `webhooks:test` for test delivery
- **Verification routes**: `verification:read` for GET, `verification:write` for POST
- **Organization routes**: `organizations:read` for GET, `organizations:write` for POST/PUT
- **Security events**: `security:read` (applied at router level)

---

## Item 3: Container Image Scanning

### The Problem

Our application code is only part of the attack surface. The Docker images we run on contain operating system libraries, language runtimes, and system tools, any of which can have known vulnerabilities. A critical vulnerability in the Node.js runtime, the Alpine Linux base image, or the PostgreSQL server could be exploited even if our application code is perfect.

Previously, we had `npm audit` running on 4 services. We had no scanning of Docker images or Dockerfiles at all.

### What We Built

A four-job CI pipeline in GitHub Actions:

**Job 1: Root Workspace Audit**
Runs `npm audit --audit-level=high` on the monorepo root `package.json`. Catches vulnerabilities in shared development dependencies (build tools, testing frameworks, linters).

**Job 2: Service-Level Audit (16 services)**
A matrix job that runs `npm audit` independently on each of the 16 services. This catches service-specific vulnerabilities. Each service is audited in parallel, and the matrix uses `fail-fast: false` so all services are checked even if one has findings.

Services audited: identity, binding, authorization, gateway, monitoring, reputation, graphql, anomaly-detection, audit-storage, verifier, zk, tee-attestation, escrow, chatbot, agent-registry, org-webhook.

**Job 3: Trivy Configuration Scan**
Scans all Dockerfiles and docker-compose files for security misconfigurations:
- Running containers as root
- Exposed ports that shouldn't be exposed
- Missing health checks
- Use of `latest` tags instead of pinned versions
- Insecure default configurations

This job fails the build on CRITICAL or HIGH findings, acting as a gate.

**Job 4: Trivy Image Scan**
Scans the four base images we use in production:
- `node:20-alpine` (application runtime)
- `postgres:16-alpine` (database)
- `redis:7-alpine` (cache and session store)
- `nginx:alpine` (reverse proxy)

Each image is checked against the Trivy vulnerability database for known CVEs. This catches vulnerabilities in system libraries (OpenSSL, musl libc, busybox, etc.) that npm audit cannot see.

### When It Runs

- **Every push to main**: catches issues before they reach production
- **Every pull request to main**: catches issues during code review
- **Monday 6:00 AM UTC**: weekly start-of-week scan catches newly disclosed vulnerabilities
- **Thursday 6:00 AM UTC**: mid-week scan reduces the window between disclosure and detection

### Why Trivy?

Trivy (by Aqua Security) is the industry standard open-source scanner for container images, used by AWS, Google Cloud, and GitHub itself. It maintains a vulnerability database updated multiple times daily, covers CVEs across all major Linux distributions and language ecosystems, and integrates natively with GitHub Actions. It is free, open-source, and requires no account or API key.

---

## Item 4: Identity Service Decomposition

### The Problem

The identity service is the platform's largest service by far. It handles 8 distinct areas of functionality across 78+ API endpoints:

1. **Authentication** (signup, login, 2FA, password management, sessions)
2. **Agent management** (registration, updates, deletion, search)
3. **DID operations** (resolution, document retrieval)
4. **Credential management** (issuance, revocation, verification)
5. **Webhook management** (registration, delivery, health tracking)
6. **Organization management** (creation, updates, API keys)
7. **Verification workflows** (trust verification, status checks)
8. **Security events** (audit logging, event queries)

This creates several problems:

**Single point of failure.** If the identity service crashes, every feature goes down simultaneously. A bug in webhook delivery can take down user authentication.

**Scaling bottleneck.** Agent lookups are read-heavy and high-volume. Authentication is write-heavy and security-critical. Webhook delivery is I/O-heavy with retry queues. These have fundamentally different scaling needs, but they're all in one process competing for the same CPU and memory.

**Deployment risk.** Any change to any of these 8 areas requires redeploying the entire service. A minor webhook fix triggers a full restart that affects authentication.

**Code complexity.** 11 route files, 6 middleware files, 5 service modules, and 13 database models in a single service make the codebase harder to understand, test, and maintain.

### What We're Building (3 Phases)

The decomposition splits the identity service into three focused services:

| Service | Port | Responsibility | Scaling Profile |
|---------|------|----------------|-----------------|
| **Identity** (existing) | 3001 | Auth, 2FA, sessions, preferences | Write-heavy, security-critical |
| **Agent Registry** (new) | 3015 | Agents, DIDs, verification, credentials | Read-heavy, high-volume |
| **Org & Webhook** (new) | 3016 | Organizations, webhooks, security events | I/O-heavy, queue-based |

All three services share the same database (`dat_identity`) through Prisma, ensuring data consistency without requiring inter-service communication for basic operations.

### Phase 1 (Completed)

Phase 1 establishes the foundation without changing any existing behavior:

**Shared Package (`@dat/identity-common`)**
A library of common middleware used by all three services. Instead of duplicating code, each service imports from the shared package. This includes:
- Error handling (consistent error codes and HTTP responses)
- Authentication middleware (API key validation, session checking)
- Security middleware (CSP headers, path traversal protection, request sanitization)
- Scope enforcement (the new API key scoping system)

The authentication middleware uses dependency injection: each service provides its own database client and session storage, and the middleware operates against those. This avoids tight coupling between services.

**Service Skeletons**
Two new Express applications (`agent-registry-service` on port 3015, `org-webhook-service` on port 3016) with:
- Full security middleware stack (Helmet, CORS, rate limiting, CSP)
- Health check endpoints with database connectivity verification
- Docker configuration (Dockerfile, compose entries, production overrides)
- Prisma configuration sharing via symlinks to the identity service schema

Currently, these services only respond to health checks. All API traffic continues to flow through the identity service as before.

**Infrastructure Preparation**
- Docker Compose updated with both new services (256MB memory, 0.5 CPU each)
- Nginx configuration annotated with Phase 2 routing comments
- GitHub Actions security scanning updated to include the new services

### Phase 2 (Future)

Migrate actual route files from the identity service to the new services. The API URLs remain unchanged (nginx routes based on URL prefix). This phase requires:
- Copying route files and adapting imports
- Updating nginx to proxy agent/DID/verification/credential routes to port 3015
- Updating nginx to proxy organization/webhook/security routes to port 3016
- Running the full E2E test suite (84 tests) to verify no regressions

### Phase 3 (Future)

Remove the migrated routes from the identity service, leaving it focused solely on authentication. Final verification with full E2E test suite.

### Why Not Migrate Everything at Once?

Phased decomposition is safer. Phase 1 is completely zero-risk: it adds new code without changing existing behavior. If anything goes wrong, we revert two new services that aren't serving traffic yet. Phase 2 can be tested incrementally (one route group at a time) with nginx as the traffic switch. Phase 3 is cleanup.

Attempting all three phases simultaneously would mean rewriting routing, moving code, updating infrastructure, and debugging issues all at once, with no stable intermediate state to fall back to.

---

## Security Score Impact

Based on the scoring methodology in `docs/SECURITY-AUDIT.md`:

| Category | Before | After | Change |
|----------|--------|-------|--------|
| Authentication | 9.5/10 | 10/10 | Password history closes the last gap |
| Authorization | 8.5/10 | 9.5/10 | Granular scopes enforce least privilege |
| Supply Chain | 8/10 | 9.5/10 | Container + dependency scanning |
| Architecture | 8.5/10 | 9/10 | Decomposition reduces blast radius |
| **Overall** | **9.0/10** | **9.5/10** | |

### Remaining Gaps (not addressed in this update)

- **P3: PostgreSQL single instance** (8 databases sharing 512MB/1 CPU). Addressed by future horizontal scaling or managed database migration.
- **Identity decomposition Phases 2-3**. Route migration and nginx rerouting.
- **Login minimum password length** remains 6 characters for backward compatibility with existing accounts created before the stronger policy was enforced.

---

## Technical Details

### Database Changes

One new table added to the `dat_identity` database:

```
password_history
├── id           (UUID, primary key)
├── userId       (FK → users.id, cascade delete)
├── passwordHash (PBKDF2-SHA512 hash string)
├── createdAt    (timestamp, default now())
└── INDEX(userId, createdAt)
```

Applied via `prisma db push` with zero downtime (additive schema change, no data migration needed).

### New Files Created

```
src/services/identity/src/middleware/scopes.ts    — scope definitions, expansion, middleware
src/shared/identity-common/                       — shared package (6 files)
  ├── src/auth.ts                                 — DI-based auth middleware
  ├── src/errors.ts                               — error handling
  ├── src/scopes.ts                               — scope system
  ├── src/security.ts                             — security middleware
  ├── src/index.ts                                — barrel exports
  └── package.json + tsconfig.json
src/services/agent-registry/                      — new service (7 files)
  ├── src/index.ts                                — Express app
  ├── src/lib/prisma.ts                           — database client
  ├── src/routes/health.ts                        — health endpoint
  └── Dockerfile + package.json + tsconfig.json
src/services/org-webhook/                         — new service (7 files)
  ├── src/index.ts                                — Express app
  ├── src/lib/prisma.ts                           — database client
  ├── src/routes/health.ts                        — health endpoint
  └── Dockerfile + package.json + tsconfig.json
```

### Modified Files

```
src/services/identity/prisma/schema.prisma        — PasswordHistory model
src/services/identity/src/routes/auth.ts           — password history + scopes endpoint
src/services/identity/src/routes/agents.ts         — scope enforcement + new endpoints
src/services/identity/src/routes/credentials.ts    — scope enforcement
src/services/identity/src/routes/webhooks.ts       — scope enforcement
src/services/identity/src/routes/verification.ts   — scope enforcement
src/services/identity/src/routes/organizations.ts  — scope enforcement
src/services/identity/src/routes/securityEvents.ts — scope enforcement
src/services/identity/src/middleware/auth.ts        — apiKeyScopes, apiKeyType
src/services/identity/src/services/agentService.ts — scoped key generation
.github/workflows/security.yml                     — 4-job scanning pipeline
docker-compose.yml                                 — 2 new services
docker-compose.prod.yml                            — production overrides
infrastructure/nginx/nginx.conf                    — Phase 2 routing comments
```

---

## Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Password history frustrates users | Low | Low | 5-password window is reasonable; clear error messages explain why |
| Legacy API keys break with scoping | None | N/A | Automatic expansion preserves full access for existing keys |
| Trivy false positives block builds | Medium | Low | Image scan uses `continue-on-error`; only config scan is blocking |
| New services cause resource contention | None (Phase 1) | N/A | Services are defined but not started; no resource usage until Phase 2 |
| Shared package creates coupling | Low | Medium | Dependency injection prevents tight coupling; each service owns its database client |

---

## Verification

### Password History
- Change password successfully, then attempt to change back to the original. Expected: 400 error with "password recently used" message.
- Change password 6 times in sequence. Expected: the 1st password is accepted again (it falls outside the 5-password window).
- New user signup, then immediately attempt to change to the same password. Expected: rejected (initial password is seeded into history).

### API Key Scoping
- Existing agent keys with `["read", "write"]` continue to access all endpoints (backward compatibility).
- New key generated with `["agents:read"]` can GET agent data but receives 403 on POST/PUT/DELETE agent endpoints.
- Organization and session keys bypass scope checks entirely (full access).
- `GET /api/v1/auth/scopes` returns all 15 scopes organized by category.

### Container Scanning
- Push a commit to main and verify 4 jobs run in GitHub Actions: root-audit, service-audit (16 services), trivy-config-scan, trivy-image-scan (4 images).
- Scheduled runs appear in Actions tab on Monday and Thursday mornings.

### Identity Decomposition
- New services are defined in docker-compose.yml but not required to be running.
- `@dat/identity-common` package compiles with `tsc` and exports all expected modules.
- Identity service continues to serve all 78+ endpoints as before (no routes migrated yet).
- Health endpoints respond when new services are optionally started.
