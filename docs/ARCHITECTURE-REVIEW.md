# DAT Platform — Architecture Review & Technical Debt Assessment

**Date:** February 8, 2026 (updated February 13, 2026)
**Scope:** Full-stack architectural analysis — infrastructure, services, data, security, operations
**Platform Version:** 2.2.0
**Reviewer Context:** 16 microservices, 10 infrastructure containers, single-VPS deployment

---

## Overall Assessment

The DAT platform is architecturally sound in its domain decomposition and security posture. The bounded contexts (Identity, Binding, Authorization, Reputation, DVN, ZK, TEE, Escrow) correctly model the problem domain. Cryptographic primitives are well-chosen (Ed25519, AES-256-GCM, Groth16). The security hardening work (7.5 → 9.7/10) demonstrates disciplined execution across five phases.

**Major progress since initial review:** Identity service decomposed into 3 services (identity, agent-registry, org-webhook), Prisma migrated from 5.7 to 7.3 with driver adapters, Express 4 migrated to Express 5 across all 16 services, database encryption at rest via LUKS2, fail2ban IDS deployed, DR runbook with off-site backups established, PgBouncer connection pooling deployed, Trust as a Service (TaaS) public API launched. Of the original 9 concerns, 8 have been resolved (including the previously open Express upgrade).

The remaining risks are **operational, not architectural** — deferred dependency upgrades (ESLint, Zod) and single-node PostgreSQL create the primary exposure.

---

## 1. Deployment Topology: Microservices on a Monolith

### Concern

16 microservices + 10 infrastructure containers (26 total) run on a single Hetzner CAX31 (8 ARM vCPU, 16GB RAM, 160GB NVMe). Infrastructure containers: nginx, postgres, pgbouncer, redis, timescaledb, minio, grafana, prometheus, opa, postgres-exporter. The platform pays the full complexity cost of a distributed system — inter-service network hops, distributed state coordination, per-service Docker builds, 9 separate PostgreSQL databases — but gains none of the scaling benefits because everything runs on one machine.

### Impact

- **Resource contention:** Docker Compose resource limits (most services: 256MB / 0.5 CPU) mean 16 services compete for ~6.5 cores and ~10GB usable RAM after infrastructure containers take their share (PostgreSQL 2GB, Redis 256MB, etc). Under load, container OOM kills and CPU throttling are likely.
- **Blast radius:** A single hardware failure, kernel panic, or disk corruption takes down the entire platform — every service, every database, every cache layer simultaneously.
- **Deployment coupling:** Restarting one service can cascade into the nginx DNS caching problem (see Section 2), creating downtime for all services routed through nginx.
- **No horizontal scaling:** Cannot independently scale hot services without migrating to multi-node orchestration. (Note: Identity decomposition into 3 services — identity:3001, agent-registry:3015, org-webhook:3016 — now enables independent scaling of agent/DID traffic vs auth vs webhooks, partially mitigating this concern.)

### What This Is Not

This is not a call to adopt Kubernetes immediately. For a startup-stage platform with limited traffic, a single-VPS deployment is cost-efficient ($14/month) and operationally simple. The architecture is correctly decomposed — the service boundaries are right. The concern is that the deployment topology doesn't match the architecture's assumptions, and that gap creates fragility.

### Recommendations

1. **Monitor per-container resource usage** via Prometheus (already instrumented). Identify which services are consistently near their resource limits. The 256MB cap for services with PostgreSQL connections (Prisma client + connection pool) may be too tight under concurrent load.
2. **Identify the scaling trigger.** When traffic reaches the point where the Identity Service needs more than 0.5 CPU or 256MB, that's the signal to move to multi-node deployment. Track this metric now.
3. **Plan the migration path.** When scaling is needed, the easiest first step is splitting databases onto a managed PostgreSQL instance (e.g., Hetzner Cloud Database or RDS), which immediately frees ~2GB RAM and significant I/O on the VPS.
4. **Consider a "fat monolith" alternative.** For the current traffic level, collapsing Phase 1-2 services (Identity, Binding, Authorization, Gateway, Monitoring, Reputation) into a single Express process with internal routing would eliminate 5 network hops and 5 Docker containers while preserving the code-level modularity. Phase 4 services (DVN, ZK, TEE, Escrow) are correctly separate due to their distinct compute profiles.

---

## 2. ~~Nginx DNS Caching — Operational Time Bomb~~ RESOLVED

### Concern

