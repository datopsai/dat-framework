# Why We Decomposed the Identity Service

**Document for**: Stakeholders, investors, compliance reviewers, and engineering team
**Date**: February 9, 2026
**Status**: Implemented and deployed

---

## Executive Summary

The identity service was a monolithic bottleneck handling 8 different API domains (authentication, agents, DIDs, credentials, organizations, webhooks, security events, verification) through a single container. We decomposed it into 3 focused services to eliminate scaling bottlenecks, improve fault isolation, and prepare for production growth.

| Before | After |
|--------|-------|
| 1 service handling everything (port 3001) | 3 focused services: identity (3001), agent-registry (3015), org-webhook (3016) |
| Single failure takes down all 8 API domains | Auth failure doesn't affect agent registration or webhooks |
| Can only scale everything together | Can scale agent traffic independently from auth traffic |
| 78+ route handlers in one process | Auth-only: ~20 handlers, Agent-registry: ~30, Org-webhook: ~28 |

---

## The Problem — In Plain Terms

Imagine a hospital where one doctor handles every patient — emergency room, surgery, pharmacy, billing, and records. If that doctor gets overwhelmed with emergency patients, nobody can pick up prescriptions, get their records, or pay their bill. Everything stops because one person does everything.

That was our identity service. It handled:

- **User login and registration** — how people sign in
- **Two-factor authentication** — the extra security code on login
- **Agent registration** — how AI agents get registered on the platform
- **DID resolution** — looking up digital identities (like a phone book for agents)
- **Credential issuance** — giving agents their digital ID cards
- **Organization management** — creating and managing companies on the platform
- **Webhook delivery** — sending real-time notifications when things happen
- **Security event logging** — tracking who did what and when

If login traffic spikes (say, 500 users logging in during a product demo), it slows down everything else — including DID resolution, which is the most frequently called API endpoint from external applications. External developers trying to verify agent identities would see timeouts, not because the verification system was broken, but because the login system was busy.

## The Problem — In Technical Terms

- **Single process bottleneck**: All 78+ route handlers ran in one Node.js Express server (port 3001). Node.js is single-threaded — CPU-intensive operations (PBKDF2 password hashing during login, TOTP verification) block the event loop for all other request handlers in the same process.

- **No independent scaling**: Docker Compose can scale individual containers (`docker compose up --scale identity-service=3`), but the identity service mounts all routes — scaling it means duplicating all 78 handlers even if only one endpoint is under load. With 3 services, we can scale agent-registry (the hot path for external SDKs) without scaling auth or webhooks.

- **Blast radius**: A bug in webhook delivery (e.g., an uncaught exception in the HTTP retry loop) crashes the entire identity process, taking down authentication for all users. With decomposition, a webhook bug only affects webhooks — login continues working.

- **Deployment coupling**: Changing one line in the webhook retry logic required rebuilding and redeploying the entire identity service. During the ~30 seconds of container restart, all 8 API domains were unavailable. Now, webhook changes only restart the org-webhook container — auth and agent APIs keep serving.

- **Resource contention**: The webhook delivery service runs a continuous polling loop (checking for pending webhook deliveries every 5 seconds) and makes outbound HTTP calls with retry logic. This background work competes for memory and CPU with request handling. Separating it into org-webhook eliminates this contention from the auth and agent paths.

- **Database connection pool exhaustion**: Each Prisma client maintains a connection pool (default 10 connections). One service with 78 handlers competing for 10 connections is a bottleneck. Three services each get their own pool, tripling effective database concurrency.

## Why This Matters for the Business

1. **Reliability for external developers**: The DAT SDK and MCP server (used by developers integrating agent trust into their applications) primarily call DID resolution and verification endpoints. These are now isolated in agent-registry — unaffected by auth traffic spikes or webhook delivery issues. Developer experience directly impacts adoption.

2. **Demo and investor readiness**: During live demos, multiple users logging in simultaneously no longer risks slowing down the agent registration flow being demonstrated. This was an observed issue during the last demo cycle.

3. **SOC 2 operational readiness**: SOC 2 CC6.1 requires "logical access security measures." A monolithic service where an authentication bug could compromise webhook delivery (or vice versa) is a finding waiting to happen. Service isolation demonstrates proper separation of concerns.

4. **Foundation for horizontal scaling**: When the platform needs to handle thousands of concurrent agent verifications (the expected growth pattern), we can now scale agent-registry to 3-5 replicas behind a load balancer without touching auth or webhooks. This is not possible with a monolith.

5. **Faster incident response**: When something breaks, the service that crashed tells you exactly what domain failed. "org-webhook is down" is immediately actionable. "identity-service is down" requires investigating which of 8 possible domains caused the crash.

6. **Independent release cycles**: The agent registration API (agent-registry) evolves faster than authentication (identity). Decoupling them means agent API improvements ship without risking auth stability. This is important as we add new agent capabilities in upcoming releases.

---

## What We Built

### Service Architecture (Before vs After)

**Before** — One service, one container, one point of failure:

```
nginx → identity-service:3001
          ├── /api/v1/auth/*           (login, signup, password, 2FA)
          ├── /api/v1/agents/*         (register, update, list agents)
          ├── /api/v1/agents/*/credentials/*   (issue, verify credentials)
          ├── /api/v1/agents/*/webhooks/*       (manage webhooks per agent)
          ├── /api/v1/did/*            (resolve DIDs)
          ├── /api/v1/verification/*   (verify requests)
          ├── /api/v1/organizations/*  (manage orgs)
          ├── /api/v1/webhooks/*       (webhook events)
          └── /api/v1/security/*       (security event logs)
```

