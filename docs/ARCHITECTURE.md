# DAT Platform - Technical Architecture

## Decentralized Agent Trust: The Identity & Trust Infrastructure for the AI Agent Economy

| | |
|---|---|
| **Version** | 2.2.0 |
| **Last Updated** | February 13, 2026 |
| **Platform** | [datops.ai](https://datops.ai) |
| **Repository** | [github.com/your-org/dat-platform](https://github.com/your-org/dat-platform) |
| **License** | Proprietary |

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Architecture Overview](#2-system-architecture-overview)
3. [Microservices Reference](#3-microservices-reference)
4. [Data Architecture](#4-data-architecture)
5. [API Gateway & Routing](#5-api-gateway--routing)
6. [Security Architecture](#6-security-architecture)
7. [Cryptographic Infrastructure](#7-cryptographic-infrastructure)
8. [Identity & DID System](#8-identity--did-system)
9. [Trust & Reputation Engine](#9-trust--reputation-engine)
10. [Decentralized Verification Network (DVN)](#10-decentralized-verification-network-dvn)
11. [Zero-Knowledge Proof System](#11-zero-knowledge-proof-system)
12. [TEE Attestation Layer](#12-tee-attestation-layer)
13. [Escrow & Slashing Mechanics](#13-escrow--slashing-mechanics)
14. [Anomaly Detection Pipeline](#14-anomaly-detection-pipeline)
15. [Observability Stack](#15-observability-stack)
16. [Deployment Architecture](#16-deployment-architecture)
17. [SDK & Client Libraries](#17-sdk--client-libraries)
18. [API Reference](#18-api-reference)
19. [Data Flow & Integration Patterns](#19-data-flow--integration-patterns)
20. [Roadmap](#20-roadmap)

---

## 1. Executive Summary

The **DAT Platform** (Decentralized Agent Trust) is a comprehensive identity, authorization, and audit infrastructure for AI agents operating in the emerging agent economy. Built as a microservices architecture with 16 services, it answers four critical questions for every agent interaction:

| Question | Service Layer | Mechanism |
|----------|--------------|-----------|
| **WHO is this agent?** | Identity + DVN + ZK | Cryptographic DIDs, Agent Cards, ZK credentials, DVN consensus verification |
| **WHO authorized it?** | Binding + TEE | Human-agent binding, delegation chains, biometric verification, TEE attestation |
| **WHAT can it do?** | Authorization + Escrow | OPA policy engine, scope enforcement, spending limits, escrow bonds |
| **WHAT did it do?** | Monitoring + Anomaly + Audit | Immutable audit trails, ML anomaly detection, behavioral analysis |

### Technology Stack Summary

| Layer | Technology |
|-------|-----------|
| **Runtime** | Node.js 20+, TypeScript 5.3 |
| **Framework** | Express.js 4.18 |
| **Primary Database** | PostgreSQL 14+ (9 databases) |
| **Time-Series DB** | TimescaleDB |
| **Cache & Sessions** | Redis 7+ |
| **Object Storage** | MinIO (S3-compatible) |
| **ORM** | Prisma 7.3 (driver adapter pattern with `@prisma/adapter-pg`) |
| **API Gateway** | Nginx |
| **Policy Engine** | Open Policy Agent (OPA) |
| **GraphQL** | Apollo Server 4.9 |
| **Monitoring** | Prometheus + Grafana |
| **Cryptography** | Ed25519, AES-256-GCM, snarkjs (ZK), pkijs (PKI) |
| **Containerization** | Docker + Docker Compose |

---

## 2. System Architecture Overview

```
                          INTERNET / CLIENTS
                                |
                    +-----------+-----------+
                    |    Cloudflare Tunnel   |
                    |    (TLS Termination)   |
                    +-----------+-----------+
                                |
              +-----------------+------------------+
              |          NGINX GATEWAY             |
              |   Port 80 / 443 / 8080 (website)  |
              |                                    |
              |  +----------+ +--------+ +------+  |
              |  |Rate Limit| |  CORS  | | Auth |  |
              |  |& Throttle| | Policy | |Verify|  |
              |  +----------+ +--------+ +------+  |
              +-----------------+------------------+
                                |
         +------+------+-------+-------+------+------+
         |      |      |       |       |      |      |
   +-----+  +--+--+ +-+-+ +---+--+ +--+--+ +-+-+ +--+--+
   |IDENT|  |BIND | |AUTH| | GW   | | MON | |REP| | GQL |
   |3001 |  |3002 | |3003| | 3004 | |3005 | |3006| |3007 |
   +-----+  +-----+ +---+ +------+ +-----+ +---+ +-----+

   +------+ +------+ +------+ +------+ +------+
   |ANOMLY| |AUDIT | |VERIFY| |  ZK  | | TEE  |
   | 3008 | | 3009 | | 3010 | | 3011 | | 3012 |
   +------+ +------+ +------+ +------+ +------+

   +------+ +------+ +------+ +------+
   |ESCROW| | CHAT | |AGENT | | ORG  |
   | 3013 | | 3014 | | REG  | | HOOK |
   +------+ +------+ | 3015 | | 3016 |
         |      |     +------+ +------+
   ------+------+------+------+------+------+------
   |           DATA & INFRASTRUCTURE LAYER         |
   |                                               |
   | +----------+  +-------+  +-----------+        |
   | |PostgreSQL|  | Redis |  |TimescaleDB|        |
   | | 9 DBs    |  | 6379  |  | Events    |        |
   | | 5432     |  |       |  | 5432      |        |
   | +----------+  +-------+  +-----------+        |
   |                                               |
   | +-------+  +-----+  +----------+ +---------+ |
   | | MinIO |  | OPA |  |Prometheus| | Grafana | |
   | | 9000  |  |8181 |  |  9090    | |  3000   | |
   | +-------+  +-----+  +----------+ +---------+ |
   +-----------------------------------------------+
```

---

## 3. Microservices Reference

### 3.1 Service Registry

| # | Service | Package | Port | Database | Phase |
|---|---------|---------|------|----------|-------|
| 1 | Identity | `@dat/identity-service` | 3001 | PostgreSQL (`dat_identity`) + Redis | 1 |
| 2 | Binding | `@dat/binding-service` | 3002 | PostgreSQL (`dat_binding`) + Redis | 1 |
| 3 | Authorization | `@dat/authorization-service` | 3003 | PostgreSQL (`dat_auth`) + Redis + OPA | 1 |
| 4 | Gateway | `@dat/gateway-service` | 3004 | Redis (stateless) | 1 |
| 5 | Monitoring | `@dat/monitoring-service` | 3005 | TimescaleDB (`dat_events`) + Redis | 2 |
| 6 | Reputation | `@dat/reputation-service` | 3006 | PostgreSQL (`dat_reputation`) + Redis | 2 |
| 7 | GraphQL | `@dat/graphql-service` | 3007 | Redis (federation) | 2 |
| 8 | Anomaly Detection | `@dat/anomaly-detection-service` | 3008 | Redis | 3 |
| 9 | Audit Storage | `@dat/audit-storage-service` | 3009 | Redis + MinIO | 3 |
| 10 | Verifier (DVN) | `@dat/verifier-service` | 3010 | PostgreSQL (`dat_verifier`) | 4 |
| 11 | ZK Proofs | `@dat/zk-service` | 3011 | PostgreSQL (`dat_zk`) + MinIO | 4 |
| 12 | TEE Attestation | `@dat/tee-attestation-service` | 3012 | PostgreSQL (`dat_tee`) + MinIO | 4 |
| 13 | Escrow | `@dat/escrow-service` | 3013 | PostgreSQL (`dat_escrow`) | 4 |
| 14 | Chatbot | `@dat/chatbot-service` | 3014 | Redis | Demo |
| 15 | Agent Registry | `@dat/agent-registry-service` | 3015 | PostgreSQL (`dat_identity`) + Redis | 1 |
| 16 | Org & Webhook | `@dat/org-webhook-service` | 3016 | PostgreSQL (`dat_identity`) + Redis | 1 |

### 3.2 Shared Libraries

| Package | Path | Purpose |
|---------|------|---------|
| `@dat/crypto` | `src/shared/crypto` | Ed25519 signing, SHA-256 hashing, multibase encoding |
| `@dat/types` | `src/shared/types` | Shared TypeScript interfaces and enums |
| `@dat/protocols` | `src/shared/protocols` | MCP and A2A protocol definitions |
| `@dat/security` | `src/shared/security` | Authentication and authorization helpers |
| `@dat/utils` | `src/shared/utils` | General utility functions |
| `@dat/identity-common` | `src/shared/identity-common` | Shared auth middleware factories (DI-based `createAuthenticateAPIKey`), session storage, used by identity, agent-registry, org-webhook |

### 3.3 Common Service Stack

Every service uses a consistent technology stack:

```
Express.js 4.18    - HTTP server
Helmet 8.x         - Security headers
Winston 3.11       - Structured logging
Zod 3.22           - Request validation
ioredis 5.3        - Redis client (ESM shim: import RedisModule from 'ioredis'; const Redis = (RedisModule as any).default || RedisModule)
prom-client 15.1   - Prometheus metrics (/metrics endpoint)
express-rate-limit 8.x - Application-level rate limiting
cors               - Cross-origin resource sharing
compression        - Response compression
cookie-parser      - Cookie parsing (COOKIE_SECRET for signed cookies)
```

Services with databases additionally use:
```
@prisma/client 7.3      - ORM for PostgreSQL (ESM, driver adapter pattern)
@prisma/adapter-pg      - PostgreSQL driver adapter (PrismaPg)
prisma.config.ts        - Per-service Prisma configuration
```

All services use ESM (`"type": "module"`, `.js` extensions in imports, `nodenext` module resolution).

---

## 4. Data Architecture

### 4.1 Database Topology

```
PostgreSQL Instance (Port 5432)
  |
  +-- dat_identity     (Identity Service)
  |     - users, organizations, agents, agent_api_keys
  |     - attestations, did_cache, verification_requests
  |     - credentials, webhooks, preferences
  |
  +-- dat_binding      (Binding Service)
  |     - bindings, binding_sessions, consent_records
  |     - human_identities, delegation_templates, spending_records
  |
  +-- dat_auth         (Authorization Service)
  |     - policies, permission_grants, authorization_logs
  |
  +-- dat_reputation   (Reputation Service)
  |     - reputation_scores, reputation_history, trust_signals
  |     - cross_platform_scores, badges, reputation_disputes
  |     - oracle_verifications, taas_api_keys
  |
  +-- dat_verifier     (Verifier/DVN Service)
  |     - verifiers, verification_rounds
  |     - round_assignments, verification_votes
  |
  +-- dat_zk           (ZK Service)
  |     - zk_credentials, zk_proofs
  |     - verification_keys, circuit_artifacts
  |
  +-- dat_tee          (TEE Attestation Service)
  |     - tee_attestations, enclave_measurements, tcb_info
  |
  +-- dat_escrow       (Escrow Service)
        - bonds, escrows, slash_events, bond_transactions

TimescaleDB Instance
  |
  +-- dat_events       (Monitoring Service)
        - agent_events (hypertable, time-partitioned)

Redis (Port 6379)
  |
  +-- Sessions & tokens
  +-- Cache layer
  +-- Rate limiting counters
  +-- Pub/Sub for real-time events
  +-- GraphQL subscription state
  +-- Trust score caches (dat:reputation:decay:*, dat:reputation:velocity:*, dat:reputation:diversity:*)
  +-- Bond multiplier cache (dat:reputation:bond:*)
  +-- Oracle top-100 tracking (dat:oracle:top100)
  +-- TaaS API key cache (dat:taas:key:*) + usage counters (dat:taas:usage:*)

MinIO (Port 9000, Console: 9001)
  |
  +-- dat-audit-logs        (Immutable audit logs with hash chains)
  +-- dat-zk-circuits       (Compiled ZK circuit artifacts)
  +-- dat-agent-artifacts   (Agent-related artifacts)
  +-- dat-backups           (System backups)
  +-- dat-credentials       (Credential storage)
  +-- dat-ml-models         (ML model storage)
```

### 4.2 Key Database Schemas

#### Identity Service (`dat_identity`)

```
User
  - id, email, passwordHash, organizationId
  - role (admin | developer | viewer)
  - preferences (JSON)

Organization
  - id, did, name, contactEmail, website
  - apiKeyHash, verificationStatus
  - didDocument (JSON)

Agent
  - id, did, name, description, version
  - providerOrgDid -> Organization.did
  - agentCard (JSON), trustScore
  - verificationStatus (pending | verified | revoked)
  - verificationLevel (none | basic | standard | enhanced | maximum)

AgentAPIKey
  - id, agentDid -> Agent.did
  - keyHash, name, permissions (JSON)
  - rateLimit, expiresAt, lastUsedAt

Attestation
  - id, agentDid -> Agent.did
  - type (code_audit | security_review | compliance_check)
  - issuer, certificateUrl, expiresAt
```

#### Reputation Service (`dat_reputation`)

```
ReputationScore
  - agentDid (PK)
  - trustScore, reliabilityScore, performanceScore
  - complianceScore, securityScore
  - totalInteractions, successfulActions, failedActions
  - avgResponseTime, p95ResponseTime, uptime
  - fraudIncidents, violations, warnings, endorsements
  - investigationState (active | investigating | frozen | blacklisted)
  - shadowReliability, shadowPerformance, shadowCompliance, shadowSecurity
  - preFreezeScores (JSON), frozenAt
  - oracleVerificationStatus, lastOracleVerifiedAt

ReputationHistory
  - id, agentDid, trustScore, timestamp
  - changeReason, previousScore

TrustSignal
  - id, agentDid, signalType (positive | negative)
  - category, weight, source, details

CrossPlatformScore
  - id, agentDid, platformName
  - externalScore, normalizedScore, lastSynced

OracleVerification
  - id, agentDid, verifierUserId, verifierName
  - status (assigned | in_progress | completed | expired)
  - verdict (pass | fail), notes, evidence (JSON)
  - assignedAt, startedAt, completedAt, expiresAt

TaaSApiKey
  - id, ownerName, ownerEmail, organizationDid
  - keyHash (unique, SHA-256), keyPrefix (first 12 chars)
  - tier (free | starter | pro | enterprise)
  - monthlyQuota, ratePerSecond
  - currentMonthUsage, usageResetAt
  - enabled, lastUsedAt
```

#### Verifier/DVN Service (`dat_verifier`)

```
Verifier
  - id, did, name, endpoint
  - trustScore, totalVotes, accurateVotes
  - bondAmount, isActive, specializations

VerificationRound
  - id, agentDid, status (pending | voting | completed | expired)
  - consensusThreshold, requiredVerifiers
  - result (verified | rejected | inconclusive)
  - finalScore, completedAt

VerificationVote
  - id, roundId -> VerificationRound.id
  - verifierId -> Verifier.id
  - vote (approve | reject | abstain)
  - confidence, evidence (JSON), reasoning
```

#### ZK Service (`dat_zk`)

```
ZKCredential
  - id, agentDid, credentialType
  - commitment, nullifierHash
  - issuedAt, expiresAt, isRevoked

ZKProof
  - id, credentialId -> ZKCredential.id
  - proofData (JSON), publicSignals
  - verificationStatus (pending | valid | invalid)
  - verifiedAt

VerificationKey
  - id, circuitName, keyData (JSON)
  - version, isActive
```

#### Escrow Service (`dat_escrow`)

```
Bond
  - id, organizationDid, agentDid
  - amount, currency, status (active | released | slashed)
  - depositedAt, releasedAt

Escrow
  - id, bondId -> Bond.id
  - operationType, amount, status
  - lockedAt, releaseAfter, releasedAt

SlashEvent
  - id, bondId -> Bond.id
  - amount, reason, evidence (JSON)
  - proposedBy, status (proposed | approved | executed | rejected)
  - votesFor, votesAgainst

BondTransaction
  - id, bondId -> Bond.id
  - type (deposit | release | slash | refund)
  - amount, balanceAfter, timestamp
```

---

## 5. API Gateway & Routing

### 5.1 Nginx Configuration

The Nginx gateway handles all inbound traffic with comprehensive security, rate limiting, and service routing.

**Ports:**
- `80` / `443` - API traffic (HTTPS with TLS 1.2/1.3)
- `8080` - Website & demo static files

### 5.2 Rate Limiting Zones

| Zone | Limit | Purpose |
|------|-------|---------|
| `api_limit` | 100 req/s per IP | General API protection |
| `agent_limit` | 50 req/s per agent DID | Per-agent throttling |
| `auth_limit` | 5 req/min | Authentication endpoints |
| `signup_limit` | 1 req/min (3/hr) | Registration protection |
| `api_key_limit` | 10 req/min | API key operations |
| `verifier_limit` | 20 req/s | DVN verifier endpoints |
| `zk_limit` | 30 req/s | ZK proof operations |
| `tee_limit` | 20 req/s | TEE attestation |
| `escrow_limit` | 20 req/s | Escrow operations |

### 5.3 Service Routing Map

```
NGINX ROUTING (variable-based proxy_pass with resolver 127.0.0.11 valid=30s)

--- Identity Domain (decomposed Feb 2026) ---

/api/v1/auth/*                       -> identity-service:3001   (auth only)
/api/v1/auth/preferences/*           -> identity-service:3001

/api/v1/agents/*/webhooks/*          -> org-webhook-service:3016 (regex match, evaluated first)
/api/v1/agents/*                     -> agent-registry-service:3015 (prefix match)
/api/v1/did/*                        -> agent-registry-service:3015
/api/v1/verification/*               -> agent-registry-service:3015

/api/v1/organizations/*              -> org-webhook-service:3016
/api/v1/webhooks/*                   -> org-webhook-service:3016
/api/v1/security/*                   -> org-webhook-service:3016

--- Other Services ---

/api/v1/bindings/*       -> binding-service:3002
/api/v1/sessions/*       -> binding-service:3002
/api/v1/consent/*        -> binding-service:3002
/api/v1/delegation/*     -> binding-service:3002

/api/v1/authorize/*      -> authorization-service:3003
/api/v1/policies/*       -> authorization-service:3003

/gateway/*               -> gateway-service:3004

/api/v1/events/*         -> monitoring-service:3005
/api/v1/risk/*           -> monitoring-service:3005
/api/v1/alerts/*         -> monitoring-service:3005
/api/v1/usage/*          -> monitoring-service:3005

/api/v1/reputation/*     -> reputation-service:3006
/api/v1/signals/*        -> reputation-service:3006
/api/v1/badges/*         -> reputation-service:3006
/api/v1/disputes/*       -> reputation-service:3006
/api/v1/leaderboard/*    -> reputation-service:3006
/api/v1/oracle/*         -> reputation-service:3006
/api/v1/public/trust/*   -> reputation-service:3006  (TaaS — X-TaaS-API-Key auth)

/graphql                 -> graphql-service:3007  (+ WebSocket)

/api/v1/anomaly/*        -> anomaly-detection-service:3008
/api/v1/detect/*         -> anomaly-detection-service:3008

/api/v1/audit/*          -> audit-storage-service:3009
/api/v1/integrity/*      -> audit-storage-service:3009
/api/v1/export/*         -> audit-storage-service:3009

/api/v1/verifiers/*      -> verifier-service:3010
/api/v1/rounds/*         -> verifier-service:3010

/api/v1/zk/*             -> zk-service:3011

/api/v1/tee/*            -> tee-attestation-service:3012

/api/v1/escrow/*         -> escrow-service:3013
/api/v1/slashing/*       -> escrow-service:3013

/api/v1/chat/*           -> chatbot-service:3014
```

> **Note:** Nginx uses `resolver 127.0.0.11 valid=30s ipv6=off` (Docker internal DNS) with variable-based `proxy_pass` for dynamic DNS resolution. This replaces the previous `upstream` block pattern and eliminates 502 errors after container recreation. The `/agents/*/webhooks` split uses nginx regex location (`~`) which is evaluated before the prefix location for `/agents`.

### 5.4 Security Headers

```
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
X-XSS-Protection: 1; mode=block
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=(), usb=()
Strict-Transport-Security: max-age=63072000 (2 years)
Content-Security-Policy: configured
```

**Blocked:** `.git`, `.env`, dotfiles, `TRACK`/`TRACE`/`CONNECT` methods.

---

## 6. Security Architecture

### 6.1 Zero-Trust Principles

1. **Never trust, always verify** - Every request verified regardless of source
2. **Least privilege** - Agents receive minimum permissions needed
3. **Assume breach** - All logging and monitoring assumes compromise
4. **Verify explicitly** - All identity claims verified cryptographically
5. **Defense in depth** - Multiple independent security layers

### 6.2 Authentication Flow

```
Client Request
     |
     v
[Nginx: TLS + Rate Limit + IP Check]
     |
     v
[Service: JWT Token Validation]
     |
     v
[Service: DID Signature Verification]
     |
     v
[OPA: Policy Evaluation]
     |
     v
[Authorization: Scope + Limit Check]
     |
     v
[Monitoring: Behavioral Analysis (async)]
     |
     v
Authorized Response
```

### 6.3 Multi-Layer Security

| Layer | Component | Mechanism |
|-------|-----------|-----------|
| **Network** | Nginx + Cloudflare WAF | TLS 1.2/1.3, rate limiting, IP filtering, OWASP Top 10 protection |
| **IDS** | fail2ban | 4 jails: SSH (3 attempts/2h), nginx auth (10/1h), path scanner (20/2h), login brute force (15/1h) |
| **Application** | Express + Helmet | Security headers, CORS, input validation, CSP (no `unsafe-inline`) |
| **Authentication** | Identity Service | httpOnly cookie auth (`dat_api_key`), API keys (SHA-256 hashed), 2FA/TOTP, DID verification, TaaS API keys (`X-TaaS-API-Key` header with SHA-256 hashed storage, tiered rate limits) |
| **Authorization** | OPA + API Key Scoping | Declarative Rego policies, 16 granular API key scopes via `requireScopes()` middleware |
| **Cryptographic** | ZK Service | Zero-knowledge proofs, selective disclosure |
| **Hardware** | TEE Service | SGX/TDX/SEV-SNP enclave verification |
| **Economic** | Escrow Service | Bond deposits, slashing for misbehavior |
| **Behavioral** | Anomaly Detection | ML-powered real-time analysis |
| **Data at Rest** | LUKS2 | AES-256-XTS encryption on Docker volumes |
| **Password Policy** | Identity Service | 8-128 chars, uppercase + lowercase + number + symbol, PBKDF2 600K iterations |

### 6.4 OPA Policy Engine

The Authorization Service integrates with Open Policy Agent (port 8181) for declarative policy evaluation. Two policy files:

**`dat.rego`** - Core authorization:
```rego
package dat.authorization

default allow := false

allow if {
    agent_verified
    human_authorized
    action_permitted
    within_limits
    not_anomalous
}
```

**`dvn.rego`** - DVN-specific policies with dynamic scoping:
```rego
package dat.authz

risk_threshold_quarantine := 0.4
risk_threshold_kill := 0.7

action_status := "authorized" if { allow }
  else := "quarantined" if { is_quarantined_and_high_risk }
  else := "killed" if { is_red_zone }
```

---

## 7. Cryptographic Infrastructure

### 7.1 Standards

| Purpose | Algorithm | Library |
|---------|-----------|---------|
| Agent Identity | Ed25519 | `@noble/ed25519` |
| Request Signing | Ed25519 | `@noble/ed25519` |
| Hashing | SHA-256, SHA-512, BLAKE2 | `@noble/hashes` |
| Symmetric Encryption | AES-256-GCM | Node.js `crypto` |
| Key Derivation | Argon2id | Node.js `crypto` |
| ZK Proofs | Groth16 / PLONK | `snarkjs`, `circomlibjs` |
| PKI / Certificates | X.509 | `pkijs`, `node-forge` |
| CBOR Encoding | CBOR | `cbor` |
| ASN.1 Parsing | ASN.1 | `asn1js` |
| Encoding | Base64url, Multibase | `base64url`, `multibase` |

### 7.2 Request Signing Protocol

```typescript
interface SignedRequest {
  payload: string;       // Base64-encoded request body
  signature: string;     // Ed25519 signature
  agentDid: string;      // Signing agent's DID
  timestamp: number;     // Unix timestamp (ms)
  nonce: string;         // Unique per request (UUID v4)
}

// Signature = Ed25519.sign(privateKey, SHA256(payload + timestamp + nonce))
```

---

## 8. Identity & DID System

### 8.1 DID Method: `did:dat`

```
did:dat:<network>:<type>_<identifier>

Examples:
  did:dat:mainnet:agent_7x8f9g2h1j3k4l5m
  did:dat:testnet:org_acme_corp_abc123
  did:dat:mainnet:human_xyz789
```

### 8.2 DID Document

```json
{
  "@context": ["https://www.w3.org/ns/did/v1", "https://datops.ai/ns/v1"],
  "id": "did:dat:mainnet:agent_7x8f9g2h1j3k4l5m",
  "controller": "did:dat:mainnet:org_acme_corp",
  "verificationMethod": [{
    "id": "did:dat:mainnet:agent_7x8f9g2h1j3k4l5m#primary",
    "type": "Ed25519VerificationKey2020",
    "publicKeyMultibase": "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK"
  }],
  "authentication": ["...#primary"],
  "assertionMethod": ["...#primary"],
  "service": [{
    "type": "AgentCard",
    "serviceEndpoint": "https://api.datops.ai/agents/.../card"
  }],
  "datMetadata": {
    "version": "1.0.0",
    "agentType": "autonomous",
    "runtimeEnvironment": "cloud",
    "frameworkId": "anthropic-mcp-1.0"
  }
}
```

### 8.3 Agent Card

Agent Cards extend Google's A2A Agent Card specification with DAT verification fields:

```json
{
  "agentId": "did:dat:mainnet:agent_7x8f9g2h1j3k4l5m",
  "name": "ACME Shopping Assistant",
  "version": "2.1.0",
  "provider": {
    "organization": "ACME Corp",
    "organizationDid": "did:dat:mainnet:org_acme_corp"
  },
  "capabilities": {
    "protocols": ["mcp-1.0", "a2a-1.0"],
    "actions": [
      { "name": "search_products", "riskLevel": "low" },
      { "name": "purchase_item", "riskLevel": "high",
        "requiresHumanApproval": true,
        "spendingLimit": { "maxAmount": 500, "currency": "USD" }
      }
    ]
  },
  "verification": {
    "status": "verified",
    "level": "enhanced",
    "verifiedBy": "did:dat:mainnet:verifier_dat_official"
  },
  "reputation": {
    "trustScore": 94.5,
    "totalInteractions": 1250000,
    "successRate": 99.2
  },
  "compliance": {
    "hipaa": true, "gdpr": true, "soc2": true,
    "euAiAct": { "riskCategory": "limited", "transparencyCompliant": true }
  }
}
```

### 8.4 Verification Levels

| Level | Requirements | Use Cases |
|-------|-------------|-----------|
| **Basic** | Email + Device fingerprint | Low-risk browsing, search |
| **Standard** | Basic + SMS/TOTP | Shopping, limited transactions |
| **Enhanced** | Standard + Biometric (face/voice) | Financial transactions |
| **Maximum** | Enhanced + Government ID | High-value, regulated actions |

---

## 9. Trust & Reputation Engine

### 9.1 Four-Pillar Trust Score

The trust score is a weighted composite of four independent pillars:

```
Trust Score = (Reliability × 0.30) + (Performance × 0.25) + (Compliance × 0.25) + (Security × 0.20)

Where:
  Reliability   = f(successRate, uptime, failedActions)          weight: 0.30
  Performance   = f(avgResponseTime, p95ResponseTime, uptime)    weight: 0.25
  Compliance    = f(violations, warnings, blockedActions)        weight: 0.25
  Security      = f(fraudIncidents)                              weight: 0.20
```

Each pillar is scored 0-100. The composite trust score is clamped to [0, 100]. A **cross-pillar minimum floor** applies: if any single pillar falls below 20, the overall trust score is capped at 50 regardless of other pillars.

#### Diminishing Returns

Positive score adjustments are subject to diminishing returns to prevent trivial farming:

```
Score < 70:  1.0x multiplier (full gains)
Score 70-84: 0.5x multiplier (half gains)
Score 85-94: 0.25x multiplier (quarter gains)
Score 95+:   0.10x multiplier (minimal gains)
```

Penalties are never diminished — fraud and violations hit equally hard at all score levels.

Additional anti-farming mechanisms:
- **Velocity cap**: Max +10 trust gain per 24h (Redis: `dat:reputation:velocity:*`)
- **Time-based maturity**: 0.5x gains for first 7 days, 0.75x for 7-30 days, 1.0x after 30 days
- **Diversity weighting**: Repeated identical actions give diminishing trust (1.0x→0.5x→0.25x per 24h, Redis: `dat:reputation:diversity:*`)
- **Glass floor drops**: Fraud at trust ≥85 drops to 60; violation at ≥85 drops to 70. High trust is fragile.

### 9.2 Trust Signal Processing

```
[Agent Action] -> [Signal Extraction] -> [Weight Calculation] -> [Score Update]
                         |
                         v
                  +- positive signal (endorsement, success, compliance)
                  +- negative signal (failure, violation, anomaly)
                  +- neutral signal (routine operation)
```

#### Signal Decay & Caching

Signals use **14-day half-life exponential decay** (`decay = 0.5 ^ (ageInDays / 14)`). The per-agent `signalAdjustment` (sum of all decayed signal weights) is cached in Redis (`dat:reputation:decay:{did}`) with three update paths:
1. **Inline refresh** on signal mutations (immediate accuracy)
2. **Background worker** every 15 minutes (accounts for natural aging)
3. **Synchronous fallback** on cache miss (computes from DB)

**Future optimization paths (not yet implemented):**
- **Database column**: Add `cached_signal_adjustment` to `ReputationScore` — eliminates Redis dependency for decay reads, survives Redis restarts without cold-start recomputation
- **Hybrid (Redis + DB)**: Redis for sub-millisecond hot reads, DB column for durable persistence — background worker updates both, DB serves as fallback on Redis miss

### 9.3 Investigation & Shadow Scoring

Agents can be placed under investigation, frozen, or blacklisted by administrators:

| State | Effect |
|-------|--------|
| `active` | Normal operation |
| `investigating` | Normal operation, flagged for review |
| `frozen` | Trust locked at 30, can't earn trust (403), excluded from leaderboard. Shadow scores continue computing in background |
| `blacklisted` | Trust reset to 0, permanent — can never recover |

**Shadow scoring**: When an agent is frozen, `shadow_*` fields track what scores would be if not frozen. On **exoneration**, scores restore using: `finalScore = preFreeze + (heldGains × 0.5) + (penalties × 1.0)` per pillar, clamped [0, 100].

### 9.4 Oracle Verification

Human-in-the-loop verification for top 100 agents to prevent systemic gaming:
- Admin assigns verification → starts review → completes with pass/fail
- Pass: `oracle_verified` platinum badge (90-day expiry, requires re-verification)
- Fail: Investigation triggered
- Background worker (30-min interval): auto-expires overdue verifications and expired badges, tracks top-100 changes via Redis diff

### 9.5 Bond Trust Multiplier

Agents with active escrow bonds receive a trust multiplier:
```
multiplier = 1.0 + min(totalActiveBond / 100000, 0.5)   → range 1.0x to 1.5x
```
Applied after signal adjustment, before cross-pillar floor check. Only if score > 0 and `investigationState === 'active'`. Escrow service notifies reputation on bond changes.

### 9.6 Trust as a Service (TaaS) API

A public API for external platforms to query DAT trust scores, authenticated via `X-TaaS-API-Key` header. API keys are SHA-256 hashed for storage (plaintext shown only at creation).

**Tier Quotas:**

| Tier | Monthly Requests | Rate (req/sec) |
|------|-----------------|----------------|
| `free` | 1,000 | 5 |
| `starter` | 10,000 | 20 |
| `pro` | 100,000 | 50 |
| `enterprise` | Unlimited | 200 |

**Public Endpoints** (`/api/v1/public/trust/`):

| Method | Path | Description |
|--------|------|-------------|
| GET | `/:agentDid` | Trust score + all 4 pillars |
| GET | `/:agentDid/pillars` | Detailed pillar breakdown with weights and metrics |
| POST | `/batch` | Bulk lookup (up to 100 DIDs per request) |
| GET | `/:agentDid/badges` | Active badges |
| GET | `/:agentDid/verify` | Quick boolean: is agent trusted above threshold? |

**Admin Endpoints** (`/api/v1/public/trust/admin/`):

| Method | Path | Description |
|--------|------|-------------|
| POST | `/keys` | Create API key (returns plaintext key once) |
| GET | `/keys` | List all keys (prefix, tier, usage) |
| PATCH | `/keys/:id` | Update tier/enabled |
| DELETE | `/keys/:id` | Revoke key |
| GET | `/usage` | Aggregate usage statistics |

**Auth flow**: `X-TaaS-API-Key` header → SHA-256 hash → Redis cache lookup (`dat:taas:key:{hash}`, 5-min TTL) → fallback to Prisma → check enabled, monthly quota, rate limit → increment usage in Redis (`dat:taas:usage:{keyId}:{YYYY-MM}`).

### 9.7 Reputation History

All score changes are tracked with full audit trail:
- Score snapshots at every change
- Change reason and triggering event
- Previous score for comparison
- Cross-platform score normalization

---

## 10. Decentralized Verification Network (DVN)

### 10.1 Architecture

The DVN replaces single-entity verification with a consensus-based model using independent verifier nodes.

```
[Agent Requests Verification]
           |
           v
   [Verification Round Created]
           |
           v
   [Verifiers Assigned (3-7 nodes)]
           |
     +-----+-----+-----+
     |     |     |     |
     v     v     v     v
  [Vote] [Vote] [Vote] [Vote]
     |     |     |     |
     +-----+-----+-----+
           |
           v
   [Consensus Check (67% threshold)]
           |
     +-----+-----+
     v           v
  [Verified]  [Rejected]
```

### 10.2 Configuration

| Parameter | Value |
|-----------|-------|
| Consensus Threshold | 67% (2/3 majority) |
| Minimum Verifiers | 3 per round |
| Maximum Verifiers | 7 per round |
| Voting Deadline | 24 hours |
| Verifier Bond Required | Yes (via Escrow Service) |

### 10.3 Verifier Selection

Verifiers are selected based on:
- Trust score and accuracy history
- Specialization match (e.g., healthcare, fintech)
- Bond amount (skin in the game)
- No conflict of interest with the agent being verified

---

## 11. Zero-Knowledge Proof System

### 11.1 ZK Architecture

```
[Credential Issuance]           [Proof Generation]        [Verification]
       |                              |                         |
  [Issuer creates               [Prover generates          [Verifier checks
   commitment +                  proof from                 proof against
   nullifier hash]               private inputs]            verification key]
       |                              |                         |
  [Store in dat_zk]             [Submit proof]             [Return valid/invalid]
```

### 11.2 Use Cases

| Scenario | What's Proven | What's Hidden |
|----------|--------------|---------------|
| **Identity Masking** | Agent has valid human binding | Human's actual identity |
| **Compliance Proof** | Agent meets HIPAA requirements | Specific audit details |
| **Financial Proof** | Spending within authorized limits | Exact transaction amounts |
| **Age Verification** | User is over 18 | Exact date of birth |

### 11.3 Technology

- **Circuit Language:** Circom (via `circomlibjs`)
- **Proof System:** Groth16 / PLONK (via `snarkjs`)
- **Circuit Storage:** MinIO (`dat-zk-circuits` bucket)
- **Nullifier Management:** PostgreSQL (`dat_zk` database)

---

## 12. TEE Attestation Layer

### 12.1 Supported TEE Types

| Platform | Technology | Verification |
|----------|-----------|-------------|
| Intel SGX | Software Guard Extensions | Quote verification via Intel Attestation Service |
| Intel TDX | Trust Domain Extensions | TD Quote verification |
| AMD SEV-SNP | Secure Encrypted Virtualization | SNP report verification |

### 12.2 Attestation Flow

```
[Agent in Enclave] -> [Generate Quote] -> [Submit to TEE Service]
                                                   |
                                          [Parse Quote Format]
                                                   |
                                    [Certificate Chain Validation]
                                                   |
                                    [TCB Status Check (Intel cache)]
                                                   |
                                    [Enclave Measurement Allowlist]
                                                   |
                                          [Return Attestation]
```

### 12.3 Implementation

- **ASN.1 Parsing:** `asn1js` for certificate parsing
- **CBOR Decoding:** `cbor` for attestation report decoding
- **PKI Validation:** `pkijs` + `node-forge` for certificate chain verification
- **TCB Cache:** PostgreSQL table with Intel TCB information

---

## 13. Escrow & Slashing Mechanics

### 13.1 Bond Lifecycle

```
[Organization] -> [Deposit Bond] -> [Bond Active]
                                        |
                              [Agent Performs Actions]
                                        |
                            +-----------+-----------+
                            |                       |
                    [Good Behavior]          [Misbehavior Detected]
                            |                       |
                    [Bond Released]          [Slash Proposal]
                                                    |
                                            [DVN Votes on Slash]
                                                    |
                                        +-----------+-----------+
                                        |                       |
                                [Slash Executed]        [Slash Rejected]
                                  (funds seized)          (bond intact)
```

### 13.2 Escrow for High-Risk Operations

```
[High-Risk Request] -> [Lock Escrow] -> [Execute Operation] -> [Cooldown Period]
                                                                      |
                                                              [Monitoring Check]
                                                                      |
                                                        +------+------+
                                                        |             |
                                                   [Release]    [Dispute]
```

### 13.3 Multi-Currency Support

Bonds and escrows support multiple currencies with configurable amounts per operation type.

---

## 14. Anomaly Detection Pipeline

### 14.1 ML Ensemble

The anomaly detection service uses a three-model ensemble:

| Model | Weight | Strength |
|-------|--------|----------|
| **Isolation Forest** | 0.40 | Detects outliers in high-dimensional feature space |
| **Autoencoder** | 0.35 | Learns normal behavior patterns, flags deviations |
| **LSTM Predictor** | 0.25 | Time-series prediction, catches temporal anomalies |

### 14.2 Detection Pipeline

```
[Event Stream] -> [Feature Extraction] -> [ML Ensemble] -> [Risk Score]
                        |                       |                |
                  - Velocity metrics       - Isolation Forest    |
                  - Pattern analysis       - Autoencoder         v
                  - Context features       - LSTM           [Decision Engine]
                  - Behavioral profile                           |
                                                    +------+----+-----+------+
                                                    |      |          |      |
                                                 < 0.3  0.3-0.7   0.7-0.9  > 0.9
                                                    |      |          |      |
                                                  ALLOW  STEP-UP   BLOCK   KILL
                                                         AUTH      + ALERT SWITCH
```

### 14.3 Auto-Training

The system supports automatic model retraining:
- Configurable minimum events threshold (default: 100)
- Training triggered when sufficient behavioral data is buffered
- Models stored in MinIO (`dat-ml-models` bucket)
- Statistical analysis via `simple-statistics` library

---

## 15. Observability Stack

### 15.1 Prometheus Metrics

**Scrape Configuration:**

| Target | Interval | Metrics |
|--------|----------|---------|
| 16 DAT Services | 10s | HTTP latency, request count, error rate, active connections |
| Nginx | 30s | Connection count, request rate, upstream status |
| Redis | 30s | Memory usage, connected clients, hit/miss ratio |
| PostgreSQL | 30s | Active connections, query duration, table sizes |
| MinIO | 30s | Bucket sizes, request throughput, error count |
| OPA | 30s | Policy evaluation count, decision latency |

**Metrics Endpoint:** Each service exposes `/metrics` via `prom-client`.

### 15.2 Grafana Dashboards

Pre-configured dashboards in `infrastructure/grafana/provisioning/`:

- Service Health & Uptime
- API Latency & Throughput
- Error Rates & Exceptions
- Database Performance
- DVN Consensus Metrics
- ZK Proof Generation Times
- TEE Attestation Status
- Trust Score Distribution
- Anomaly Detection Alerts

### 15.3 Logging

All services use Winston with structured JSON logging:

```json
{
  "level": "info",
  "message": "Agent verified",
  "service": "identity-service",
  "agentDid": "did:dat:testnet:agent_xxx",
  "timestamp": "2026-02-07T12:00:00.000Z",
  "requestId": "req_abc123",
  "duration": 45
}
```

---

## 16. Deployment Architecture

### 16.1 Production Environment

**Server:** VPS at `<YOUR_VPS_IP>`
**Access:** Cloudflare Tunnel (TLS termination)
**Domain:** `datops.ai` / `www.datops.ai`

### 16.2 Docker Compose Orchestration

**Development:** `docker-compose.yml`
**Production:** `docker-compose.prod.yml`

Production resource limits:

| Service | Memory | CPU |
|---------|--------|-----|
| Most services | 256 MB | 0.50 cores |
| ZK Service | 384 MB | 0.50 cores |
| Nginx | 128 MB | 0.25 cores |
| PostgreSQL | 1024 MB | 1.00 core |
| Redis | 256 MB | 0.50 cores |

### 16.3 Container Dependencies

```
postgres ─────> identity-service ──> gateway-service
    |               |
    +──> agent-registry-service (shares dat_identity)
    |               |
    +──> org-webhook-service (shares dat_identity)
    |
    +──> binding-service
    |               |
    +──> authorization-service ──> (OPA)
    |
    +──> reputation-service
    |
    +──> verifier-service
    |
    +──> zk-service ──────> (MinIO)
    |
    +──> tee-attestation-service ──> (MinIO)
    |
    +──> escrow-service

timescaledb ──> monitoring-service

redis ──> anomaly-detection-service
    |
    +──> graphql-service
    |
    +──> chatbot-service
    |
    +──> audit-storage-service ──> (MinIO)
```

### 16.4 Database Initialization

PostgreSQL databases are created via `infrastructure/postgres/init.sql`:

```sql
CREATE DATABASE dat_identity;
CREATE DATABASE dat_binding;
CREATE DATABASE dat_auth;
CREATE DATABASE dat_events;
CREATE DATABASE dat_reputation;
CREATE DATABASE dat_verifier;
CREATE DATABASE dat_zk;
CREATE DATABASE dat_tee;
CREATE DATABASE dat_escrow;
```

### 16.5 Environment Configuration

Production secrets are managed via `.env` (chmod 600):

```
POSTGRES_PASSWORD=<generated>
REDIS_PASSWORD=<generated>
MINIO_ROOT_USER=dat-admin
MINIO_ROOT_PASSWORD=<generated>
GRAFANA_ADMIN_PASSWORD=<generated>
ANTHROPIC_API_KEY=<configured>
TOTP_ENCRYPTION_KEY=<64-char hex>          # Critical for 2FA — losing it locks out all 2FA users
COOKIE_SECRET=<generated>                  # Shared across identity, agent-registry, org-webhook
CREDENTIAL_ENCRYPTION_KEY=<generated>      # AES-256-GCM for credential encryption
```

Additional critical files on VPS:
- `/root/.luks-key` (chmod 400) — LUKS encryption key. **If lost, ALL encrypted data is permanently unrecoverable.**
- `/root/docker-encrypted.img` — 20GB LUKS2 encrypted loopback containing all Docker volumes

---

## 17. SDK & Client Libraries

### 17.1 Agent SDK (`@dat/agent-sdk`)

**Path:** `packages/agent-sdk/`
**Output:** Dual CJS/ESM build via `tsup`

```typescript
import { DATAgent } from '@dat/agent-sdk';

const agent = new DATAgent({
  did: 'did:dat:testnet:agent_xxx',
  privateKey: '...',
  baseUrl: 'https://api.datops.ai'
});

// Register agent
await agent.register({ name: 'My Agent', capabilities: [...] });

// Verify identity
const verification = await agent.verify();

// Sign request
const signed = await agent.signRequest(payload);
```

### 17.2 Detection Pixel (`@dat/detection-pixel`)

**Path:** `packages/detection-pixel/`
**Output:** Minified browser bundle (`dat-detect.min.js`)
**Global:** `window.DAT`

```html
<script src="https://cdn.datops.ai/detect.js" data-site-id="your-id"></script>
```

Detects AI agent traffic on websites using behavioral fingerprinting, header analysis, and traffic pattern recognition.

### 17.3 Language SDKs

| Language | Package | Path | Status |
|----------|---------|------|--------|
| JavaScript/TypeScript | `@datops/dat-sdk` | `sdks/javascript/` | Available |
| Python | `datops-dat-sdk` | `sdks/python/` | Available |

Both SDKs include: agent CRUD, DID operations (resolve/update/deactivate), bindings, authorization checks, reputation (scores, signals, leaderboard), badges, disputes, audit logs, anomaly detection. Default base URL: `https://www.datops.ai`.

---

## 18. API Reference

### 18.1 Identity Service (Port 3001) — Auth Only

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/auth/register` | None | Register user/org |
| POST | `/api/v1/auth/login` | None | Login, get session cookie |
| GET | `/api/v1/auth/me` | Cookie/API Key | Get current user |
| POST | `/api/v1/auth/change-password` | Cookie/API Key | Change password |
| POST | `/api/v1/auth/2fa/setup` | Cookie/API Key | Setup 2FA/TOTP |
| POST | `/api/v1/auth/2fa/verify` | Cookie/API Key | Verify 2FA code |
| POST | `/api/v1/auth/2fa/disable` | Cookie/API Key | Disable 2FA |
| GET | `/api/v1/auth/preferences` | Cookie/API Key | Get user preferences |
| PUT | `/api/v1/auth/preferences` | Cookie/API Key | Update user preferences |

### 18.1a Agent Registry Service (Port 3015)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/agents` | Cookie/API Key | Register agent |
| GET | `/api/v1/agents/:did` | Cookie/API Key | Get agent details |
| GET | `/api/v1/agents/public/verified` | None | List verified agents (public) |
| PUT | `/api/v1/agents/:did/card` | Cookie/API Key | Update agent card |
| POST | `/api/v1/did/resolve` | None | Resolve DID document |
| POST | `/api/v1/verification/:did/request` | Cookie/API Key | Request verification |
| GET | `/api/v1/verification/agents/:did/status` | None | Check verification status |
| POST | `/api/v1/agents/:did/credentials` | Cookie/API Key | Create credential |
| GET | `/api/v1/agents/:did/credentials` | Cookie/API Key | List agent credentials |

### 18.1b Org & Webhook Service (Port 3016)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/v1/organizations` | Cookie/API Key | List organizations |
| GET | `/api/v1/organizations/:id` | Cookie/API Key | Get organization details |
| PUT | `/api/v1/organizations/:id` | Cookie/API Key | Update organization |
| POST | `/api/v1/agents/:did/webhooks` | Cookie/API Key | Register webhook |
| GET | `/api/v1/agents/:did/webhooks` | Cookie/API Key | List agent webhooks |
| GET | `/api/v1/webhooks/events` | Cookie/API Key | List webhook events |
| GET | `/api/v1/security/events` | Cookie/API Key | List security events |

### 18.2 Binding Service (Port 3002)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/bindings` | JWT | Create binding |
| GET | `/api/v1/bindings/:id` | JWT | Get binding |
| DELETE | `/api/v1/bindings/:id` | JWT | Revoke binding |
| POST | `/api/v1/sessions` | JWT | Create session |
| POST | `/api/v1/consent` | JWT | Record consent |
| POST | `/api/v1/delegation` | JWT | Create delegation |
| GET | `/api/v1/delegation/templates` | JWT | List templates |

### 18.3 Authorization Service (Port 3003)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/authorize` | JWT | Evaluate authorization |
| POST | `/api/v1/policies` | JWT | Create policy |
| GET | `/api/v1/policies` | JWT | List policies |

### 18.4 Reputation Service (Port 3006)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/v1/reputation/:did` | None | Get trust score (public) |
| POST | `/api/v1/reputation/:did/initialize` | JWT | Initialize reputation at 50.0 |
| POST | `/api/v1/reputation/:did/interaction` | JWT | Record interaction |
| GET | `/api/v1/reputation/:did/history` | JWT | Score history |
| GET | `/api/v1/reputation/compare` | JWT | Compare agents (up to 10) |
| PUT | `/api/v1/reputation/:did/state` | Admin | Set investigation state |
| POST | `/api/v1/reputation/:did/exonerate` | Admin | Exonerate frozen agent (restore scores) |
| POST | `/api/v1/reputation/:did/bond-update` | Admin | Update bond trust multiplier |
| POST | `/api/v1/reputation/:did/escrow-action` | Admin | Escrow slash/freeze triggers |
| POST | `/api/v1/signals` | JWT | Submit trust signal |
| GET | `/api/v1/signals/:did` | JWT | Get signals for agent |
| GET | `/api/v1/signals/meta/types` | None | List signal types |
| POST | `/api/v1/badges/award` | Admin | Award badge |
| POST | `/api/v1/badges/check` | JWT | Check badge eligibility |
| GET | `/api/v1/badges/:did` | None | Get agent badges |
| POST | `/api/v1/disputes` | JWT | File dispute |
| GET | `/api/v1/disputes/:did` | JWT | Get disputes for agent |
| GET | `/api/v1/disputes/admin/pending` | Admin | Pending disputes |
| PUT | `/api/v1/disputes/id/:id` | Admin | Resolve/reject dispute |
| GET | `/api/v1/leaderboard` | None | Global leaderboard |
| GET | `/api/v1/leaderboard/stats` | None | Leaderboard statistics |
| GET | `/api/v1/leaderboard/rising` | None | Rising agents |
| GET | `/api/v1/leaderboard/rank/:did` | None | Agent rank |
| GET | `/api/v1/leaderboard/category/:cat` | None | Category leaderboard |
| GET | `/api/v1/oracle/stats` | Admin | Oracle statistics |
| GET | `/api/v1/oracle/pending` | Admin | Pending verifications |
| POST | `/api/v1/oracle/assign` | Admin | Assign verification |
| POST | `/api/v1/oracle/:did/start` | Admin | Start verification |
| POST | `/api/v1/oracle/:did/complete` | Admin | Complete verification |
| GET | `/api/v1/oracle/:did/consensus` | Admin | Multi-verifier consensus |

**TaaS Public API** (authenticated via `X-TaaS-API-Key`):

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/v1/public/trust/:did` | TaaS Key | Trust score + pillars |
| GET | `/api/v1/public/trust/:did/pillars` | TaaS Key | Detailed pillar breakdown |
| POST | `/api/v1/public/trust/batch` | TaaS Key | Bulk lookup (up to 100 DIDs) |
| GET | `/api/v1/public/trust/:did/badges` | TaaS Key | Active badges |
| GET | `/api/v1/public/trust/:did/verify` | TaaS Key | Trust threshold check |

**TaaS Admin API** (authenticated via session + admin role or `X-Admin-Secret`):

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/public/trust/admin/keys` | Admin | Create API key |
| GET | `/api/v1/public/trust/admin/keys` | Admin | List all API keys |
| PATCH | `/api/v1/public/trust/admin/keys/:id` | Admin | Update key tier/enabled |
| DELETE | `/api/v1/public/trust/admin/keys/:id` | Admin | Revoke API key |
| GET | `/api/v1/public/trust/admin/usage` | Admin | Aggregate usage stats |

### 18.5 Anomaly Detection (Port 3008)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/v1/anomaly/status` | None | Detection status (public) |
| POST | `/api/v1/anomaly/detect` | JWT | Submit event for detection |
| POST | `/api/v1/anomaly/train` | JWT | Trigger model training |

### 18.6 DVN / Verifier (Port 3010)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/verifiers` | JWT | Register verifier |
| POST | `/api/v1/rounds` | JWT | Create verification round |
| POST | `/api/v1/rounds/:id/vote` | JWT | Submit vote |
| GET | `/api/v1/rounds/:id` | JWT | Get round status |

### 18.7 ZK Service (Port 3011)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/zk/credentials` | JWT | Issue ZK credential |
| POST | `/api/v1/zk/proofs/generate` | JWT | Generate proof |
| POST | `/api/v1/zk/proofs/verify` | JWT | Verify proof |

### 18.8 TEE Service (Port 3012)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/tee/attestations` | JWT | Submit attestation |
| POST | `/api/v1/tee/verify` | JWT | Verify quote |
| GET | `/api/v1/tee/enclaves` | JWT | List approved enclaves |

### 18.9 Escrow Service (Port 3013)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/v1/escrow/bonds` | JWT | Deposit bond |
| POST | `/api/v1/escrow/lock` | JWT | Lock escrow |
| POST | `/api/v1/escrow/release` | JWT | Release escrow |
| POST | `/api/v1/slashing/propose` | JWT | Propose slash |

---

## 19. Data Flow & Integration Patterns

### 19.1 Agent Registration & Verification Lifecycle

```
1. [Register Org]  -> identity-service  -> org DID assigned
2. [Register Agent] -> identity-service -> agent DID + Agent Card created
3. [Request Verify] -> identity-service -> forwarded to DVN
4. [DVN Consensus]  -> verifier-service -> 3-7 verifiers vote
5. [Score Assigned] -> reputation-service -> trust score calculated
6. [Bond Deposited] -> escrow-service   -> collateral locked
7. [Agent Active]   -> monitoring-service -> behavioral tracking begins
```

### 19.2 Agent Request Authorization

```
1. [Agent Request]     -> nginx gateway (rate limit, TLS)
2. [JWT Validation]    -> identity-service (token check)
3. [Binding Check]     -> binding-service (human authorization)
4. [Policy Evaluation] -> authorization-service + OPA
5. [Risk Assessment]   -> anomaly-detection-service
6. [Escrow Lock]       -> escrow-service (if high-risk)
7. [Execute Action]    -> target service
8. [Audit Log]         -> monitoring + audit-storage (async)
9. [Score Update]      -> reputation-service (async)
```

### 19.3 MCP/A2A Gateway Flow

```
[Agent] -> [MCP/A2A Request + DID] -> [Gateway Service]
                                           |
                                  [Verify DID] -> Identity Service
                                  [Check Binding] -> Binding Service
                                  [Evaluate Policy] -> Authorization Service
                                  [Log Action] -> Monitoring Service (async)
                                           |
                                  [Inject X-DAT-* Headers]
                                  [Forward to Target]
                                           |
                                  [Response + Audit Trail]
```

### 19.4 Protocol Support

| Protocol | Version | Status |
|----------|---------|--------|
| MCP (Model Context Protocol) | 1.0 | Implemented |
| A2A (Agent-to-Agent) | 1.0 | Implemented |
| ACP (Agent Coordination) | 0.5 | Beta |
| ANP (Agent Network Protocol) | 0.1 | Planned |

---

## 20. Roadmap

### Implemented (Phases 1-4)

- [x] Identity Service with DID generation and Agent Cards
- [x] Human-Agent Binding with delegation chains
- [x] OPA-based Authorization with dynamic scoping
- [x] MCP/A2A Gateway with identity injection
- [x] Behavioral Monitoring with event logging
- [x] Trust Score Engine with 5-component scoring
- [x] GraphQL API with real-time subscriptions
- [x] ML Anomaly Detection (3-model ensemble)
- [x] MinIO Audit Storage with hash chains
- [x] Decentralized Verification Network (DVN)
- [x] Zero-Knowledge Proof system (snarkjs)
- [x] TEE Attestation (SGX/TDX/SEV-SNP)
- [x] Escrow & Slashing mechanics
- [x] Prometheus + Grafana observability
- [x] Full Docker Compose deployment
- [x] Nginx gateway with comprehensive rate limiting
- [x] E2E test suite (84/84 passing)
- [x] Healthcare POC demo
- [x] Production VPS deployment

### Implemented (Security & Operations — Feb 2026)

- [x] Security hardening (7.5 → 9.7/10): password policy, CSP, httpOnly cookies, 2FA/TOTP, API key scoping (16 scopes), password history, container scanning, TOTP SHA-256 upgrade, HKDF key derivation
- [x] Identity service decomposition: identity → identity (auth) + agent-registry + org-webhook
- [x] Prisma 5.7 → 7.3 migration with driver adapters across all 9 database services
- [x] Express 4 → 5 migration across all 16 services (ReDoS-proof routing, async error handling)
- [x] LUKS2 AES-256-XTS database encryption at rest
- [x] Disaster recovery: DR runbook (RTO=2h, RPO=24h), automated backups, off-site replication
- [x] WAF/IDS: fail2ban (4 jails) + Cloudflare WAF managed rulesets
- [x] Nginx dynamic DNS resolution (variable-based proxy_pass + resolver)
- [x] `@dat/identity-common` shared auth package
- [x] PostgreSQL optimization: PgBouncer connection pooling, resource tuning, postgres-exporter monitoring, Grafana dashboard
- [x] W3C DID compliance: formal `did:dat` method spec, DID update/deactivate operations, resolution metadata
- [x] Trust score anti-farming: diminishing returns, velocity caps, time maturity, diversity weighting, glass floor drops
- [x] Investigation & governance: investigation states, shadow scoring, exoneration, DVN consensus progress bar, force resolve
- [x] Oracle verification system: human-in-the-loop top-100 verification, auto-expiry, consensus endpoint
- [x] Bond trust multiplier: escrow bonds provide 1.0x-1.5x trust multiplier
- [x] Signal decay: 14-day half-life exponential decay, Redis-cached with background worker refresh
- [x] Trust as a Service (TaaS): public trust API, API key management, tiered rate limiting, usage tracking
- [x] SDK rebrand: `@datops/dat-sdk` (JS) + `datops-dat-sdk` (Python), DID ops, disputes, badges
- [x] Dashboard overhaul: glass morphism design, SVG charts, investigation admin console (5 tabs), review modal

### Planned (Phase 5+)

- [ ] ANP (Agent Network Protocol) full implementation
- [ ] Social recovery for bindings
- [ ] Insurance attestations in Agent Card
- [ ] Multi-cloud Terraform/Kubernetes deployment
- [ ] SOC2 Type II certification
- [ ] Edge-first OPA evaluation (Cloudflare Workers)
- [ ] Trust Score Whitepaper
- [ ] Open-source Agent Card schema standard

---

## Appendix

### A. Glossary

| Term | Definition |
|------|------------|
| **DID** | Decentralized Identifier - W3C standard for self-sovereign identity |
| **Agent Card** | Metadata document describing agent capabilities and verification status |
| **DVN** | Decentralized Verification Network - consensus-based agent verification |
| **ZK Proof** | Zero-Knowledge Proof - prove a statement without revealing underlying data |
| **TEE** | Trusted Execution Environment - hardware-secured computation enclave |
| **MCP** | Model Context Protocol - Anthropic's agent-to-tool protocol |
| **A2A** | Agent-to-Agent Protocol - Google's inter-agent communication spec |
| **OPA** | Open Policy Agent - declarative policy engine for authorization |
| **Binding** | Cryptographic link between human identity and authorized agent |
| **Delegation Chain** | Sequence of authorizations from human to agent(s) |
| **Kill Switch** | Emergency mechanism to immediately revoke agent access |
| **Escrow** | Locked funds for high-risk operations, released after verification |
| **Slashing** | Penalty mechanism - seizing bonds for verified misbehavior |

### B. Port Reference

| Port | Service |
|------|---------|
| 80/443 | Nginx (API) |
| 3000 | Grafana |
| 3001 | Identity Service |
| 3002 | Binding Service |
| 3003 | Authorization Service |
| 3004 | Gateway Service |
| 3005 | Monitoring Service |
| 3006 | Reputation Service |
| 3007 | GraphQL Service |
| 3008 | Anomaly Detection |
| 3009 | Audit Storage |
| 3010 | Verifier (DVN) |
| 3011 | ZK Service |
| 3012 | TEE Attestation |
| 3013 | Escrow Service |
| 3014 | Chatbot Service |
| 3015 | Agent Registry Service |
| 3016 | Org & Webhook Service |
| 5432 | PostgreSQL |
| 6379 | Redis |
| 8080 | Nginx (Website) |
| 8181 | OPA |
| 9000 | MinIO API |
| 9001 | MinIO Console |
| 9090 | Prometheus |

### C. Repository Structure

```
dat-platform/
  |
  +-- src/
  |   +-- services/           # 16 microservices
  |   |   +-- identity/       # Port 3001 (auth only)
  |   |   +-- binding/        # Port 3002
  |   |   +-- authorization/  # Port 3003
  |   |   +-- gateway/        # Port 3004
  |   |   +-- monitoring/     # Port 3005
  |   |   +-- reputation/     # Port 3006
  |   |   +-- graphql/        # Port 3007
  |   |   +-- anomaly-detection/ # Port 3008
  |   |   +-- audit-storage/  # Port 3009
  |   |   +-- verifier/       # Port 3010
  |   |   +-- zk/             # Port 3011
  |   |   +-- tee-attestation/# Port 3012
  |   |   +-- escrow/         # Port 3013
  |   |   +-- chatbot/        # Port 3014
  |   |   +-- agent-registry/ # Port 3015 (agents, DIDs, credentials, verification)
  |   |   +-- org-webhook/    # Port 3016 (organizations, webhooks, security events)
  |   |
  |   +-- shared/             # Shared libraries
  |       +-- crypto/         # @dat/crypto
  |       +-- types/          # @dat/types
  |       +-- protocols/      # @dat/protocols
  |       +-- security/       # @dat/security
  |       +-- utils/          # @dat/utils
  |       +-- identity-common/ # @dat/identity-common (shared auth middleware)
  |
  +-- packages/
  |   +-- agent-sdk/          # @dat/agent-sdk
  |   +-- detection-pixel/    # @dat/detection-pixel
  |
  +-- sdks/
  |   +-- javascript/         # JS/TS SDK
  |   +-- python/             # Python SDK
  |
  +-- infrastructure/
  |   +-- nginx/              # nginx.conf (dynamic DNS, regex routing for decomposition)
  |   +-- prometheus/         # prometheus.yml
  |   +-- grafana/            # Dashboard provisioning
  |   +-- opa/                # Rego policies (dat.rego, dvn.rego)
  |   +-- postgres/           # init.sql (9 databases)
  |   +-- fail2ban/           # Jail config + 3 custom filter definitions
  |
  +-- scripts/
  |   +-- deploy.sh           # Production deployment
  |   +-- backup.sh           # Enhanced backup (MinIO, checksums, verify, offsite)
  |   +-- health-check.sh     # Service health monitoring
  |   +-- setup.sh             # VPS setup (env vars, services)
  |   +-- setup-fail2ban.sh    # fail2ban IDS installation
  |   +-- setup-encryption.sh  # LUKS encryption setup/status/rollback
  |   +-- dat-e2e-full-test.sh # E2E test suite (84 tests)
  |   +-- test-route-decomposition.sh # Verify identity decomposition routing
  |
  +-- security/
  |   +-- audit/              # Security audit reports
  |   +-- reports/            # Security findings
  |   +-- tools/              # Security testing tools
  |
  +-- website/                # Static website (datops.ai)
  |   +-- demos/healthcare-poc/  # Healthcare POC demo
  |   +-- demos/sandbox/         # Trust-adaptive sandbox simulator
  |   +-- demos/shadow-scoring/  # Shadow scoring visualization
  |   +-- demos/system-flow/     # System flow demo
  |   +-- demos/chatbot-poc/     # Chatbot widget (live DAT agent)
  |
  +-- docs/                   # Documentation
  |   +-- ARCHITECTURE.md     # This document
  |   +-- ARCHITECTURE-REVIEW.md # Architecture review & tech debt
  |   +-- SECURITY-AUDIT.md   # Security audit (score: 9.7/10)
  |   +-- SERVER-SETUP.md     # VPS deployment guide
  |   +-- DISASTER-RECOVERY.md # DR runbook (RTO=2h, RPO=24h)
  |   +-- WAF-RULES.md        # WAF/IDS configuration
  |   +-- IDENTITY-DECOMPOSITION.md # Identity decomposition rationale
  |   +-- DEPENDENCY-REVIEW-2026-02-09.md # Dependabot PR review
  |   +-- TRUST-SCORE-SYSTEM.md  # Trust score system (v1.1.0)
  |   +-- TRUST-SCORE-FEATURES-V2.md # Trust score v2 features
  |   +-- SANDBOX-ARCHITECTURE.md # Trust-adaptive sandbox design
  |   +-- ML-ANOMALY-DETECTION.md # ML anomaly detection system
  |   +-- INVESTIGATION-REVIEW-EXONERATION.md # Investigation & shadow scoring
  |   +-- QUANTUM-SECURITY-ROADMAP.md # Quantum-era security roadmap
  |   +-- did-method-dat-spec.md  # W3C DID method specification
  |   +-- EXPRESS-5-MIGRATION.md # Express 4→5 migration guide
  |   +-- POSTGRESQL-OPTIMIZATION.md # PostgreSQL optimization
  |   +-- DOCKER-MIDDLEWARE-GUIDE.md # Docker & Express middleware guide
  |   +-- DOCKER-TRAINING.md     # Docker training for beginners
  |
  +-- docker-compose.yml      # Development orchestration
  +-- docker-compose.prod.yml # Production orchestration
  +-- package.json            # Root workspace config
  +-- .env.production         # Production env template
```

### D. References

1. [W3C DID Core Specification](https://www.w3.org/TR/did-core/)
2. [Anthropic MCP](https://modelcontextprotocol.io)
3. [Google A2A Protocol](https://github.com/google/a2a-protocol)
4. [Open Policy Agent](https://www.openpolicyagent.org)
5. [EU AI Act](https://artificialintelligenceact.eu)
6. [snarkjs - ZK Proofs](https://github.com/iden3/snarkjs)
7. [Intel SGX Documentation](https://www.intel.com/sgx)
8. [Prisma ORM](https://www.prisma.io)
9. [TimescaleDB](https://www.timescale.com)

---

*DAT Platform v2.2.0 - Built for the AI Agent Economy*