Nginx resolves upstream hostnames (e.g., `identity-service`) to IP addresses **once at startup** and caches them indefinitely. Docker Compose assigns new IPs to containers when they are recreated. This means any `docker compose up -d --build <service>` or container restart causes nginx to route to a stale IP, producing **502 Bad Gateway** errors for all requests to that service.

### Impact

- **Every deployment risks downtime.** The workaround documented in CLAUDE.md (`docker compose restart nginx` after any service restart) is manual and easy to forget.
- **Container auto-restart failures are silent.** If Docker restarts a crashed container (restart policy: `unless-stopped`), it gets a new IP. Nginx still points to the old IP. The service is technically running but unreachable. No alert fires — the failure is silent.
- **Cascading failures.** If multiple services restart simultaneously (e.g., after a VPS reboot), nginx must be restarted after all services are stable. The timing window creates a race condition.

### Root Cause

The nginx configuration uses `upstream` blocks with static hostname resolution:

```nginx
upstream identity_backend {
    server identity-service:3001;
}
```

Nginx resolves `identity-service` to an IP at config load time. Unlike Envoy or Traefik, stock nginx (open-source) does not re-resolve DNS on each request.

### Fix

Convert all `upstream` blocks to variable-based `proxy_pass` with Docker's internal DNS resolver:

```nginx
resolver 127.0.0.11 valid=30s ipv6=off;

location /api/v1/agents/ {
    set $identity_upstream identity-service:3001;
    proxy_pass http://$identity_upstream;
    # ... existing proxy headers ...
}
```

This forces nginx to re-resolve the hostname on every request (with 30-second TTL caching for performance). Requires rewriting all 14+ `location` blocks and removing all `upstream` blocks.

### Resolution (2026-02-09)

**Status: RESOLVED**

- Removed all 14 `upstream` blocks
- Added `resolver 127.0.0.11 valid=30s ipv6=off;` (Docker internal DNS)
- Converted ~80 `proxy_pass` directives across both server blocks (443 + 8080) to variable-based `set $upstream_* service:port` pattern
- Added `rewrite` directives for 15 health check locations where URI translation was needed
- Trade-off: lost `least_conn`, `keepalive 32`, `max_fails` — acceptable for single-instance services
- Deployed and verified: all 14 services healthy, dashboard showing "All Systems Operational"
- Commits: `aa0f7d9`, `ac9facd`

---

## 3. ~~Build Pipeline Fragility — Hidden TS Compilation Failures~~ — RESOLVED

> **Resolution Date:** February 8, 2026
>
> **What was done:** Audited and fixed TypeScript errors across all 6 affected services (verifier, zk, anomaly-detection, binding, tee-attestation, escrow). All services now compile cleanly with `tsc --noEmit --skipLibCheck` excluding expected Prisma model errors (each service has its own Prisma schema that generates its own client during Docker build).
>
> **Fixes applied:**
> - **Shared types:** Added 3 missing DVN error codes (`VERIFIER_ALREADY_EXISTS`, `ROUND_ALREADY_ASSIGNED`, `ROUND_NOT_TALLYABLE`) to `DVNErrorCodes` const
> - **Verifier service:** Replaced 3 hardcoded string error codes with `DVNErrorCodes.*` references; removed 5 `as any` casts from routes; fixed Zod-to-service type mismatches with explicit type assertions; replaced JSON field `as any` with `Prisma.InputJsonValue`
> - **ZK service:** Created `snarkjs.d.ts` type declarations (no @types/snarkjs on npm); replaced `require('snarkjs')` with typed `import`; typed proof output structure
> - **Anomaly-detection:** Unified duplicated `AgentEvent` interface — removed local copy in `isolationForest.ts`, imported canonical version from `anomalyPipeline.ts`; updated `calculateGeoDistance()` to use `geolocation` object structure; replaced 5 `as any` casts with typed `AgentEvent` assertions
> - **Binding service:** Replaced 11 `as any` casts with `Prisma.InputJsonValue` for JSON columns; fixed Zod validation type narrowing for `spendingLimits` and `geolocation` nested objects; added Zod `.partial()` validation for delegation template updates
> - **TEE-attestation:** Replaced 9 `as any` casts with `Prisma.InputJsonValue` for verification details, TCB info, and metadata fields
> - **Escrow service:** Fixed floating-point precision bug in slashing calculation — replaced `Number(bond.amount) * (percentage / 100)` with `Prisma.Decimal` arithmetic; replaced 3 `as any` casts with `Prisma.InputJsonValue`
>
> **Remaining note:** Prisma model property errors (`Property 'verifier' does not exist on type 'PrismaClient'`) still appear in local dev because the monorepo shares one root `@prisma/client` generated from the identity schema. Each service generates its own Prisma client during Docker build via `prisma generate` against its own schema. This is a monorepo Prisma configuration design choice, not a bug.

