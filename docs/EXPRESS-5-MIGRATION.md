# Express 4 to 5 Migration: Justification, Issues, and Fixes

## Table of Contents

- [Executive Summary (Non-Technical)](#executive-summary-non-technical)
- [Executive Summary (Technical)](#executive-summary-technical)
- [What Is Express?](#what-is-express)
- [Why We Upgraded](#why-we-upgraded)
- [Migration Scope](#migration-scope)
- [Breaking Changes Encountered](#breaking-changes-encountered)
  - [1. req.params Type Change](#1-reqparams-type-change)
  - [2. req.query Is Read-Only](#2-reqquery-is-read-only)
  - [3. trust proxy Required Behind Reverse Proxy](#3-trust-proxy-required-behind-reverse-proxy)
  - [4. Helmet v8 Type Resolution](#4-helmet-v8-type-resolution)
  - [5. Third-Party Middleware Type Incompatibility](#5-third-party-middleware-type-incompatibility)
  - [6. Zod SafeParseReturnType Narrowing](#6-zod-safeparsereturntype-narrowing)
  - [7. npm Workspace Hoisting in Docker](#7-npm-workspace-hoisting-in-docker)
  - [8. Service Startup Timing](#8-service-startup-timing)
- [Workarounds Still in Place](#workarounds-still-in-place)
- [Commits](#commits)
- [Verification](#verification)
- [Rollback Plan](#rollback-plan)
- [Comparison with Previous Migrations](#comparison-with-previous-migrations)

---

## Executive Summary (Non-Technical)

Express is the web server software that powers every one of our 16 services. Think of it as the front desk of a hotel — every request that comes in (a user logging in, an agent registering, a trust score being checked) passes through Express first, which directs it to the right department.

We upgraded from Express version 4 (released in 2014) to Express version 5 (released in 2025). Here's why:

**The old version had a known security weakness.** Express 4's URL matching system could be tricked by attackers into freezing the server — like a hotel doorman who can be paralyzed by a specially crafted fake ID. Express 5 replaces that system entirely with one that can't be tricked.

**The old version couldn't catch certain errors automatically.** If a developer forgot to add error-catching code to a request handler, Express 4 would let the entire service crash. Express 5 catches those errors automatically — like adding safety nets under every tightrope walker, not just the ones who remembered to ask.

**The old version is being retired.** The Express team has shifted all development to version 5. Staying on version 4 means gradually losing access to security patches and community support.

**The migration was harder than expected.** What looked like a straightforward upgrade turned into 8 separate issues that required 7 rounds of building and testing before everything worked. All issues are now resolved, documented here for future reference, and the platform is running smoothly.

**Bottom line:** This was a proactive security and reliability upgrade. All 16 services are running on Express 5 with zero data loss and zero downtime.

---

## Executive Summary (Technical)

We upgraded all 16 microservices from Express 4.18 to Express 5.2. Express 5 is the first major release since Express 4 in 2014 — over a decade of accumulated breaking changes. The upgrade required 8 distinct fixes across 50+ files, 10 commits, and 7 iterative Docker build/deploy attempts before all services ran cleanly on the VPS.

**Key numbers:**
- 16 services migrated
- 50+ files modified
- 10 commits over 2 sessions
- 7 VPS build iterations to resolve all issues
- 0 downtime (rolling restarts)

---

## What Is Express?

**Non-technical:** Express is a web server framework — software that listens for incoming network requests and sends back responses. Think of it as the postal service for our platform:

1. A request arrives (someone sends a letter)
2. Express reads the address (URL) and figures out which department handles it (routing)
3. The request passes through security checks (middleware — like metal detectors)
4. The right handler processes the request and sends back a response (delivery)

Every single API call to our platform — user login, agent registration, trust score lookup, credential verification — flows through Express. It runs in all 16 of our microservices.

**Technical:** Express is a minimalist HTTP framework for Node.js. In our architecture, each microservice is an Express application that:
- Listens on a dedicated port (3001–3016)
- Applies middleware in order: helmet → CORS → rate limiting → body parsing → cookie parsing → auth → routes → error handlers
- Routes requests to handler functions using URL pattern matching
- Sits behind nginx, which reverse-proxies requests to the correct service

Express is the most critical shared dependency in our stack — it handles every HTTP request before our business logic sees it.

---

## Why We Upgraded

### Non-Technical Reasons

1. **Security vulnerability eliminated.** The old version used a URL matching system that could be exploited by attackers to freeze the server (called a ReDoS attack). Patches existed, but the fundamental weakness remained. Express 5 uses a completely redesigned system that eliminates this class of attack entirely.

2. **Automatic crash prevention.** When something goes wrong processing a request, it needs to be handled gracefully. In Express 4, if a developer missed adding error-handling code, a single bad request could crash the entire service. Express 5 handles this automatically — a safety net for all 252 request handlers in our platform.

3. **Staying on supported software.** Express 4's last release was December 2025. The team's focus has fully shifted to Express 5. Upgrading now means we control the timeline rather than being forced to upgrade in response to an emergency.

### Technical Reasons

| Factor | Express 4 | Express 5 |
|--------|-----------|-----------|
| Maintenance | Maintenance mode, EOL approaching | Actively developed |
| ReDoS vulnerability | `path-to-regexp@0.1.x` — patched but architecturally vulnerable | `path-to-regexp@8.x` — ReDoS-proof by design |
| Promise support | Manual `next(err)` required for async errors | Async errors auto-caught and forwarded to error handler |
| req.query | Mutable, configurable parser | Read-only getter (safer) |
| Dependencies | Bundled body-parser with historical CVEs | Separate, modern dependency tree |
| TypeScript | @types/express@4 | @types/express@5 (breaking changes) |

---

## Migration Scope

### Package Changes (root package.json)

```json
{
  "dependencies": {
    "express": "^5.1.0"
  },
  "overrides": {
    "@types/express": "^5.0.6",
    "@types/express-serve-static-core": "^5.0.0"
  }
}
```

**Non-technical:** The `overrides` section forces all our software to use the Express 5 type definitions. Without it, some tools would still think we were on Express 4, causing confusing errors.

**Technical:** The `overrides` are critical — without them, npm resolves Express 4 types even with Express 5 installed, because third-party packages (helmet, cors, compression) still declare `@types/express@^4` as a peer dependency.

### Services Modified

All 16: identity (3001), binding (3002), authorization (3003), gateway (3004), monitoring (3005), reputation (3006), graphql (3007), anomaly-detection (3008), audit-storage (3009), verifier (3010), zk (3011), tee-attestation (3012), escrow (3013), chatbot (3014), agent-registry (3015), org-webhook (3016).

---

## Breaking Changes Encountered

### 1. req.params Type Change

**Non-technical:** When a user visits a URL like `/agents/abc123`, the `abc123` part is called a "parameter." Express 4 guaranteed this would always be a simple text value. Express 5 says it could be either a single text value or a list of values. Since our code always expects a single value, all 104 places that read URL parameters suddenly had type errors — like a form that expects a single name but is told it might receive a list of names.

**Technical:**

**Error:** `Type 'string | string[]' is not assignable to type 'string'` on any `req.params.someParam` usage.

**Cause:** Express 5's `@types/express-serve-static-core` changed `ParamsDictionary` from `{ [key: string]: string }` to `{ [key: string]: string | string[] }`. This breaks ~104 usages across all services.

**Fix:** Postinstall script in root `package.json` patches the type definition at install time:

```bash
find . -path '*/node_modules/@types/express-serve-static-core/index.d.ts' \
  -exec sed -i.bak 's/\[key: string\]: string | string\[]/[key: string]: string/' {} \; \
  -exec rm -f {}.bak \;
```

**Why not cast everywhere?** Adding `as string` to 104 locations would be noisy and fragile. The postinstall patch is one line, and Express 5's path-to-regexp v8 never actually produces array params for our route patterns (no wildcards or repeated params).

**Lesson:** When upstream types are wrong for your use case, a targeted postinstall patch is cleaner than hundreds of inline casts.

---

### 2. req.query Is Read-Only

**Non-technical:** Our security system inspects and cleans up any data sent through URL parameters (like `?search=<script>alert('hack')</script>`). In Express 4, we could directly overwrite the dirty data with clean data. Express 5 made this data read-only — like a sealed envelope you can read but not rewrite. We had to change our approach: instead of replacing the entire envelope, we now erase and rewrite individual fields inside it.

**Technical:**

**Error:** `Cannot set property query of #<IncomingMessage> which has only a getter`

**Cause:** Express 5 changed `req.query` from a writable property to a getter (computed from the URL on each access). Our `sanitizeRequest` middleware was doing:

```typescript
// BROKEN in Express 5
req.query = sanitizedQuery;
```

**Fix:** Mutate the query object's values in-place instead of reassigning:

```typescript
// WORKS in Express 5
if (req.query && typeof req.query === 'object') {
  for (const key of Object.keys(req.query)) {
    const value = (req.query as Record<string, any>)[key];
    if (typeof value === 'string') {
      (req.query as Record<string, any>)[key] = sanitizeString(value);
    }
  }
}
```

**Files changed:** `src/shared/identity-common/src/security.ts`, `src/services/identity/src/middleware/security.ts`

**Lesson:** Express 5 makes several request properties read-only. Always mutate in-place rather than reassign `req.query`, `req.params`, etc.

---

### 3. trust proxy Required Behind Reverse Proxy

**Non-technical:** Our services don't talk directly to the internet — they sit behind a gatekeeper called nginx (a reverse proxy). When a user makes a request, nginx receives it first and forwards it to the right service. The service needs to know the original user's IP address, not nginx's address. Express 4 would guess. Express 5 demands you explicitly say "I'm behind a proxy, trust it." Without this setting, our rate limiter (which prevents abuse by tracking IP addresses) would see all requests as coming from the same address (nginx) and block everyone.

**Technical:**

**Error:** `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` from express-rate-limit v8.

**Cause:** express-rate-limit v8 validates that if `X-Forwarded-For` headers are present, `trust proxy` must be enabled. All our services sit behind nginx, which adds these headers. Express 4 was lenient about this; Express 5 + rate-limit v8 is not.

**Fix:** Added to all 16 services:

```typescript
const app = express();
app.set('trust proxy', 1); // Behind nginx reverse proxy
```

The value `1` means "trust the first proxy" — correct for our single-nginx architecture.

**Lesson:** Any Express app behind a reverse proxy should set `trust proxy`. Without it, `req.ip` returns the proxy's IP instead of the client's, cookies with `secure: true` may not be set correctly, and rate limiting uses the wrong IP.

---

### 4. Helmet v8 Type Resolution

**Non-technical:** Helmet is a security add-on that protects our services by setting protective HTTP headers (like putting locks on all the doors and windows). Helmet upgraded to version 8 alongside Express 5. The new version changed the format of its instruction manual (type definitions). Five of our services use an older reading format and couldn't understand the new manual. We wrote a small script that converts the manual to the older format automatically during installation.

**Technical:**

**Error:** `Cannot find module 'helmet'` (TypeScript compilation, not runtime).

**Cause:** Helmet v8 ships type definitions only as `index.d.cts` and `index.d.mts` — there is no `index.d.ts`. TypeScript's `moduleResolution: "node"` (used by our 5 CJS services) can only resolve `.d.ts` files, not `.d.cts`.

**Attempted fix:** Change `moduleResolution` to `"bundler"`. Failed because `"bundler"` requires `"module"` to be ES2015+ (error TS5095), and our CJS services use `"module": "commonjs"`.

**Final fix:** Postinstall script copies the type file:

```bash
for d in $(find . -path '*/node_modules/helmet' -type d); do
  [ -f "$d/index.d.cts" ] && [ ! -f "$d/index.d.ts" ] && cp "$d/index.d.cts" "$d/index.d.ts"
done
```

**Affected services (CJS):** gateway, chatbot, audit-storage, anomaly-detection, graphql. The other 11 ESM services use `moduleResolution: "nodenext"` which can resolve `.d.cts` natively.

**Lesson:** Libraries dropping `.d.ts` files is an emerging pattern. If you have CJS services with `moduleResolution: "node"`, you may need postinstall workarounds until you migrate to ESM.

---

### 5. Third-Party Middleware Type Incompatibility

**Non-technical:** Our services use several add-on tools (like compression to speed up responses, cookie handling for user sessions, and rate limiting to prevent abuse). These tools were built expecting Express 4's interface. Even though they work fine with Express 5 at runtime, their instruction manuals (type definitions) still reference Express 4, causing our type-checking system to flag false errors. We added temporary "trust me, this works" annotations that can be removed once each tool officially updates for Express 5.

**Technical:**

**Error:** Various type errors when passing middleware to `app.use()`.

**Cause:** These packages' `@types` still reference Express 4 types internally:
- `@types/compression`
- `@types/cookie-parser`
- `express-rate-limit` (built-in types)
- `@apollo/server` (`expressMiddleware`)

**Fix:** Cast to `any` at the usage site:

```typescript
app.use(compression() as any);
app.use(cookieParser(secret) as any);
app.use(limiter as any);
app.use(expressMiddleware(server, { context }) as any);
```

**Lesson:** After a major Express upgrade, expect 3–6 months before all middleware types catch up. Use `as any` casts with comments explaining why, so they can be removed when upstream updates land.

---

### 6. Zod SafeParseReturnType Narrowing

**Non-technical:** We use a tool called Zod to validate incoming data (making sure an email looks like an email, a number is actually a number, etc.). When validation fails, Zod returns the specific errors. Our code checks "did validation fail?" and then reads the error details. However, some of our services have relaxed type-checking settings that prevented the code from understanding this two-step logic. We added explicit hints so the code works regardless of the type-checking strictness level.

**Technical:**

**Error:** `Property 'error' does not exist on type 'SafeParseReturnType<...>'`

**Cause:** Not directly an Express 5 issue, but surfaced during the migration. Zod 3's `SafeParseReturnType` is a discriminated union. After `if (!parsed.success)`, TypeScript should narrow to the error branch. However, with `strict: false` and `strictNullChecks: false` (used by 5 CJS services), the narrowing doesn't work correctly.

**Fix:** Use `any` cast:

```typescript
// Before (broken under some tsconfig settings)
details: parsed.error.issues,

// After (works everywhere)
details: (parsed as any).error?.issues,
```

**Files changed:** `audit-storage/src/routes/audit.ts` (3 occurrences), `reputation/src/routes/signals.ts`, `disputes.ts`, `reputation.ts` (4 occurrences).

**Lesson:** If you have mixed strict/non-strict TypeScript configs, test type narrowing carefully after dependency upgrades.

---

### 7. npm Workspace Hoisting in Docker

**Non-technical:** Our platform is a monorepo — 16 services in one codebase that share common libraries. When we install dependencies, the package manager (npm) sometimes puts shared libraries in a central location (hoisting) and sometimes puts them in each service's own folder. This is unpredictable. When building our Docker containers, we assumed each service would have its own library folder — but sometimes it didn't exist because everything was in the central location. It's like expecting every office to have its own supply closet, but sometimes the building manager puts all supplies in one central room instead. We fixed this by always creating the folder (even if empty) so the build process never fails.

**Technical:**

**Error:** `COPY --from=deps /app/src/services/<name>/node_modules` — directory not found.

**Cause:** npm workspaces sometimes install packages at the service level (`src/services/<name>/node_modules/`) instead of hoisting to root (`node_modules/`). This is non-deterministic — it depends on version conflicts and peer dependencies. Docker COPY fails if the source path doesn't exist.

**Fix (two-part):**

1. Added `COPY --from=deps /app/src/services/<name>/node_modules` to both builder and runner stages in all 16 Dockerfiles.

2. Added `RUN mkdir -p src/services/<name>/node_modules` after `RUN npm install` in the deps stage, ensuring the directory always exists even when npm hoists everything to root.

```dockerfile
# deps stage
RUN npm install
RUN mkdir -p src/services/<name>/node_modules

# builder stage
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/services/<name>/node_modules ./src/services/<name>/node_modules

# runner stage
COPY --from=builder --chown=dat:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=dat:nodejs /app/src/services/<name>/node_modules ./src/services/<name>/node_modules
```

**Lesson:** In monorepo Docker builds with npm workspaces, always ensure service-level `node_modules` directories exist before COPY. Use `mkdir -p` as a safety net.

---

### 8. Service Startup Timing

**Non-technical:** When the platform starts up, services don't all become ready at the same instant. The chatbot service needs to register itself with the agent registry service to get its identity. Docker starts the chatbot after the agent registry's container launches — but launching a container is like turning the key in a car's ignition, not the same as the car being ready to drive. The chatbot was trying to talk to the agent registry before it finished starting up, like knocking on a store's door before it opens. We fixed this by making the chatbot try multiple times with increasing waits between attempts (knock, wait 3 seconds, knock again, wait 6 seconds, etc.) instead of giving up after one failed attempt.

**Technical:**

**Error:** `connect ECONNREFUSED 172.18.0.x:3015` — chatbot fails to register with agent-registry.

**Cause:** Docker Compose `depends_on: service_started` only waits for the container to start, not for the Express server inside to be listening. The chatbot tried to register with agent-registry before it finished initializing.

**Fix:** Added retry logic with exponential backoff to the chatbot's `DATAgentManager.initialize()`:

```typescript
const MAX_RETRIES = 5;
const BASE_DELAY_MS = 3000;

for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
  try {
    const response = await axios.post(..., { timeout: 10000 });
    // success — return
  } catch (error) {
    if (attempt < MAX_RETRIES) {
      await new Promise(resolve => setTimeout(resolve, BASE_DELAY_MS * attempt));
    }
  }
}
// All retries exhausted — degraded mode
```

**Lesson:** Inter-service registration at startup should always have retry logic. Docker Compose health checks (`condition: service_healthy`) can help but require the target service to have a working health endpoint with a healthcheck configured.

---

## Workarounds Still in Place

**Non-technical:** Several of the fixes above are temporary patches. They work perfectly, but they exist because third-party tools haven't yet updated to officially support Express 5. As each tool releases its Express 5 update, we can remove the corresponding patch. Think of them as temporary scaffolding — functional and safe, but intended to come down once the permanent structure is in place.

**Technical:** These workarounds should be removed when upstream packages update their types for Express 5:

| Workaround | Location | Remove When |
|-----------|----------|-------------|
| `postinstall` sed for ParamsDictionary | `package.json` | `@types/express-serve-static-core` ships `string` only |
| `postinstall` helmet .d.cts copy | `package.json` | CJS services migrate to ESM, or helmet ships `.d.ts` |
| `as any` for compression | 12 service index.ts | `@types/compression` supports Express 5 |
| `as any` for cookie-parser | 3 service index.ts | `@types/cookie-parser` supports Express 5 |
| `as any` for rate-limit | 8 service index.ts | `express-rate-limit` types support Express 5 |
| `as any` for Apollo expressMiddleware | graphql/index.ts | `@apollo/server` supports Express 5 |
| Zod `(parsed as any).error` | 7 route files | Services adopt `strict: true` or Zod 4 |

---

## Commits

| Commit | Description |
|--------|-------------|
| `e823d6c` | Initial migration: Express 4.18 to 5.2 across all 16 services |
| `59c44e9` | Fix postinstall script for Docker builds |
| `cdd75b8` | Add npm overrides to force @types/express@5 resolution |
| `bf271d7` | Inline postinstall patch for Express 5 types in Docker builds |
| `e9e8908` | Update helmet to v8 across all services |
| `63e2856` | Fix Zod safeParse type narrowing and helmet type resolution |
| `9793c1c` | Copy service-level node_modules in all Dockerfiles |
| `9b2b0df` | Ensure service-level node_modules dirs exist in Docker deps stage |
| `473a508` | Fix req.query readonly + add trust proxy for all services |
| `f760042` | Add retry logic to chatbot agent registration |

---

## Verification

**Non-technical:** After the migration, we verified that all 16 services are running correctly by checking their health status and running our full automated test suite. Everything passed.

**Technical:** After deployment, all 16 services pass health checks:

```bash
# All return HTTP 200
for port in 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010 3011 3012 3013 3014 3015 3016; do
  curl -sf http://localhost:$port/health && echo " :$port OK"
done
```

The E2E test suite (`./scripts/dat-e2e-full-test.sh`) validates all API endpoints function correctly.

---

## Rollback Plan

**Non-technical:** If we discover a critical problem, we can revert to Express 4 in about 10 minutes. Unlike the Prisma database migration, Express handles no persistent data — it's purely a code change. Rolling back is as simple as reverting the code and rebuilding, with no risk of data loss.

**Technical:** If critical issues are discovered:

1. Revert to the pre-migration commit: `git revert e823d6c..HEAD`
2. Rebuild all services: `docker compose build --parallel`
3. Restart: `docker compose up -d && docker compose restart nginx`

Express 4 and 5 are wire-compatible — the same HTTP requests work with both versions. No database migrations or data format changes are involved.

**Rollback time:** ~10 minutes (Docker rebuild + restart).

---

## Comparison with Previous Migrations

| Aspect | Prisma 5 to 7 | Express 4 to 5 |
|--------|--------------|----------------|
| Files changed | 135 | 50+ |
| Services affected | 9 | 16 |
| Database changes | Schema format changes | None |
| Binary dependencies | Eliminated Rust binary | None |
| Build iterations | 1 | 7 |
| Rollback complexity | Medium (Prisma client regeneration) | Low (code-only revert) |
| Risk level | Medium-High | Low-Medium |
| Actual time | ~6 hours | ~8 hours across 2 sessions |

**Non-technical:** The Express migration was less risky than the Prisma migration (no database changes, easy rollback), but it was more unpredictable — each time we built the services for production, a new issue appeared that didn't show up during local development. Seven rounds of build-fix-rebuild were needed before all 16 services ran correctly. This is typical when upgrading a framework that 16 services depend on — the first few builds shake out the obvious issues, and subsequent builds reveal edge cases specific to the production environment.

**Technical:** The Express migration was less risky but more iterative — each Docker build exposed a new issue that only manifested in the production build environment, not in local type-checking. The primary reason: TypeScript's `--noEmit` catches type errors, but Docker builds also involve npm workspace resolution, file system layout, and runtime behavior differences that only surface during actual container builds.