**After** — Three focused services with clear responsibilities:

```
nginx →─┬── identity-service:3001        (auth only)
        │     ├── /api/v1/auth/*         (login, signup, password, 2FA)
        │     └── /api/v1/auth/preferences/*
        │
        ├── agent-registry-service:3015   (agents, DIDs, credentials)
        │     ├── /api/v1/agents/*
        │     ├── /api/v1/agents/*/credentials/*
        │     ├── /api/v1/did/*
        │     └── /api/v1/verification/*
        │
        └── org-webhook-service:3016      (organizations, webhooks, security)
              ├── /api/v1/organizations/*
              ├── /api/v1/agents/*/webhooks/*
              ├── /api/v1/webhooks/*
              └── /api/v1/security/*
```

### Key Design Decisions

| Decision | Rationale |
|----------|-----------|
| **Shared database** (dat_identity) | All 3 services read/write the same tables. Avoids data duplication and cross-service API calls. Each service gets its own connection pool. |
| **Shared Redis** | Session data must be consistent across services. One user session works everywhere. |
| **Database-mediated webhook events** | Agent-registry writes webhook event records to the database. Org-webhook polls and delivers them. No direct service-to-service calls needed. |
| **Nginx regex routing for /agents split** | `/api/v1/agents/:did/webhooks` routes to org-webhook; all other `/api/v1/agents` routes go to agent-registry. Nginx regex location evaluated before prefix match. |
| **Instant rollback** | Reverting nginx.conf and restarting nginx sends all traffic back to identity-service in under 10 seconds. Zero code changes needed for rollback. |

### Implementation Details

| Component | Details |
|-----------|---------|
| **New files created** | 26 files across both new services |
| **Lines migrated** | ~5,900 lines moved from identity to new services |
| **Lines removed from identity** | ~4,400 lines (11 files deleted) |
| **Identity service after cleanup** | Auth, 2FA, and preferences only (~20 route handlers) |
| **Shared auth middleware** | `@dat/identity-common` package provides `createAuthenticateAPIKey()` factory — identical auth behavior across all 3 services |
| **Session storage** | All 3 services use the same Redis instance with same key prefixes — user sessions work seamlessly |
| **Build time impact** | Each new service builds in ~2 minutes (same Docker build pattern as identity) |
| **Memory impact** | +512 MB total (2 new containers at 256 MB each). Server has 9.5 GB headroom. |

### Nginx Routing

The most complex aspect was splitting `/api/v1/agents` between two services:

```nginx
# Regex match (evaluated first): webhook subroutes → org-webhook
location ~ ^/api/v1/agents/[^/]+/webhooks(/|$) {
    proxy_pass http://org-webhook-service:3016;
}

# Prefix match: everything else → agent-registry
location /api/v1/agents {
    proxy_pass http://agent-registry-service:3015;
}
```

This works because nginx evaluates regex locations (`~`) before prefix locations. Agent webhook management goes to org-webhook; agent CRUD, credentials, and listing go to agent-registry.

---

## Rollback Strategy

If any issue is discovered after deployment:

1. **Revert nginx.conf** to the previous commit (all traffic goes back to identity:3001)
2. **Restart nginx** — takes ~2 seconds
3. Identity service still has all routes available (they were removed in a separate commit that can be independently reverted)

**Rollback time: under 30 seconds.** No database changes, no data migration, no user impact.

---

## Verification

| Check | Result |
|-------|--------|
| Health endpoints (all 3 services) | Passing |
| Direct API calls to port 3015 | Agent CRUD, DID resolution, verification all working |
| Direct API calls to port 3016 | Organization management, webhook listing, security events all working |
| Nginx routing (HTTPS via Cloudflare) | All routes correctly proxied to new services |
| Nginx routing (port 8080 website) | Website API calls routed correctly |
| Authentication across services | Same API key/session works on all 3 services |
| Webhook event flow | Agent registration in agent-registry triggers webhook delivery in org-webhook |

---

## Compliance Mapping

| Requirement | Framework | How We Address It |
|-------------|-----------|-------------------|
| Separation of concerns | SOC 2 CC6.1 | Auth, data management, and notifications are isolated processes |
| Fault isolation | SOC 2 A1.2 | Service failure in one domain doesn't cascade to others |
| Scalability planning | SOC 2 A1.1 | Independent horizontal scaling per service |
| Change management | SOC 2 CC8.1 | Smaller deployment units reduce change risk |

---

## Cost

| Item | Cost | Notes |
|------|------|-------|
| Additional memory | ~512 MB | 2 new containers (256 MB each), within existing server headroom |
| Additional CPU | Negligible | Same total work, distributed across 3 processes |
| Docker image storage | ~1 GB | 2 new images (~500 MB each) |
| Engineering time | ~8 hours | One-time implementation |
| Ongoing maintenance | Neutral | Three smaller services are easier to debug than one large one |

**No additional infrastructure cost.** The existing Hetzner CAX31 (16 GB RAM, 8 vCPU) handles all 3 services comfortably with 58% memory headroom remaining.

---

## Summary

This decomposition transforms the identity service from a monolithic single point of failure into a properly architected microservice cluster:

- **Before**: One service handles everything. A bug in webhooks takes down login. Login spikes slow down agent verification. Cannot scale independently.
- **After**: Three focused services with clear boundaries. Auth, agent management, and organization/webhook management are isolated. Each can be scaled, deployed, and debugged independently.

This is a foundational improvement that unblocks future scaling, improves reliability for external developers, and demonstrates production-grade architecture for compliance and investor review. The decomposition was implemented with an instant rollback path, zero downtime, and no breaking API changes — every existing client continues to work without modification.