---

## 4. ~~Deferred Major Dependency Upgrades — Compounding Risk~~ MOSTLY RESOLVED

### Concern

~~Four~~ Two major framework upgrades remain deferred:

| Dependency | Current | Target | Migration Complexity | Risk of Deferral | Status |
|-----------|---------|--------|---------------------|-------------------|--------|
| ~~**Prisma**~~ | ~~5.7~~ 7.3 | — | — | — | **RESOLVED 2026-02-09** |
| ~~**Express**~~ | ~~4.18~~ 5.x | — | — | — | **RESOLVED 2026-02-10** |
| **ESLint** | 8.x | 10.x | Medium — flat config migration, plugin compatibility | Blocks adoption of new lint rules and TypeScript-ESLint improvements | Deferred |
| **Zod** | 3.22 | 4.x | Low-Medium — schema API changes, coercion behavior changes | Minimal risk from deferral; Zod 3 is stable | Deferred |

### Prisma Migration — RESOLVED (2026-02-09)

Prisma 5.7 → 7.3 migration completed across all 9 database-connected services. Key changes:
- Migrated to driver adapter pattern (`@prisma/adapter-pg` with `PrismaPg`)
- New `prisma.config.ts` per service (replaces inline datasource config)
- Import path changed to `../generated/prisma/client.js` (ESM)
- 135 files modified, 1,689 lines added, 547 removed
- All services verified building and running in Docker

### Express Migration — RESOLVED (2026-02-10)

Express 4.18 → 5.x migration completed across all 16 services. Key changes:
- ReDoS-proof routing engine (no longer vulnerable to pathological route patterns)
- Async error handling (rejected promises auto-forwarded to error middleware)
- `app.listen()` error callback pattern (no more silent bind failures)
- 8 breaking changes addressed: removed `req.param()`, wildcard route syntax (`(.*)` → `{*splat}`), `res.redirect()` requires absolute URLs, removed `req.host` alias
- Postinstall script patches `@types/express-serve-static-core` ParamsDictionary and copies `helmet/index.d.cts` → `index.d.ts`
- See `docs/EXPRESS-5-MIGRATION.md` for full details

### Remaining Impact

- **Ecosystem drift.** New packages increasingly assume ESLint 10+.
- **Minimal risk from Zod deferral.** Zod 3 is stable and widely supported.

### Recommendations

1. **ESLint and Zod can wait** — these are developer tooling and validation library respectively, with lower blast radius.
2. **Priority: P3** for both ESLint and Zod.

---

## 5. Data Layer Encryption Gap

### Concern

The SECURITY-AUDIT.md identifies that **database encryption at rest is not confirmed** for PostgreSQL. ~~Additionally, the `privateKeyEnc` column in the Agents table has a name suggesting encryption, but the audit flags it as unverified~~ **UPDATE (2026-02-08):** The `privateKeyEnc` column was verified as an unused schema placeholder — `String?` field that is never written to or read from by any code. Private keys are never persisted in the database; only public keys and DID documents are stored. Existing AES-256-GCM encryption patterns (TOTP, credentials) are available if key storage is ever needed. **No security risk.**

### Impact

- **Regulatory exposure.** For a platform targeting compliance-heavy industries (HIPAA, SOC2, GDPR), the absence of confirmed encryption at rest is a gap that auditors will flag.
- ~~**Private key exposure risk.**~~ **RESOLVED** — `privateKeyEnc` is an unused placeholder. No private keys are stored in the database.
- **TOTP secrets.** The 2FA TOTP secrets are encrypted before storage (confirmed in the security audit), but they rely on `TOTP_ENCRYPTION_KEY` in the `.env` file. If the database is breached and the `.env` is also compromised (same server, same disk), the encryption is moot.

### What's Already Done Well

- API keys are hashed with SHA-256 before storage (irreversible — correct approach)
- TOTP secrets are encrypted with a separate key
- Passwords use PBKDF2 with 600K iterations and per-user salts
- httpOnly cookies prevent JavaScript access to session tokens

