# Disaster Recovery Plan

**Platform**: DAT (Decentralized Agent Trust) — datops.ai
**Last updated**: 2026-02-09
**Owner**: DatOps, Inc.

---

## Recovery Objectives

| Metric | Target | Rationale |
|--------|--------|-----------|
| **RPO** (Recovery Point Objective) | 24 hours | Daily backups at 3 AM UTC. Maximum data loss = 1 day. |
| **RTO** (Recovery Time Objective) | 2 hours | Provision VPS + restore + verify all services. |

---

## Backup Strategy

### What is backed up

| Component | Method | Container | Frequency |
|-----------|--------|-----------|-----------|
| PostgreSQL (9 databases) | `pg_dumpall` compressed | dat-postgres | Daily 3 AM |
| TimescaleDB (events) | `pg_dump` compressed | dat-timescaledb | Daily 3 AM |
| Redis (sessions/cache) | BGSAVE + file copy | dat-redis | Daily 3 AM |
| MinIO (ZK circuits, audit logs, TEE quotes) | tar.gz of /data | dat-minio | Daily 3 AM |

### What is NOT backed up (recovered from other sources)

| Component | Recovery Method |
|-----------|----------------|
| Application code | `git clone` from GitHub |
| Docker images | Rebuilt from Dockerfiles during deployment |
| Nginx config | In repo at `infrastructure/nginx/nginx.conf` |
| Prometheus metrics | Ephemeral (15-day retention, not critical) |
| Grafana dashboards | In repo or re-imported from JSON |
| Cloudflare Tunnel config | Recreated via `cloudflared tunnel` CLI |

### Storage locations

| Location | Retention | Purpose |
|----------|-----------|---------|
| Local: `/path/to/dat-platform/backups/` | 7 days | Fast restore, immediate access |
| Off-site: Hetzner Object Storage | 30 days | Disaster recovery (different datacenter) |

### Integrity checks

- **SHA-256 checksums** generated for every backup file (`.sha256` sidecar files)
- **Size sanity checks**: zero-byte rejection, 50% size regression warning
- **Weekly verification** (Sunday 5 AM): restore PG dump to temp database, validate table counts
- **Manifest file**: each backup run generates `manifest_DATE.txt` with filenames, sizes, and checksums

---

## Recovery Procedures

### Scenario 1: Service crash (single container)

**RTO: 5 minutes**

```bash
ssh root@<YOUR_VPS_IP>
cd /path/to/dat-platform

# Check which container is down
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

# Restart the failed service
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart <service-name>

# IMPORTANT: Always restart nginx after recreating containers
# Nginx caches upstream IPs at startup — recreated containers get new IPs
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# Verify health
curl -s http://localhost:3001/health | jq  # identity
curl -s http://localhost:3002/health | jq  # binding
curl -s http://localhost:3003/health | jq  # auth
```

### Scenario 2: Database corruption

**RTO: 30 minutes**

```bash
ssh root@<YOUR_VPS_IP>
cd /path/to/dat-platform

# 1. Stop affected services
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop

# 2. Verify backup integrity
./scripts/backup.sh --verify

# 3. Restore from latest backup
./scripts/backup.sh --restore
# Follow interactive prompts — type 'yes' to confirm

# 4. Restart all services
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d

# 5. Restart nginx
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# 6. Verify all health checks
for port in 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010 3011 3012; do
    echo "Port $port: $(curl -s -o /dev/null -w '%{http_code}' http://localhost:$port/health)"
done
```

### Scenario 3: Complete VPS failure (full rebuild)

**RTO: 2 hours**

#### Step 1: Provision new VPS (15 min)

1. Log into Hetzner Cloud Console
2. Create new CAX31 server (ARM64, 8 vCPU, 16GB RAM, 160GB NVMe)
3. Select Ubuntu 24.04 image
4. Add SSH key from your local machine
5. Note the new IP address

#### Step 2: Initial server setup (15 min)

```bash
ssh root@<NEW_IP>

# Update system
apt update && apt upgrade -y

# Install Docker
curl -fsSL https://get.docker.com | sh
systemctl enable docker

# Install required tools
apt install -y git rclone cryptsetup

# Clone repository
git clone git@github.com:your-org/dat-platform.git /path/to/dat-platform
cd /path/to/dat-platform
```

#### Step 3: Restore environment (5 min)

```bash
# Copy .env from secure backup or recreate from .env.production template
# CRITICAL: You need these values:
#   - POSTGRES_PASSWORD
#   - REDIS_PASSWORD
#   - MINIO_ROOT_USER / MINIO_ROOT_PASSWORD
#   - TOTP_ENCRYPTION_KEY (64-char hex — if lost, all 2FA users are locked out)
#   - ANTHROPIC_API_KEY
#   - SMTP credentials
#   - GRAFANA_ADMIN_PASSWORD

cp .env.production .env
nano .env  # Fill in all secrets
chmod 600 .env
```

#### Step 4: Download backup from off-site storage (10 min)

```bash
# Configure rclone with Hetzner Object Storage credentials
rclone config
# Add remote named 'dat-offsite' with S3-compatible settings

# Download latest backup
mkdir -p /path/to/dat-platform/backups
rclone copy dat-offsite:dat-backups/<OLD_HOSTNAME>/ /path/to/dat-platform/backups/ --progress

# Verify checksums
cd /path/to/dat-platform
./scripts/backup.sh --verify
```

