# WAF & IDS Configuration

**Platform**: DAT (Decentralized Agent Trust) — datops.ai
**Last updated**: 2026-02-09

---

## Architecture Overview

The DAT platform uses a multi-layer defense strategy:

```
Internet → Cloudflare WAF → Cloudflare Tunnel → Nginx (rate limiting) → Services
                                                    ↓
                                              fail2ban (IDS)
                                                    ↓
                                              iptables (ban)
```

| Layer | Tool | Purpose |
|-------|------|---------|
| L7 WAF | Cloudflare WAF | OWASP Top 10, bot management, DDoS mitigation |
| Rate Limiting | Nginx | Per-endpoint rate limits (auth, API, signup) |
| IDS | fail2ban | Pattern-based IP banning from nginx access logs |
| Firewall | UFW + iptables | Port blocking (only SSH open), IP bans |

---

## Layer 1: Cloudflare WAF

### Managed Rulesets (Enable in Cloudflare Dashboard)

| Ruleset | Action | Notes |
|---------|--------|-------|
| Cloudflare Managed Ruleset | Block | XSS, SQLi, RCE, LFI, RFI |
| Cloudflare OWASP Core Ruleset | Block (sensitivity: Medium) | Start at Medium, tighten to High after 2 weeks |

### Custom WAF Rules

Create these in **Security > WAF > Custom Rules**:

#### Rule 1: Block Common Attack Paths
```
Expression: (http.request.uri.path contains "/wp-admin") or
            (http.request.uri.path contains "/wp-login") or
            (http.request.uri.path contains "/xmlrpc.php") or
            (http.request.uri.path contains "/phpmyadmin") or
            (http.request.uri.path contains "/wp-content") or
            (http.request.uri.path contains "/wp-includes")
Action: Block
```

#### Rule 2: Rate Limit Login Endpoint
```
Expression: (http.request.uri.path eq "/api/v1/auth/login") and (http.request.method eq "POST")
Action: Rate Limit → 20 requests per minute per IP → Block for 10 minutes
```

#### Rule 3: Challenge Suspicious User Agents
```
Expression: (http.user_agent contains "sqlmap") or
            (http.user_agent contains "nikto") or
            (http.user_agent contains "nmap") or
            (http.user_agent contains "masscan") or
            (http.user_agent contains "dirbuster")
Action: Block
```

#### Rule 4: Block Empty User Agents on API
```
Expression: (http.request.uri.path contains "/api/") and (http.user_agent eq "")
Action: Challenge (Managed Challenge)
```

### Cloudflare Security Notifications

Enable in **Notifications > Create**:
- **WAF alerts**: When blocked requests exceed 100/hour
- **DDoS alerts**: When DDoS mitigation activates
- **Bot score alerts**: When bot traffic exceeds threshold

### Rollout Strategy

1. **Week 1**: Enable all rules in **Log** mode (no blocking)
2. **Review**: Check Cloudflare Analytics for false positives
3. **Week 2**: Switch to **Block** mode for managed rulesets
4. **Week 3**: Switch custom rules to Block mode
5. **Ongoing**: Monitor weekly, adjust sensitivity as needed

---

## Layer 2: Nginx Rate Limiting

Already configured in `infrastructure/nginx/nginx.conf`:

| Zone | Rate | Scope |
|------|------|-------|
| `api_limit` | 100 req/s | General API endpoints |
| `auth_limit` | 5 req/min | Login/authentication |
| `signup_limit` | 1 req/min (~3/hr) | Registration |
| `api_key_limit` | 10 req/min | API key verification |
| `verifier_limit` | 20 req/s | DVN verification |
| `zk_limit` | 30 req/s | ZK proof operations |
| `tee_limit` | 20 req/s | TEE attestation |
| `escrow_limit` | 20 req/s | Escrow operations |

### Path Blocking

Nginx blocks these paths (returning 403 or 444):
- `.git/`, `.env`, dotfiles
- `/debug`, `/_debug`, `/actuator`, `/trace` (IP-restricted)
- `/config`, `/swagger.json`, `/api-docs` (IP-restricted)
- `.bak`, `.backup`, `.old`, `.orig`, `.save`, `.swp`, `.tmp`

### Method Blocking

HTTP methods `TRACE`, `TRACK`, `CONNECT` return 405.

---

## Layer 3: fail2ban (IDS)

### Installation

```bash
# Run the setup script on the VPS
./scripts/setup-fail2ban.sh
```

### Jails

| Jail | Log Source | Trigger | Ban Time |
|------|-----------|---------|----------|
| `sshd` | `/var/log/auth.log` | 3 failed SSH logins in 10 min | 2 hours |
| `dat-nginx-auth` | `logs/nginx/access.log` | 10 HTTP 401/403 in 5 min | 1 hour |
| `dat-nginx-scanner` | `logs/nginx/access.log` | 20 scanner 404s in 1 min | 2 hours |
| `dat-login-bruteforce` | `logs/nginx/access.log` | 15 login 401/429 in 5 min | 1 hour |

### Configuration Files

| File | Location on VPS | Source in Repo |
|------|----------------|----------------|
| Jail config | `/etc/fail2ban/jail.local` | `infrastructure/fail2ban/jail.local` |
| Auth filter | `/etc/fail2ban/filter.d/dat-nginx-auth.conf` | `infrastructure/fail2ban/filter.d/dat-nginx-auth.conf` |
| Scanner filter | `/etc/fail2ban/filter.d/dat-nginx-scanner.conf` | `infrastructure/fail2ban/filter.d/dat-nginx-scanner.conf` |
| Login filter | `/etc/fail2ban/filter.d/dat-login-bruteforce.conf` | `infrastructure/fail2ban/filter.d/dat-login-bruteforce.conf` |

### Monitoring Commands

```bash
# Overall status
fail2ban-client status

# Specific jail status
fail2ban-client status dat-nginx-auth
fail2ban-client status dat-nginx-scanner
fail2ban-client status dat-login-bruteforce

# Manually unban an IP
fail2ban-client set dat-nginx-auth unbanip 1.2.3.4

# Check fail2ban logs
tail -f /var/log/fail2ban.log

# List all currently banned IPs
fail2ban-client status dat-nginx-auth | grep "Banned IP"
```

---

## Monitoring & Alerting

### Current Monitoring Points

| Source | What to Watch | Alert Threshold |
|--------|--------------|-----------------|
| Cloudflare Dashboard | WAF blocked requests | >100/hour |
| fail2ban logs | IP bans per hour | >10 bans/hour |
| Nginx access log | 401/403 rate | >50/minute |
| SecurityEvent table | Login failures | >20/hour per account |

### Log Locations

| Log | Path | Format |
|-----|------|--------|
| Nginx access | `./logs/nginx/access.log` | JSON |
| Nginx error | `./logs/nginx/error.log` | Text |
| fail2ban | `/var/log/fail2ban.log` | Text |
| SSH auth | `/var/log/auth.log` | Text |

---

## Incident Response

### When an IP is banned

1. Check which jail banned it: `grep <IP> /var/log/fail2ban.log`
2. Review the access log for context: `grep <IP> ./logs/nginx/access.log | tail -20`
3. If legitimate user: `fail2ban-client set <jail> unbanip <IP>`
4. If attacker: leave banned, consider adding to Cloudflare IP block list

### When WAF blocks spike

1. Check Cloudflare Analytics > Security > Events
2. Identify the attack pattern (SQLi, XSS, path traversal, etc.)
3. If false positive: create WAF exception rule for that path/method
4. If real attack: consider tightening OWASP sensitivity to High