### Resolution (2026-02-09)

1. ~~**Verify `privateKeyEnc` encryption immediately.**~~ **RESOLVED** — Field is unused. No action needed.
2. ~~**Enable PostgreSQL encryption at rest.**~~ **RESOLVED** — LUKS2 AES-256-XTS encryption on Docker volumes (`docker-encrypted.img`, 20GB loopback). Auto-unlock on boot via `/root/.luks-key` (chmod 400). Rollback script available via `scripts/setup-encryption.sh --rollback`.
3. **Remaining recommendation: Separate the encryption key from the data.** Move `TOTP_ENCRYPTION_KEY`, LUKS key, and other secrets to a secrets manager (e.g., HashiCorp Vault) rather than files on the same disk as the data. This breaks the "single breach = everything compromised" failure mode.
4. **Priority:** ~~P2 for encryption at rest~~ **RESOLVED**. P3 for secrets manager migration (future improvement).

---

## 6. ~~Identity Service Overload — Too Many Responsibilities~~ RESOLVED

### Original Concern

The Identity Service (port 3001) handled 8 different URL prefixes and 78+ route handlers covering authentication, organization management, agent registration, DID resolution, credential issuance, webhook management, and more — effectively 5-6 distinct concerns in a single service.

### Resolution (2026-02-09)

**Status: RESOLVED** — Identity service decomposed into 3 focused services:

| Service | Port | Responsibilities | Route Handlers |
|---------|------|-----------------|----------------|
| **identity-service** | 3001 | Auth, 2FA, sessions, cookies, preferences | ~20 |
| **agent-registry-service** | 3015 | Agent CRUD, DID resolution, credentials, verification | ~30 |
| **org-webhook-service** | 3016 | Organizations, webhooks, security events | ~28 |

**Key implementation details:**
- Shared `@dat/identity-common` package provides `createAuthenticateAPIKey()` factory — identical auth behavior across all 3 services
- All 3 services share the same `dat_identity` database (separate connection pools) and Redis instance
- Database-mediated webhook events: agent-registry writes event records, org-webhook polls and delivers
- Nginx regex routing splits `/api/v1/agents/:did/webhooks` → org-webhook; all other `/agents` → agent-registry
- Instant rollback: revert nginx.conf → all traffic returns to identity:3001 in <10 seconds
- 26 files created, 11 removed from identity, ~5,900 lines migrated

**Benefits realized:**
- Auth failure no longer takes down agent registration or webhooks
- Agent-registry (the hot path for external SDKs) can be scaled independently
- Webhook polling loop no longer contends with auth request handling
- Deployment of webhook changes doesn't restart auth or agent APIs

See `docs/IDENTITY-DECOMPOSITION.md` for full details.

---

## 7. ~~Lack of WAF and Intrusion Detection~~ RESOLVED

### Original Concern

The platform had no Web Application Firewall (WAF) and no Intrusion Detection System (IDS). Application-layer attacks passed through Cloudflare Tunnel directly to nginx.

### Resolution (2026-02-09)

**Status: RESOLVED** — Both WAF and IDS deployed:

**fail2ban IDS (4 jails):**
| Jail | Threshold | Ban Duration | Purpose |
|------|-----------|-------------|---------|
| SSH | 3 attempts | 2 hours | SSH brute force protection |
| Nginx auth abuse | 10 attempts | 1 hour | Credential stuffing prevention |
| Path scanner | 20 attempts | 2 hours | Path traversal/enumeration blocking |
| Login brute force | 15 attempts | 1 hour | Application login protection |

**Cloudflare WAF:**
- Managed rulesets enabled (OWASP Top 10)
- Custom WAF rules documented in `docs/WAF-RULES.md`

**Infrastructure:**
- Nginx access logs exposed to host at `./logs/nginx/` for fail2ban monitoring
- `scripts/setup-fail2ban.sh` for automated installation
- `infrastructure/fail2ban/` — jail config + 3 custom filter definitions

### Remaining

- **P3: SIEM integration.** When SOC2 certification is pursued, a SIEM solution (e.g., Wazuh) will be needed for centralized security event management.

---

## 8. Single PostgreSQL Instance — 9 Databases, One Failure Domain — PARTIALLY MITIGATED

### Concern

