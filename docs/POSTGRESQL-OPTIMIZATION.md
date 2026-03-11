# PostgreSQL Optimization Guide

**Last Updated:** February 10, 2026
**Audience:** Beginners and engineers joining the team
**Prerequisites:** Basic understanding of databases and Docker

---

## Table of Contents

1. [Why This Matters](#1-why-this-matters)
2. [The Problem We Solved](#2-the-problem-we-solved)
3. [Solution 1: More Resources for PostgreSQL](#3-solution-1-more-resources-for-postgresql)
4. [Solution 2: PgBouncer Connection Pooling](#4-solution-2-pgbouncer-connection-pooling)
5. [Solution 3: PostgreSQL Monitoring](#5-solution-3-postgresql-monitoring)
6. [Solution 4: Per-Database Backups](#6-solution-4-per-database-backups)
7. [How It All Fits Together](#7-how-it-all-fits-together)
8. [Deployment Guide](#8-deployment-guide)
9. [Deployment Issues & Lessons Learned](#9-deployment-issues--lessons-learned)
10. [Operations Guide](#10-operations-guide)
11. [Troubleshooting](#11-troubleshooting)

---

## 1. Why This Matters

### Non-Technical Explanation

Imagine a small office building with one bathroom (PostgreSQL) shared by 10 departments (services). The bathroom has:
- A tiny water tank (1 GB RAM)
- One plumber on staff (1 CPU core)
- No appointment system (no connection pooling)
- No "occupied" sign (no monitoring)
- One master key that opens everything (pg_dumpall backup)

This works fine when the building is quiet. But as more people use the bathroom:
- The water tank runs dry (memory exhaustion)
- People queue up in the hallway (connection waiting)
- One person takes 30 minutes (slow query blocks others)
- If something breaks, you can't fix just one stall — you have to replace the entire bathroom (full restore only)
- Nobody knows there's a problem until someone complains (no proactive monitoring)

### Technical Explanation

The DAT platform runs 7 active databases on a single PostgreSQL 16 instance:

| Database | Tables | Connected Services | Load |
|----------|--------|--------------------|------|
| dat_identity | 17 | identity, agent-registry, org-webhook | **Heavy** |
| dat_binding | 7 | binding | Medium |
| dat_reputation | 7 | reputation | Medium |
| dat_verifier | 6 | verifier | Light |
| dat_escrow | 6 | escrow | Light |
| dat_zk | 5 | zk | Light |
| dat_tee | 4 | tee-attestation | Light |

**Before optimization:**
- 1 GB RAM, 1 CPU core
- ~70 direct connections from 10 services (no pooling)
- No query timeouts (a bad query could run forever)
- No per-database monitoring (Prometheus scraped postgres:5432 directly — got no metrics)
- `pg_dumpall` backup only — restoring one database required restoring everything

---

## 2. The Problem We Solved

### Non-Technical Explanation

Four problems, four solutions:

| Problem | Analogy | Solution |
|---------|---------|----------|
| Not enough resources | Small water tank in a busy building | Bigger tank (2 GB RAM, 1.5 CPUs) |
| Too many connections | Everyone holding bathroom doors open while browsing their phone | Appointment system that recycles slots (PgBouncer) |
| No visibility | No "occupied" sign, no usage counter | Dashboard showing real-time usage (Prometheus + Grafana) |
| All-or-nothing backup | One master key for everything | Individual keys for each room (per-database backup) |

### Technical Explanation

```
BEFORE                                    AFTER
──────                                    ─────

                                          ┌─────────────┐
                                          │  Prometheus  │ ← Scrapes metrics
                                          │  + Grafana   │    every 15s
                                          └──────┬──────┘
                                                 │
Service 1 ──┐                   Service 1 ──┐    │
Service 2 ──┤                   Service 2 ──┤    │
Service 3 ──┤                   Service 3 ──┤    ▼
  ...       ├──→ PostgreSQL       ...       ├──→ PgBouncer ──→ PostgreSQL
Service 8 ──┤    1 GB / 1 CPU  Service 8 ──┤    (pooler)      2 GB / 1.5 CPU
Service 9 ──┤    ~70 connections Service 9──┤    ~53 server    + timeouts
Service 10──┘    No timeouts   Service 10──┘    connections    + per-DB limits
                 No monitoring                                  + monitoring
                                                ▲
                                                │
                                          postgres-exporter
                                          (metrics collector)
```

---

## 3. Solution 1: More Resources for PostgreSQL

### Non-Technical Explanation

We gave PostgreSQL a bigger office:
- **Doubled the RAM** (1 GB → 2 GB) — like upgrading from a studio apartment to a two-bedroom
- **Added 50% more CPU** (1 core → 1.5 cores) — like hiring a part-time assistant
- **Added a clock on the wall** (statement timeout: 30 seconds) — "if you're not done in 30 seconds, please leave"
- **Added idle detection** (idle transaction timeout: 60 seconds) — "if you fall asleep at your desk, we'll wake you up"
- **Tuned for SSD** (random_page_cost: 1.1) — like telling the librarian "books are on a fast conveyor belt, not in a warehouse 5 miles away"

Our VPS has 16 GB RAM total with ~9 GB free. Doubling PostgreSQL from 1 GB to 2 GB is safe and still leaves 7 GB headroom.

### Technical Explanation

**File: `docker-compose.prod.yml`**

| Setting | Before | After | Why |
|---------|--------|-------|-----|
| Memory limit | 1 GB | **2 GB** | More room for shared buffers and work memory |
| CPU limit | 1.0 | **1.5** | More processing for concurrent queries |
| shared_buffers | 256 MB | **512 MB** | Cache more data in RAM (25% of 2 GB — PostgreSQL best practice) |
| effective_cache_size | 512 MB | **1024 MB** | Tell query planner how much OS cache is available |
| work_mem | 4 MB | **8 MB** | More memory per sort/hash operation |
| maintenance_work_mem | 64 MB | **128 MB** | Faster VACUUM and index creation |
| log_min_duration_statement | 1000 ms | **500 ms** | Log queries slower than 500ms (was 1s) |
| statement_timeout | none | **30 s** | Kill any query running longer than 30 seconds |
| idle_in_transaction_session_timeout | none | **60 s** | Kill connections that start a transaction then go idle |
| random_page_cost | 4.0 (default) | **1.1** | Optimize query plans for NVMe SSD (default assumes slow spinning disk) |

**Why `random_page_cost = 1.1`?** PostgreSQL's query planner decides between sequential scan (reading the whole table) and index scan (jumping to specific rows). The default value of 4.0 tells the planner "random reads are 4x slower than sequential reads" — true for spinning hard drives, but NVMe SSDs have nearly identical speed for both. Setting 1.1 makes the planner prefer index scans, which are almost always faster on SSD.

**Per-database connection limits** (`infrastructure/postgres/init.sql`):
```sql
ALTER DATABASE dat_identity CONNECTION LIMIT 60;   -- 3 services, heaviest load
ALTER DATABASE dat_reputation CONNECTION LIMIT 25;
ALTER DATABASE dat_binding CONNECTION LIMIT 25;
ALTER DATABASE dat_verifier CONNECTION LIMIT 20;
ALTER DATABASE dat_escrow CONNECTION LIMIT 20;
ALTER DATABASE dat_zk CONNECTION LIMIT 15;
ALTER DATABASE dat_tee CONNECTION LIMIT 15;
ALTER DATABASE dat_auth CONNECTION LIMIT 5;         -- unused
-- Total: 185 out of 200 max_connections
-- Remaining 15 reserved for maintenance/monitoring
```

This prevents one database from exhausting all connections. Without limits, a connection leak in the reputation service could prevent identity-service from connecting — taking down authentication.

---

## 4. Solution 2: PgBouncer Connection Pooling

### Non-Technical Explanation

**The problem:** When a service needs to talk to the database, it opens a "phone line" (connection). Each open line uses memory, even if nobody is talking. Our 10 services were keeping ~70 lines open all the time — most sitting idle.

**The solution: PgBouncer** is a receptionist who manages a shared pool of phone lines:

1. Service calls PgBouncer: "I need to talk to dat_identity"
2. PgBouncer picks up an available line from the pool
3. Service sends its query, gets the answer
4. PgBouncer hangs up and puts the line back in the pool
5. Next service reuses the same line

```
BEFORE: 10 services × ~7 connections each = ~70 open connections
AFTER:  10 services → PgBouncer → ~53 pooled connections to PostgreSQL

That's ~25% fewer connections, and each one is actively reused instead of sitting idle.
```

Think of it like a car-sharing service vs. everyone owning a car. Most cars sit parked 95% of the time. Car-sharing means fewer total cars doing more actual driving.

### Technical Explanation

**PgBouncer** is a lightweight connection pooler that sits between services and PostgreSQL:

**File: `infrastructure/pgbouncer/pgbouncer.ini`**

```ini
[databases]
dat_identity = host=postgres port=5432 dbname=dat_identity pool_size=15  ; 3 services
dat_reputation = host=postgres port=5432 dbname=dat_reputation pool_size=8
dat_binding = host=postgres port=5432 dbname=dat_binding pool_size=8
dat_verifier = host=postgres port=5432 dbname=dat_verifier pool_size=5
dat_escrow = host=postgres port=5432 dbname=dat_escrow pool_size=5
dat_zk = host=postgres port=5432 dbname=dat_zk pool_size=5
dat_tee = host=postgres port=5432 dbname=dat_tee pool_size=5
dat_auth = host=postgres port=5432 dbname=dat_auth pool_size=2

[pgbouncer]
pool_mode = transaction    ; Return connection to pool after each transaction
max_client_conn = 150      ; Max connections FROM services
default_pool_size = 5      ; Default server connections per database
```

**Pool mode: `transaction`** — This is the key setting. It means:
- A server connection is assigned to a client only for the duration of a transaction
- After COMMIT/ROLLBACK, the connection goes back to the pool
- Much more efficient than `session` mode (which holds connections for the entire session)

**How services connect:**
```
# Before (direct to PostgreSQL):
DATABASE_URL=postgresql://postgres:***@postgres:5432/dat_identity

# After (through PgBouncer):
DATABASE_URL=postgresql://postgres:***@pgbouncer:6432/dat_identity
```

Services don't need any code changes — only the host:port in DATABASE_URL changes. PgBouncer speaks the same PostgreSQL wire protocol.

**Prisma 7 compatibility note:** Prisma uses the `PrismaPg` driver adapter which manages its own internal connection pool. When going through PgBouncer in transaction mode, Prisma's pool connects to PgBouncer, which then multiplexes those connections to fewer PostgreSQL server connections. This is fully compatible — Prisma sees PgBouncer as a regular PostgreSQL server.

**PgBouncer resource usage:** PgBouncer is extremely lightweight — only 64 MB RAM and 0.25 CPU. It's a single-threaded C program with minimal overhead.

---

## 5. Solution 3: PostgreSQL Monitoring

### Non-Technical Explanation

Before this change, our monitoring was like a car with no dashboard — no speedometer, no fuel gauge, no engine temperature. We'd only know something was wrong when the car broke down (service errors).

Now we have a full dashboard:
- **Connection gauge** — "How many connections are active? Are we close to the limit?"
- **Cache hit meter** — "Are we reading from fast RAM or slow disk?"
- **Transaction counter** — "How many operations per second?"
- **Slow query detector** — "Are any queries taking too long?"
- **Deadlock alarm** — "Are two queries stuck waiting for each other?"
- **Database size tracker** — "How big is each database?"

We also have automatic alerts that notify us BEFORE problems become outages:
- Connections above 75%? Warning.
- Cache hit ratio below 95%? Warning.
- Deadlock detected? Warning.
- Transaction running over 60 seconds? Warning.

### Technical Explanation

Three new components work together:

#### 1. postgres-exporter (Collector)
A sidecar container that connects to PostgreSQL and translates internal statistics into Prometheus metrics format.

**File: `infrastructure/postgres_exporter/queries.yaml`** — Custom metrics we collect:

| Metric | SQL Source | What It Shows |
|--------|-----------|---------------|
| `pg_database_size` | `pg_database_size()` | Size in bytes per database |
| `pg_stat_activity_count` | `pg_stat_activity` | Connections per database by state |
| `pg_stat_database_blks` | `pg_stat_database` | Cache hit ratio (blks_hit / total) |
| `pg_stat_database_transactions` | `pg_stat_database` | Commits, rollbacks, deadlocks |
| `pg_locks_count` | `pg_locks` | Lock counts by mode |
| `pg_slow_queries` | `pg_stat_activity` | Queries running > 5 seconds |
| `pg_connection_limits` | `pg_database` | Connection limit vs current count |

#### 2. Prometheus Alert Rules
**File: `infrastructure/prometheus/rules/postgres-alerts.yml`**

| Alert | Trigger | Severity |
|-------|---------|----------|
| PostgresConnectionsHigh | >150 connections for 5 min | Warning |
| PostgresConnectionsCritical | >180 connections for 2 min | Critical |
| PostgresCacheHitLow | <95% cache hit for 10 min | Warning |
| PostgresDeadlocks | Any deadlock in 5 min window | Warning |
| PostgresLongTransaction | Transaction > 60 seconds | Warning |
| PostgresSlowQueries | >5 slow queries for 5 min | Warning |

#### 3. Grafana Dashboard
**File: `infrastructure/grafana/provisioning/dashboards/json/postgres-metrics.json`**

8 panels showing:
1. Active connections by database (time series)
2. Total connections vs limit (gauge: green/yellow/red)
3. Cache hit ratio by database (gauge: target >98%)
4. Transactions per second (commits + rollbacks)
5. Database sizes (horizontal bar chart)
6. Deadlocks over time
7. Slow queries over time
8. Max transaction duration

Access at: `https://datops.ai/grafana` → DAT Platform → PostgreSQL Metrics

---

## 6. Solution 4: Per-Database Backups

### Non-Technical Explanation

**Before:** One giant photo of the entire office (pg_dumpall). If you spill coffee on one desk, you have to redecorate the entire office from the photo.

**After:** Individual photos of each room PLUS the full office photo:
- Need to restore just the reputation database? Use its individual photo (5-10 minutes)
- Need to restore everything? Use the full photo (30-60 minutes)

### Technical Explanation

**File: `scripts/backup.sh`** — Enhanced with per-database backups:

**Backup output (daily at 3 AM):**
```
backups/
├── postgres_20260210_030000.sql.gz           # Full cluster (pg_dumpall)
├── postgres_20260210_030000.sql.gz.sha256
├── postgres_dat_identity_20260210_030000.sql.gz   # Per-database
├── postgres_dat_identity_20260210_030000.sql.gz.sha256
├── postgres_dat_binding_20260210_030000.sql.gz
├── postgres_dat_reputation_20260210_030000.sql.gz
├── postgres_dat_verifier_20260210_030000.sql.gz
├── postgres_dat_escrow_20260210_030000.sql.gz
├── postgres_dat_zk_20260210_030000.sql.gz
├── postgres_dat_tee_20260210_030000.sql.gz
├── timescaledb_20260210_030000.sql.gz
├── redis_20260210_030000.rdb
└── minio_20260210_030000.tar.gz
```

**New CLI command — single-database restore:**
```bash
# Restore only the reputation database
./scripts/backup.sh --restore-db dat_reputation

# What happens:
# 1. Finds latest postgres_dat_reputation_*.sql.gz
# 2. Verifies SHA-256 checksum
# 3. Prompts for confirmation (you must type "yes")
# 4. Terminates existing connections to the database
# 5. DROP DATABASE dat_reputation
# 6. CREATE DATABASE dat_reputation
# 7. Restores from backup file
# 8. Reports table count before/after
```

**Restore time comparison:**

| Method | Time | Downtime |
|--------|------|----------|
| Full restore (pg_dumpall) | 30-60 min | All services |
| Single-database restore | 5-10 min | Only affected service(s) |

---

## 7. How It All Fits Together

### Non-Technical Explanation

Think of the full system as a well-managed hospital:

```
Patients (requests) arrive at the hospital (VPS)
    │
    ▼
Reception (Nginx) → directs to the right department
    │
    ▼
Departments (16 services) need lab results (database queries)
    │
    ▼
Lab Reception (PgBouncer) → manages lab capacity
    │                        "Only 53 tests at a time"
    ▼
The Lab (PostgreSQL) → runs the actual tests
    │                   Now with better equipment (2 GB RAM)
    │                   30-second time limit per test
    │                   Dashboard showing lab utilization
    │
    ▼
Daily Records (Backup) → full lab records + per-department records
```

### Technical Explanation

The request flow through all components:

```
Browser → Cloudflare → Nginx → Express Service → PgBouncer → PostgreSQL
                                                      ↑
                                               postgres-exporter
                                                      ↓
                                               Prometheus → Grafana
```

**Docker container count:** 24 → 26 (added PgBouncer + postgres-exporter)

**Memory budget impact:**

| Component | Before | After | Change |
|-----------|--------|-------|--------|
| PostgreSQL | 1024 MB | 2048 MB | +1024 MB |
| PgBouncer | — | 64 MB | +64 MB |
| postgres-exporter | — | 64 MB | +64 MB |
| **Total VPS allocated** | **~7.2 GB** | **~8.4 GB** | **+1.15 GB** |
| **VPS headroom** | **~8.8 GB** | **~7.6 GB** | Still 47% free |

---

## 8. Deployment Guide

### Non-Technical Explanation

Deploying these changes is like renovating a restaurant kitchen while the restaurant is still open. You can't do everything at once — you upgrade one piece at a time and make sure food is still coming out before touching the next thing.

We deploy in 4 phases. Each phase is independent, so if something breaks, you only roll back that one phase. The whole deployment takes about 10-15 minutes with ~2 minutes of brief interruptions.

### Technical Explanation

**Prerequisites:**
- SSH access to the VPS (`ssh root@<YOUR_VPS_IP>`)
- All changes committed and pushed to `main` branch
- Familiarity with Docker Compose commands

**Important rule:** Always restart nginx after recreating any service containers. Nginx caches upstream DNS/IPs at startup — if containers get new IPs after recreation, nginx still points to the old ones, causing 502 errors.

#### Phase 1: PostgreSQL Resource & Safety Tuning (~30 seconds downtime)

```bash
# 1. Pull latest code
cd /path/to/dat-platform && git pull

# 2. Recreate postgres with new config (2GB RAM, 1.5 CPU, timeouts)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d postgres

# 3. Apply per-database connection limits (runs ALTER DATABASE statements)
docker exec dat-postgres psql -U postgres -f /docker-entrypoint-initdb.d/init.sql

# 4. Verify new settings
docker exec dat-postgres psql -U postgres -c "SHOW shared_buffers; SHOW statement_timeout; SHOW idle_in_transaction_session_timeout; SHOW random_page_cost;"
# Expected: 512MB, 30s, 1min, 1.1

# 5. Verify connection limits applied
docker exec dat-postgres psql -U postgres -c "SELECT datname, datconnlimit FROM pg_database WHERE datistemplate = false ORDER BY datname;"

# 6. Restart nginx (containers got new IPs)
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

#### Phase 2: PgBouncer Connection Pooling (~2 minutes downtime)

```bash
# 1. Start PgBouncer + recreate all 10 database services
#    (services get new DATABASE_URL pointing to pgbouncer:6432)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d \
  pgbouncer \
  identity-service agent-registry-service org-webhook-service \
  binding-service authorization-service reputation-service \
  verifier-service zk-service tee-attestation-service escrow-service

# 2. Restart nginx (all service containers were recreated)
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# 3. Verify PgBouncer is healthy
docker ps --filter name=dat-pgbouncer --format '{{.Names}} {{.Status}}'
# Expected: dat-pgbouncer Up X minutes (healthy)

# 4. Verify pools are active (must use TCP connection with password)
docker exec dat-pgbouncer sh -c \
  'PGPASSWORD=$POSTGRES_PASSWORD psql -h 127.0.0.1 -p 6432 -U postgres pgbouncer -c "SHOW pools;"'
# Expected: 7 database pools (dat_identity, dat_binding, etc.) + pgbouncer admin

# 5. Verify services are responding
curl -s -o /dev/null -w '%{http_code}' https://api.datops.ai/api/v1/auth/me
# Expected: 401 (unauthorized — but proves the route works through pgbouncer)
```

#### Phase 3: PostgreSQL Monitoring (zero downtime)

```bash
# 1. Start postgres-exporter
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d postgres-exporter

# 2. Restart prometheus to pick up new scrape target + alert rules
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart prometheus

# 3. Verify postgres-exporter is serving metrics
curl -s http://localhost:9187/metrics | grep pg_stat_activity | head -5
# Expected: pg_stat_activity_count metrics with database labels

# 4. Verify prometheus is scraping the exporter
curl -s http://localhost:9090/api/v1/targets | python3 -c '
import sys,json
targets = json.load(sys.stdin)["data"]["activeTargets"]
for t in targets:
    if "postgres" in t["labels"].get("job",""):
        print(f"{t["labels"]["job"]} → {t["health"]} ({t["scrapeUrl"]})")
'
# Expected: postgres → up (http://postgres-exporter:9187/metrics)

# 5. Verify Grafana dashboard is loaded
curl -s -u admin:$GRAFANA_ADMIN_PASSWORD \
  http://localhost:3000/api/dashboards/uid/dat-postgres-metrics | python3 -c '
import sys,json
d = json.load(sys.stdin)
print(f"Dashboard: {d[\"dashboard\"][\"title\"]} — {len(d[\"dashboard\"][\"panels\"])} panels")
'
# Expected: Dashboard: PostgreSQL Metrics — 8 panels
```

#### Phase 4: Per-Database Backups (zero downtime)

```bash
# 1. Run a test backup
./scripts/backup.sh

# 2. Verify per-database backup files were created
ls -la backups/postgres_dat_* backups/postgres_dat_*
# Expected: 7 .sql.gz files + 7 .sha256 checksum files

# 3. Verify checksums
cd backups && sha256sum -c postgres_dat_identity_*.sha256
# Expected: postgres_dat_identity_*.sql.gz: OK
```

### Full Deployment (all 4 phases combined)

If deploying everything at once from a clean pull:

```bash
# Pull code
cd /path/to/dat-platform && git pull

# Phase 1: PostgreSQL (restart with new config)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d postgres
docker exec dat-postgres psql -U postgres -f /docker-entrypoint-initdb.d/init.sql

# Phase 2 + 3: PgBouncer + postgres-exporter + all services
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d \
  pgbouncer postgres-exporter \
  identity-service agent-registry-service org-webhook-service \
  binding-service authorization-service reputation-service \
  verifier-service zk-service tee-attestation-service escrow-service

# Restart nginx (critical!) and prometheus
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx prometheus

# Phase 4: Test backup
./scripts/backup.sh

# Final verification
docker ps --format 'table {{.Names}}\t{{.Status}}' | sort
# Expected: 26 containers running, pgbouncer healthy
```

---

## 9. Deployment Issues & Lessons Learned

### Non-Technical Explanation

When we deployed these changes to the live server, we ran into a few surprises — like a construction crew finding unexpected pipes behind a wall. Here's what happened and what we learned, so the next person doesn't hit the same problems.

### Issue 1: PgBouncer Docker Image Tag Doesn't Exist

**What happened:** We specified `edoburu/pgbouncer:1.23.1` in `docker-compose.yml`, but that tag doesn't exist on Docker Hub. The deployment failed with:

```
Error: docker.io/edoburu/pgbouncer:1.23.1: not found
```

**Why it happened:** The `edoburu/pgbouncer` image uses non-standard version tags with a `-pN` suffix (e.g., `1.22.1-p0`, `1.25.1-p0`). A bare version like `1.23.1` or `1.23.0` does not exist.

**How we fixed it:** Changed to `edoburu/pgbouncer:1.22.1-p0` — a confirmed tag on Docker Hub with ARM64 support.

**Lesson:** Always verify Docker image tags exist before deployment:
```bash
# Check available tags for any image
docker manifest inspect edoburu/pgbouncer:1.22.1-p0
# If this returns JSON → tag exists. If "not found" → pick another tag.

# Or check Docker Hub directly:
# https://hub.docker.com/r/edoburu/pgbouncer/tags
```

### Issue 2: PgBouncer Read-Only Volume Mount

**What happened:** We mount `userlist.txt` as read-only (`:ro`) for security, but we also need to replace the placeholder password with the real one using `sed -i` at startup. Running `sed -i` on a read-only file fails silently or errors out.

**Why it happened:** Docker volumes mounted with `:ro` cannot be modified inside the container. But we can't put the real password in the file (it's committed to git).

**How we fixed it:** The entrypoint copies the file to `/tmp` first, then runs `sed` on the copy:
```yaml
entrypoint: ["/bin/sh", "-c",
  "cp /etc/pgbouncer/userlist.txt /tmp/userlist.txt && \
   sed -i \"s/POSTGRES_PASSWORD_PLACEHOLDER/$${POSTGRES_PASSWORD}/g\" /tmp/userlist.txt && \
   exec pgbouncer /etc/pgbouncer/pgbouncer.ini"]
```
And `pgbouncer.ini` points to `/tmp/userlist.txt` instead of the read-only mount.

**Lesson:** When you need to template config files at startup:
1. Mount the template file read-only (`:ro`)
2. Copy to a writable location (`/tmp`) in the entrypoint
3. Run substitutions on the copy
4. Point the application to the copy

### Issue 3: PgBouncer Admin Console Requires TCP Connection

**What happened:** Running `psql -p 6432 -U postgres pgbouncer` inside the PgBouncer container failed with "No such file or directory" (Unix socket missing).

**Why it happened:** PgBouncer listens on TCP (`0.0.0.0:6432`) but doesn't create a Unix socket by default. `psql` without `-h` tries to connect via Unix socket.

**How we fixed it:** Must specify TCP host explicitly, and provide the password:
```bash
# Wrong (tries Unix socket):
docker exec dat-pgbouncer psql -p 6432 -U postgres pgbouncer

# Right (uses TCP):
docker exec dat-pgbouncer sh -c \
  'PGPASSWORD=$POSTGRES_PASSWORD psql -h 127.0.0.1 -p 6432 -U postgres pgbouncer -c "SHOW pools;"'
```

**Lesson:** PgBouncer admin commands always need `-h 127.0.0.1` and a password (via `PGPASSWORD` env var or `.pgpass` file). Add this to your muscle memory.

### Issue 4: Prometheus Didn't Pick Up Config Changes

**What happened:** After updating `prometheus.yml` to scrape `postgres-exporter:9187` instead of `postgres:5432`, Prometheus kept showing the old target as "down". Sending `SIGHUP` (`kill -HUP 1`) didn't reload the config.

**Why it happened:** The Prometheus container may not support hot-reload via SIGHUP in all configurations. The `--web.enable-lifecycle` flag wasn't set.

**How we fixed it:** Restarted the Prometheus container entirely:
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart prometheus
```

**Lesson:** For Prometheus config changes:
- **Preferred:** Enable lifecycle API with `--web.enable-lifecycle` flag, then `curl -X POST http://localhost:9090/-/reload`
- **Reliable fallback:** Just restart the container — Prometheus recovers quickly from persistent storage

### Issue 5: Nginx Must Be Restarted After Service Recreation

**What happened:** After recreating all 10 services (which get new Docker container IPs), API calls returned 502 Bad Gateway.

**Why it happened:** Nginx resolves upstream hostnames to IPs once at startup and caches them. When Docker recreates a container, it gets a new IP, but nginx still points to the old IP.

**How we fixed it:** Always restart nginx after recreating any service containers:
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

**Lesson:** This is the #1 deployment gotcha on this platform. **Every time** you run `docker compose up -d` on a service, follow it with `restart nginx`. This is documented in `CLAUDE.md` and at the top of `scripts/deploy.sh`.

### Summary of Deployment Lessons

| Issue | Root Cause | Prevention |
|-------|-----------|------------|
| Image tag not found | Non-standard tag naming | Verify tags on Docker Hub before writing docker-compose |
| Read-only volume modification | `:ro` mount + `sed -i` | Copy to `/tmp` before modifying |
| PgBouncer admin fails | No Unix socket by default | Always use `-h 127.0.0.1` with PgBouncer |
| Prometheus stale config | SIGHUP not supported | Restart container instead |
| 502 after service restart | Nginx caches upstream IPs | Always `restart nginx` after recreating services |

---

## 10. Operations Guide

### Common Commands

```bash
# Check PgBouncer pool status
docker exec dat-pgbouncer psql -p 6432 -U postgres pgbouncer -c "SHOW pools;"

# Check active PostgreSQL connections
docker exec dat-postgres psql -U postgres -c \
  "SELECT datname, state, COUNT(*) FROM pg_stat_activity GROUP BY datname, state ORDER BY datname;"

# Check PostgreSQL config values
docker exec dat-postgres psql -U postgres -c \
  "SHOW shared_buffers; SHOW statement_timeout; SHOW idle_in_transaction_session_timeout;"

# Check database sizes
docker exec dat-postgres psql -U postgres -c \
  "SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database WHERE datistemplate = false ORDER BY pg_database_size(datname) DESC;"

# Check per-database connection limits
docker exec dat-postgres psql -U postgres -c \
  "SELECT datname, datconnlimit FROM pg_database WHERE datistemplate = false ORDER BY datname;"

# View slow query log
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs postgres 2>&1 | grep "duration"

# Run backup now
./scripts/backup.sh

# Restore a single database
./scripts/backup.sh --restore-db dat_reputation

# Check metrics endpoint
curl -s http://localhost:9187/metrics | grep pg_database_size
```

### Monitoring Endpoints

| Endpoint | URL | Purpose |
|----------|-----|---------|
| postgres-exporter | `http://localhost:9187/metrics` | Raw Prometheus metrics |
| Grafana dashboard | `https://datops.ai/grafana` | Visual dashboard |
| PgBouncer stats | `docker exec dat-pgbouncer psql -p 6432 -U postgres pgbouncer -c "SHOW stats;"` | Pool statistics |

---

## 11. Troubleshooting

### Common Issues

| Symptom | Likely Cause | Fix |
|---------|-------------|-----|
| Service can't connect to database | PgBouncer down or pool exhausted | Check `docker compose ps pgbouncer`, check `SHOW pools;` |
| "too many connections" error | Per-database limit reached | Check `pg_stat_activity`, increase limit in init.sql |
| Slow queries in logs | Missing indexes or large table scans | Check `EXPLAIN ANALYZE` on the query |
| "canceling statement due to statement timeout" | Query exceeded 30-second limit | Optimize the query or increase timeout for maintenance |
| 502 Bad Gateway after restart | Nginx cached old container IPs | `docker compose ... restart nginx` |
| PgBouncer auth error | Password mismatch in userlist.txt | Verify POSTGRES_PASSWORD in .env matches |
| No metrics in Grafana | postgres-exporter not running | `docker compose ps postgres-exporter`, check DATA_SOURCE_NAME |
| PgBouncer `psql` fails with "No such file or directory" | Trying Unix socket instead of TCP | Use `-h 127.0.0.1` flag (see [Issue 3](#issue-3-pgbouncer-admin-console-requires-tcp-connection)) |
| Docker image "not found" during deployment | Wrong image tag format | Check Docker Hub for exact tags (see [Issue 1](#issue-1-pgbouncer-docker-image-tag-doesnt-exist)) |
| Prometheus shows old targets after config change | Config not reloaded | Restart prometheus container (see [Issue 4](#issue-4-prometheus-didnt-pick-up-config-changes)) |

### Rollback Procedures

If anything goes wrong, each change is independently reversible:

**Rollback PgBouncer:** Change DATABASE_URLs back from `pgbouncer:6432` to `postgres:5432` in docker-compose.prod.yml, then restart services.

**Rollback PostgreSQL resources:** Revert docker-compose.prod.yml to old values (1G/1.0 CPU), restart postgres.

**Rollback monitoring:** Remove postgres-exporter from docker-compose, revert prometheus.yml, restart.

**Rollback backups:** Per-database backups are additive — the original pg_dumpall backup still runs alongside them.

---

## Related Documents

- **[DOCKER-MIDDLEWARE-GUIDE.md](./DOCKER-MIDDLEWARE-GUIDE.md)** — Docker & Express middleware guide
- **[DOCKER-TRAINING.md](./DOCKER-TRAINING.md)** — Docker training for beginners
- **[DISASTER-RECOVERY.md](./DISASTER-RECOVERY.md)** — DR runbook (RTO=2h, RPO=24h)
- **[SERVER-SETUP.md](./SERVER-SETUP.md)** — VPS deployment guide
- **[ARCHITECTURE.md](./ARCHITECTURE.md)** — Full platform architecture

---

*Document maintained by DatOps Engineering Team*