#### Step 5: Start infrastructure containers (5 min)

```bash
cd /path/to/dat-platform

# Start only database and infrastructure containers first
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d postgres timescaledb redis minio

# Wait for containers to be healthy
sleep 10
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
```

#### Step 6: Restore data (15 min)

```bash
# Restore all databases from backup
./scripts/backup.sh --restore
# Type 'yes' when prompted

# Verify database restore
docker exec dat-postgres psql -U postgres -c '\l'
docker exec dat-postgres psql -U postgres -d dat_identity -c 'SELECT COUNT(*) FROM users;'
```

#### Step 7: Build and start all services (30 min)

```bash
cd /path/to/dat-platform

# Build all service images (this takes ~20 min on ARM64)
docker compose -f docker-compose.yml -f docker-compose.prod.yml build

# Start all services
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d

# Wait for services to initialize
sleep 30

# Verify all containers are running
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
```

#### Step 8: Reconfigure Cloudflare Tunnel (10 min)

```bash
# Install cloudflared
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64 \
    -o /usr/local/bin/cloudflared
chmod +x /usr/local/bin/cloudflared

# Login to Cloudflare
cloudflared tunnel login

# If reusing existing tunnel (same tunnel ID):
cloudflared tunnel route dns datops-prod datops.ai
cloudflared tunnel route dns datops-prod www.datops.ai
cloudflared tunnel route dns datops-prod api.datops.ai

# Create systemd service
cloudflared service install

# Start tunnel
systemctl start cloudflared
systemctl enable cloudflared

# Verify tunnel is connected
cloudflared tunnel info datops-prod
```

#### Step 9: Verify everything (10 min)

```bash
# Health check all services
for port in 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010 3011 3012; do
    STATUS=$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$port/health)
    echo "Port $port: $STATUS"
done

# Verify external access
curl -s https://www.datops.ai | head -5
curl -s https://api.datops.ai/api/v1/health | jq

# Verify database connectivity
docker exec dat-postgres psql -U postgres -d dat_identity -c 'SELECT COUNT(*) FROM users;'
docker exec dat-postgres psql -U postgres -d dat_identity -c 'SELECT COUNT(*) FROM agents;'

# Reinstall backup cron
./scripts/backup.sh --setup
./scripts/backup.sh --setup-verify
```

---

## Off-site Backup Setup

### Initial configuration (one-time)

```bash
# Install rclone (ARM64)
curl https://rclone.org/install.sh | bash

# Configure Hetzner Object Storage remote
rclone config
# Choose: n (new remote)
# Name: dat-offsite
# Type: s3
# Provider: Other
# Access Key: <from Hetzner Cloud Console>
# Secret Key: <from Hetzner Cloud Console>
# Region: <leave blank>
# Endpoint: https://fsn1.your-objectstorage.com (or your region)

# Create bucket
rclone mkdir dat-offsite:dat-backups

# Test connection
rclone ls dat-offsite:dat-backups
```

### Manual off-site sync

```bash
./scripts/backup.sh --offsite
```

---

## Backup Commands Quick Reference

| Command | Description |
|---------|-------------|
| `./scripts/backup.sh` | Run full backup now |
| `./scripts/backup.sh --list` | List all backups with sizes and checksums |
| `./scripts/backup.sh --verify` | Verify latest backup (checksums + restore test) |
| `./scripts/backup.sh --restore` | Interactive restore from latest backup |
| `./scripts/backup.sh --offsite` | Sync backups to off-site storage |
| `./scripts/backup.sh --setup` | Install daily backup cron (3 AM) |
| `./scripts/backup.sh --setup-verify` | Install weekly verify cron (Sunday 5 AM) |

---

## Critical Secrets

If the VPS is completely lost, you need these secrets to restore service. Store them securely outside the VPS.

| Secret | Impact if Lost | Where to Store |
|--------|---------------|----------------|
| `TOTP_ENCRYPTION_KEY` | All 2FA users permanently locked out | Password manager / secure vault |
| `POSTGRES_PASSWORD` | Cannot access databases | Password manager |
| `REDIS_PASSWORD` | Cannot access sessions/cache | Password manager |
| SSH private key | Cannot access VPS | Local machine + password manager |
| Cloudflare API token | Cannot reconfigure tunnel/DNS | Cloudflare dashboard |
| GitHub deploy key | Cannot clone repo | GitHub settings |
| SMTP credentials | Cannot send emails | Email provider dashboard |

---

## Testing the DR Plan

### Annual DR drill checklist

- [ ] Provision a fresh test VPS (separate from production)
- [ ] Download latest off-site backup
- [ ] Follow Scenario 3 procedure step-by-step
- [ ] Verify all 14 services start and pass health checks
- [ ] Verify user login works
- [ ] Verify agent registration works
- [ ] Measure actual RTO (should be under 2 hours)
- [ ] Document any issues or procedure updates
- [ ] Destroy test VPS

### Monthly verification

- [ ] Confirm daily backup cron is running: `crontab -l`
- [ ] Confirm backups exist: `./scripts/backup.sh --list`
- [ ] Confirm off-site sync is working: `rclone ls dat-offsite:dat-backups/$(hostname)/`
- [ ] Run verification: `./scripts/backup.sh --verify`