All 9 PostgreSQL databases (`dat_identity`, `dat_binding`, `dat_auth`, `dat_events`, `dat_reputation`, `dat_verifier`, `dat_zk`, `dat_tee`, `dat_escrow`) run on a single PostgreSQL instance (port 5432) in a Docker container with 2GB RAM and 1.5 CPU cores (upgraded from original 1024MB/1 CPU).

**Note:** The identity decomposition (3 services sharing `dat_identity`) increases the effective connection pool count — identity, agent-registry, and org-webhook each maintain their own Prisma connection pool to the same database, tripling effective database concurrency for identity operations.

### PgBouncer Mitigation (2026-02-11)

**PgBouncer deployed** as a connection pooling proxy between all services and PostgreSQL:

- All database-connected services route through `pgbouncer:6432` instead of directly to `postgres:5432`
- Transaction-level pooling eliminates idle connection waste
- Per-database pool sizes tuned: `dat_identity=15` (3 services share it), others 2-8 based on traffic
- Exception: monitoring-service connects to `timescaledb:5432` directly (not through PgBouncer)
- postgres-exporter:9187 provides Prometheus metrics → Grafana dashboard (`dat-postgres-metrics`, 8 panels)
- Alert rules: connections high, cache hit low, deadlocks, slow queries, long transactions

This resolves the **connection pool exhaustion** concern. The remaining concerns (noisy neighbor, backup complexity, no read replicas) remain valid but are lower risk at current traffic levels.

### Remaining Impact

- **Noisy neighbor problem.** A heavy query in one database (e.g., a reputation score recalculation across all agents) will impact query latency in all other databases because they share CPU, memory, and I/O.
- **Backup complexity.** Per-database backups now available via `scripts/backup.sh --restore-db <name>`, partially mitigating the all-or-nothing restore concern.
- **No read replicas.** High-read endpoints (DID resolution, trust score lookup, TaaS API) hit the same instance as write-heavy operations (event logging, reputation updates).

### Recommendations

1. ~~**Monitor PostgreSQL connection count and memory usage.**~~ **DONE** — postgres-exporter + Grafana dashboard with alerting.
2. ~~**Tune Prisma connection pool sizes.**~~ **DONE** — PgBouncer handles pooling at the proxy level.
3. **When scaling: move to managed PostgreSQL.** Hetzner Cloud Database or a comparable managed service removes the operational burden of PostgreSQL maintenance, provides automated backups, and allows read replicas.
4. **Priority: P3** — PgBouncer mitigates the most urgent concern (connection exhaustion). Monitor and plan for managed PostgreSQL when query latency becomes visible.

---

## 9. ~~No Disaster Recovery Plan~~ RESOLVED

### Original Concern

No documented disaster recovery plan. No defined RTO/RPO, no backup verification, no runbook for failure scenarios.

### Resolution (2026-02-09)

**Status: RESOLVED** — Full DR plan implemented:

- **DR Runbook:** `docs/DISASTER-RECOVERY.md` — step-by-step recovery for 3 scenarios (VPS failure, database corruption, compromised credentials)
- **RTO: 2 hours / RPO: 24 hours** — defined and documented
- **Enhanced backup script:** `scripts/backup.sh` — MinIO bucket backup, SHA-256 checksums, size sanity checks, `--verify` flag, `--offsite` rclone sync to Hetzner Object Storage
- **Backup manifests:** Each backup produces a manifest with file list, sizes, and hashes
- **Automated schedule:** Daily backup at 3 AM, weekly verification at Sunday 5 AM (cron)
- **Off-site replication:** rclone to Hetzner Object Storage for geographic redundancy
- **Critical secrets inventory:** Documented in DR runbook

### Remaining

- **P3: Annual recovery test.** Provision a fresh VPS, restore from backup, verify all services start. Validates both the backups and the runbook.

---

## Priority Summary

### Resolved Items (8 of 9)

| Priority | Concern | Section | Resolution Date | Notes |
|----------|---------|---------|----------------|-------|
| ~~P0~~ | Nginx DNS caching | 2 | 2026-02-09 | Variable-based proxy_pass + resolver |
| ~~P1~~ | TS build errors | 3 | 2026-02-08 | Fixed across 6 services |
| ~~P1~~ | `privateKeyEnc` verification | 5 | 2026-02-08 | Unused schema placeholder |
| ~~P2~~ | Database encryption at rest | 5 | 2026-02-09 | LUKS2 AES-256-XTS on Docker volumes |
| ~~P2~~ | No disaster recovery plan | 9 | 2026-02-09 | DR runbook, automated backups, off-site replication |
| ~~P2~~ | No WAF/IDS | 7 | 2026-02-09 | fail2ban 4 jails + Cloudflare WAF managed rulesets |
| ~~P2~~ | Express 4→5 migration | 4 | 2026-02-10 | All 16 services migrated. See `docs/EXPRESS-5-MIGRATION.md` |
| ~~P3~~ | Identity Service overloaded | 6 | 2026-02-09 | Decomposed into 3 services (identity, agent-registry, org-webhook) |

### Partially Mitigated (1 of 9)

| Priority | Concern | Section | Mitigation Date | Notes |
|----------|---------|---------|----------------|-------|
| **P3** | Single PostgreSQL instance | 8 | 2026-02-11 | PgBouncer deployed, connection exhaustion mitigated. Noisy neighbor and no read replicas remain |

### Open Items (1 remaining)

| Priority | Concern | Section | Effort | Risk if Deferred |
|----------|---------|---------|--------|-----------------|
| **P3** | Deployment topology mismatch | 1 | Strategic decision | Resource contention at scale |

**Also deferred (low risk):** ESLint 8→10 (flat config migration), Zod 3→4 (schema API changes). Both are P3 — developer tooling with low blast radius.

**Note:** Prisma 5→7 migration was originally P2 in Section 4 — **RESOLVED 2026-02-09**.

---

## Document History

| Date | Change |
|------|--------|
| 2026-02-08 | Initial architecture review and technical debt assessment |
| 2026-02-08 | **P1 RESOLVED (both items)**: (a) Fixed TS build errors across 6 services — added missing DVN error codes, created snarkjs type declarations, unified duplicated AgentEvent interface, replaced `as any` with typed casts (`Prisma.InputJsonValue`), fixed escrow Decimal precision bug. (b) Verified `privateKeyEnc` is an unused schema placeholder — no private keys are stored in the database. |
| 2026-02-09 | **P0 RESOLVED**: Nginx dynamic DNS — replaced 14 `upstream` blocks with `resolver 127.0.0.11 valid=30s ipv6=off` and variable-based `proxy_pass`. Added `rewrite` directives for health check URI translation. Deployed and verified — all services healthy. |
| 2026-02-09 | **P2 RESOLVED (database encryption)**: LUKS2 AES-256-XTS on Docker volumes, auto-unlock on boot, rollback script. |
| 2026-02-09 | **P2 RESOLVED (DR plan)**: DR runbook (RTO=2h, RPO=24h), enhanced backup.sh with MinIO/checksums/verify, rclone off-site replication, daily+weekly cron jobs. |
| 2026-02-09 | **P2 RESOLVED (WAF/IDS)**: fail2ban with 4 jails deployed, nginx log volume mounted, Cloudflare WAF managed rulesets enabled. |
| 2026-02-09 | **P2 RESOLVED (Prisma migration)**: Prisma 5.7 → 7.3 across all 9 database-connected services. Driver adapter pattern, prisma.config.ts, ESM imports. 135 files, 1689+/547-. |
| 2026-02-09 | **P3 RESOLVED (Identity decomposition)**: identity:3001 → 3 services: identity:3001 (auth), agent-registry:3015 (agents/DIDs/credentials), org-webhook:3016 (orgs/webhooks/security). 26 files created, 11 removed, ~5,900 lines migrated. `@dat/identity-common` shared package. |
| 2026-02-09 | **Document updated**: Platform version 2.1.0, 16 services, 24 containers, security score 9.5/10. Updated all resolved sections, priority summary table, and service counts. |
| 2026-02-13 | **P2 RESOLVED (Express migration)**: Express 4→5 across all 16 services. ReDoS-proof routing, async error handling, 8 breaking changes addressed. See `docs/EXPRESS-5-MIGRATION.md`. |
| 2026-02-13 | **Section 8 PARTIALLY MITIGATED**: PgBouncer deployed for connection pooling (transaction-level, per-database pool sizes). postgres-exporter + Grafana monitoring. PostgreSQL tuned (2GB RAM, 1.5 CPU). Connection exhaustion concern resolved; noisy neighbor and read replica concerns remain. |
| 2026-02-13 | **Document updated**: Platform version 2.2.0, security score 9.7/10. Updated priority summary (8 of 9 resolved, 1 partially mitigated). Deferred items reduced to ESLint + Zod (P3) and topology mismatch (P3). |
