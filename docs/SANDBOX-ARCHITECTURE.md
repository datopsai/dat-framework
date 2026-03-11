# DAT Platform — Trust-Adaptive Sandbox Architecture

| | |
|---|---|
| **Version** | 1.0.0 |
| **Last Updated** | February 10, 2026 |
| **Status** | Architecture Specification |
| **Related** | ARCHITECTURE.md, TRUST-SCORE-SYSTEM.md |

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Traditional vs Trust-Aware Sandboxing](#2-traditional-vs-trust-aware-sandboxing)
3. [DAT's Position: Identity-First Sandboxing](#3-dats-position-identity-first-sandboxing)
4. [Sandbox Levels](#4-sandbox-levels)
5. [Entry Gate: DID + Trust Score](#5-entry-gate-did--trust-score)
6. [Trust-to-Sandbox Mapping](#6-trust-to-sandbox-mapping)
7. [Graduated Trust Lifecycle](#7-graduated-trust-lifecycle)
8. [Anomaly ML as Sandbox Observer](#8-anomaly-ml-as-sandbox-observer)
9. [Economic Accountability](#9-economic-accountability)
10. [Phase 4 Integration](#10-phase-4-integration)
11. [Architecture Diagrams](#11-architecture-diagrams)
12. [API Design](#12-api-design)
13. [Complementing Execution Isolation](#13-complementing-execution-isolation)
14. [Enterprise Use Cases](#14-enterprise-use-cases)
15. [Implementation Roadmap](#15-implementation-roadmap)
16. [Glossary](#16-glossary)

---

## 1. Executive Summary

Most agent sandboxing solutions focus on **execution isolation** — containing code within microVMs, WASM runtimes, or user-space kernels to prevent escape. They answer "how to enforce the boundary" but not "who should be in what level of sandbox" or "when should a sandbox tighten or relax."

DAT provides the missing layer: **trust-aware, identity-first sandboxing**. Instead of static, binary isolation (in or out), DAT dynamically adjusts sandbox boundaries based on verified identity and real-time trust scores. DAT is the **policy brain** that decides sandbox levels; execution environments (Firecracker, gVisor, WASM, Docker) enforce them.

Key insight: **We don't kill agents. We right-size their sandbox.**

---

## 2. Traditional vs Trust-Aware Sandboxing

| Aspect | Traditional Sandbox | DAT Trust-Adaptive Sandbox |
|--------|--------------------|-----------------------------|
| **Boundary type** | Static, binary (in/out) | Dynamic, graduated (strict/adaptive/open) |
| **Decision basis** | Code signature, admin config | Real-time trust score + verified identity |
| **Adaptation** | Manual reconfiguration | Automatic based on behavior |
| **Identity awareness** | None (anonymous process) | DID-verified, reputation-tracked |
| **Economic incentive** | None | Escrow bonds at risk |
| **Recovery path** | Re-deploy, re-configure | Earn trust back organically |
| **Audit trail** | Execution logs only | Immutable trust history + DVN verification |
| **Multi-tenant** | Same sandbox for all | Per-agent sandbox levels |

Traditional sandboxes prevent code from escaping. DAT prevents the wrong code from getting elevated access in the first place — and dynamically demotes agents that misbehave.

---

## 3. DAT's Position: Identity-First Sandboxing

DAT's existing architecture provides four primitives for sandbox policy:

| Primitive | Service | Role in Sandboxing |
|-----------|---------|-------------------|
| **Identity** | Identity + Agent Registry | Verify who the agent is (DID resolution) |
| **Reputation** | Reputation Service | Determine what the agent has earned (trust score) |
| **Authorization** | Gateway + OPA | Enforce what the agent can do (policy rules) |
| **Monitoring** | Anomaly Detection | Detect when the agent deviates (ML observer) |

Together, these answer the complete sandbox policy question: *Who is this agent? What have they earned? What can they do? Are they behaving?*

No execution sandbox answers all four. DAT fills the gap.

---

## 4. Sandbox Levels

Three graduated levels with distinct permission sets:

| Level | Name | Trust Score | Color | Description |
|-------|------|-------------|-------|-------------|
| 1 | **STRICT** | 0–30 | Red | Quarantine. Read-only data access, no external calls, no state mutation. Full audit on every action. |
| 2 | **ADAPTIVE** | 30–70 | Amber | Supervised. Limited writes, rate-limited external calls, reversible mutations only. Enhanced monitoring. |
| 3 | **OPEN** | 70–100 | Green | Full access. All capabilities enabled, external calls allowed, state mutations permitted. Standard monitoring. |

### Capability Matrix

| Capability | STRICT | ADAPTIVE | OPEN |
|-----------|--------|----------|------|
| Read data | Yes | Yes | Yes |
| View status | Yes | Yes | Yes |
| Limited write | No | Yes | Yes |
| Rate-limited API calls | No | Yes | Yes |
| Reversible actions | No | Yes | Yes |
| Full write | No | No | Yes |
| External API calls | No | No | Yes |
| State mutation | No | No | Yes |
| Spawn subprocess | No | No | Yes |

---

## 5. Entry Gate: DID + Trust Score

Every agent entering a sandbox must pass through the entry gate:

```
Agent Request
    │
    ▼
┌─────────────────┐
│  DID Resolution  │──── Invalid DID ────► REJECT
└────────┬────────┘
         │ Valid DID
         ▼
┌─────────────────┐
│ Trust Score Fetch│──── Score 0-30  ────► STRICT sandbox
└────────┬────────┘──── Score 30-70 ────► ADAPTIVE sandbox
         │              Score 70-100 ───► OPEN sandbox
         ▼
┌─────────────────┐
│ ZK Proof (opt.)  │──── Valid proof ────► May elevate level
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ TEE Attestation  │──── Valid TEE  ────► +5 security bonus
│   (optional)     │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ Sandbox Assigned │
└─────────────────┘
```

No valid DID = no sandbox access at all. This solves the "who is this agent?" problem that pure execution sandboxes ignore.

---

## 6. Trust-to-Sandbox Mapping

The overall trust score determines the default sandbox level, but individual component scores can override:

### Component Overrides

| Condition | Override | Rationale |
|-----------|----------|-----------|
| Security score < 20 | Force STRICT | Active security concern regardless of overall score |
| Compliance score < 30 | Disable external API calls | Non-compliant agents should not reach external systems |
| Fraud incidents > 0 | Force STRICT for 24h minimum | Any fraud requires isolation period |
| Reliability < 20 | Cap at ADAPTIVE | Unreliable agents should not get full access |

### Trust Score Formula (reference)

```
trustScore = (reliability × 0.30) + (performance × 0.25) +
             (compliance × 0.25) + (security × 0.20)
```

Each component is 0–100. Events that affect scores:

| Event | Reliability | Performance | Compliance | Security | Direct Trust |
|-------|------------|-------------|------------|----------|-------------|
| action_success | +2.0 | +1 to +3 | — | — | — |
| action_failure | -5.0 | — | — | — | — |
| verification | — | — | +2.0 | — | — |
| violation | — | — | -5.0 | -2.0 | — |
| fraud | — | — | — | -10.0 | -15.0 |
| action_blocked | — | — | -0.5 | — | — |

---

## 7. Graduated Trust Lifecycle

Agents move between sandbox levels based on behavior:

```
                    ┌──────────────────────────────────────┐
                    │         RECOVERY PATH                │
                    │  action_success + verification        │
                    │         events                        │
                    ▼                                       │
              ┌──────────┐                           ┌──────────┐
              │   OPEN   │◄──── Trust rises ─────────│ ADAPTIVE │
              │  (70-100)│                           │  (30-70) │
              └────┬─────┘                           └────┬─────┘
                   │                                      │
                   │ violation                             │ fraud
                   │ (-5 compliance, -2 security)          │ (-10 security, -15 trust)
                   │                                      │
                   ▼                                      ▼
              ┌──────────┐                           ┌──────────┐
              │ ADAPTIVE │──── Continued fraud ─────►│  STRICT  │
              │  (30-70) │                           │  (0-30)  │
              └──────────┘                           └────┬─────┘
                                                         │
                                                         │ continued violations
                                                         │ + bond slashed
                                                         ▼
                                                    ┌──────────┐
                                                    │  KILLED  │
                                                    │ (removed)│
                                                    └──────────┘
```

The recovery path is always available: agents earn trust back through successful actions and verification events. This is the core of "We don't kill agents. We right-size them."

---

## 8. Anomaly ML as Sandbox Observer

The Anomaly Detection service (port 3008) runs as a sidecar observer alongside the sandbox, using an ensemble model (Isolation Forest 40%, Autoencoder 35%, LSTM 25%).

| Risk Level | Anomaly Score | Sandbox Action |
|-----------|--------------|---------------|
| Low | 0.0–0.3 | No change. Standard monitoring. |
| Medium | 0.3–0.5 | Log warning. Increase sampling rate. |
| High | 0.5–0.7 | Demote to STRICT. Report `violation` event. |
| Critical | 0.7–1.0 | Immediate STRICT + bond lock. Report `fraud` event. |

The ML observer enables pre-emptive sandbox adjustment — catching anomalous patterns before they cause damage, rather than reacting after the fact.

---

## 9. Economic Accountability

The Escrow service (port 3013) ties financial bonds to sandbox behavior:

| Sandbox Level | Bond State | Description |
|--------------|-----------|-------------|
| **OPEN** | Active, unlocked | Normal operation. Bond available for withdrawal. |
| **ADAPTIVE** | Partially locked | Bond locked for duration of current operations. |
| **STRICT** | Fully locked | No new operations. Bond frozen until resolution. |
| **KILLED** | Slashed | Bond redistributed to security pool / affected parties. |

### Slash Mechanism

```
Bad behavior detected
    │
    ▼
Slash proposal created ──► DVN vote (N-of-M consensus)
                                │
                    ┌───────────┼───────────┐
                    │           │           │
                 Approved    Rejected    Timeout
                    │           │           │
                    ▼           ▼           ▼
              Execute slash  No action   Auto-reject
              + trust signal
```

Escrow bonds add skin-in-the-game that most sandboxes lack. Agents with financial stake have incentive to maintain good behavior.

---

## 10. Phase 4 Integration

All four Phase 4 services contribute to sandbox decisions:

| Service | Port | Sandbox Role |
|---------|------|-------------|
| **DVN** (Decentralized Verifier Network) | 3010 | Multi-verifier consensus before sandbox level elevation. N-of-M verifiers must agree to promote an agent from STRICT to ADAPTIVE. |
| **ZK** (Zero-Knowledge Proofs) | 3011 | Privacy-preserving credential proofs. Agents prove compliance certifications without revealing the issuer, enabling level elevation without full disclosure. |
| **TEE** (Trusted Execution Environment) | 3012 | Hardware attestation as trust signal. Agents in verified enclaves get +5 security bonus, enabling faster promotion to OPEN. |
| **Escrow** | 3013 | Financial bonds create accountability. Higher deposits unlock higher sandbox levels (configurable per organization). |

---

## 11. Architecture Diagrams

### System Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                     DAT Trust Layer                              │
│                   (Policy Brain)                                 │
│                                                                  │
│  ┌──────────┐  ┌───────────┐  ┌──────────┐  ┌───────────────┐  │
│  │ Identity  │  │Reputation │  │ Gateway  │  │   Anomaly     │  │
│  │ Service   │  │ Service   │  │ + OPA    │  │   Detection   │  │
│  │ (DID)     │  │ (Scores)  │  │ (Policy) │  │   (ML)        │  │
│  └─────┬─────┘  └─────┬─────┘  └─────┬────┘  └──────┬────────┘  │
│        │              │              │               │           │
│        └──────────────┼──────────────┼───────────────┘           │
│                       │              │                           │
│                       ▼              ▼                           │
│              ┌─────────────────────────────┐                    │
│              │    Sandbox Controller        │                    │
│              │  (Level Decision Engine)     │                    │
│              └─────────────┬───────────────┘                    │
│                            │                                     │
└────────────────────────────┼─────────────────────────────────────┘
                             │
                    Level Assignment
                             │
         ┌───────────────────┼───────────────────┐
         │                   │                   │
         ▼                   ▼                   ▼
┌─────────────┐    ┌─────────────┐    ┌─────────────┐
│   STRICT    │    │  ADAPTIVE   │    │    OPEN     │
│  (microVM)  │    │  (container)│    │ (container) │
│  read-only  │    │  limited    │    │  full access│
└─────────────┘    └─────────────┘    └─────────────┘

         Execution Layer (Isolation Jail)
```

### Decision Flow

```
                    ┌──────────────┐
                    │ Agent Action │
                    │   Request    │
                    └──────┬───────┘
                           │
                    ┌──────▼───────┐
                    │ Authenticate │
                    │ (DID + Key)  │
                    └──────┬───────┘
                           │
                    ┌──────▼───────┐
                    │ Fetch Trust  │
                    │    Score     │
                    └──────┬───────┘
                           │
                    ┌──────▼───────┐         ┌──────────────┐
                    │  Component   │────Yes──►│Force STRICT  │
                    │  Overrides?  │         └──────────────┘
                    └──────┬───────┘
                           │ No
                    ┌──────▼───────┐
                    │  Compute     │
                    │  Level       │
                    └──────┬───────┘
                           │
              ┌────────────┼────────────┐
              │            │            │
       ┌──────▼──┐  ┌──────▼──┐  ┌──────▼──┐
       │ STRICT  │  │ADAPTIVE │  │  OPEN   │
       │ 0-30    │  │ 30-70   │  │ 70-100  │
       └─────────┘  └─────────┘  └─────────┘
              │            │            │
              ▼            ▼            ▼
       ┌──────────────────────────────────┐
       │    Execute with Level Policy     │
       │    + Anomaly ML Observation      │
       └──────────────────────────────────┘
```

---

## 12. API Design

Proposed endpoints for sandbox mode:

### Evaluate Sandbox Level

```
POST /api/v1/sandbox/evaluate

Request:
{
  "agentDid": "did:dat:mainnet:agent_abc123",
  "action": "external_api_call",
  "context": {
    "targetUrl": "https://api.example.com/data",
    "method": "POST"
  }
}

Response:
{
  "sandboxLevel": "ADAPTIVE",
  "trustScore": 55.2,
  "allowed": false,
  "reason": "external_api_call requires OPEN sandbox (trust >= 70)",
  "requiredLevel": "OPEN",
  "currentCapabilities": ["read_data", "view_status", "limited_write", "rate_limited_api", "reversible_actions"]
}
```

### Get Current Sandbox Level

```
GET /api/v1/sandbox/{agentDid}/level

Response:
{
  "agentDid": "did:dat:mainnet:agent_abc123",
  "sandboxLevel": "ADAPTIVE",
  "trustScore": 55.2,
  "components": {
    "reliability": 62,
    "performance": 58,
    "compliance": 45,
    "security": 52
  },
  "overrides": [],
  "capabilities": ["read_data", "view_status", "limited_write", "rate_limited_api", "reversible_actions"],
  "blocked": ["full_write", "external_api", "state_mutation", "spawn_subprocess"],
  "elevationPath": {
    "targetLevel": "OPEN",
    "requiredScore": 70,
    "gap": 14.8,
    "estimatedActions": 8
  }
}
```

### Request Level Elevation

```
POST /api/v1/sandbox/{agentDid}/elevate

Request:
{
  "targetLevel": "OPEN",
  "justification": "Agent has completed 500 successful actions",
  "dvnConsensus": true
}

Response:
{
  "status": "pending",
  "dvnRoundId": "round_xyz789",
  "message": "Elevation request submitted for DVN consensus vote"
}
```

### Force Demotion (admin/ML trigger)

```
POST /api/v1/sandbox/{agentDid}/demote

Request:
{
  "targetLevel": "STRICT",
  "reason": "anomaly_detection",
  "anomalyScore": 0.72,
  "duration": 86400
}

Response:
{
  "previousLevel": "OPEN",
  "newLevel": "STRICT",
  "lockedUntil": "2026-02-11T15:30:00Z",
  "bondStatus": "locked"
}
```

---

## 13. Complementing Execution Isolation

DAT does not replace execution sandboxes — it orchestrates them:

```
┌─────────────────────────┐     ┌─────────────────────────┐
│   DAT Trust Layer        │     │   Execution Layer        │
│   (Policy Brain)         │     │   (Isolation Jail)       │
│                          │     │                          │
│   Identity (DID)         │     │   microVM (Firecracker)  │
│   Reputation (Scores)    │     │   WASM (Wasmtime)        │
│   Authorization (OPA)    │     │   gVisor                 │
│   Anomaly (ML)           │     │   Containers (Docker)    │
│   Escrow (Bonds)         │     │   Deno/Bun isolates      │
│                          │     │                          │
└────────────┬─────────────┘     └────────────┬─────────────┘
             │                                │
             ▼                                ▼
      "WHAT level of                   "HOW to enforce
       sandbox?"                        the boundary"
```

### Integration Patterns

| Pattern | Description |
|---------|------------|
| **Pre-execution gate** | DAT evaluates trust → assigns level → execution layer configures isolation accordingly |
| **Runtime observer** | DAT anomaly ML monitors agent behavior inside execution sandbox → triggers demotion if needed |
| **Post-execution audit** | DAT logs all actions to immutable audit trail → DVN verifiers can review |
| **Cross-sandbox policy** | DAT maintains consistent trust policy across different execution environments (WASM in browser, Docker on server, microVM in cloud) |

---

## 14. Enterprise Use Cases

### Multi-Tenant SaaS
- New tenant agents start in STRICT sandbox (read-only access to shared data)
- Trust builds through successful API interactions → ADAPTIVE (write to own partition)
- Fully verified agents with 90+ trust → OPEN (cross-tenant collaboration)

### Financial Services
- Trading agents require trust > 70 for order execution (OPEN sandbox)
- Risk-based thresholds: $10K trades need 80+, $100K+ need 90+ trust
- Real-time anomaly detection triggers instant demotion if trading patterns deviate
- Escrow bonds proportional to max trade value

### Healthcare
- Agents accessing PHI start in STRICT sandbox (de-identified data only)
- Verification of HIPAA compliance → ADAPTIVE (limited PHI with audit trail)
- Maximum verification + perfect compliance history → OPEN (full PHI access)
- Any anomaly → immediate STRICT demotion + compliance report generated

### Autonomous Vehicle Fleet
- Mission-critical subsystems require OPEN sandbox with TEE attestation
- Third-party diagnostic agents restricted to STRICT (read-only telemetry)
- Over-the-air update agents need DVN consensus to elevate from ADAPTIVE to OPEN

---

## 15. Implementation Roadmap

| Phase | Scope | Dependencies |
|-------|-------|-------------|
| **Phase 1: Core** | Sandbox level computation from trust scores. Component override rules. REST API for level evaluation. | Reputation service (existing) |
| **Phase 2: Dynamic** | Real-time level transitions on trust score changes. Anomaly ML integration for automatic demotion. WebSocket notifications for level changes. | Anomaly Detection service (existing) |
| **Phase 3: Economic** | Escrow bond integration. Slash mechanism for sandbox violations. Bond-based level requirements. | Escrow service (Phase 4) |
| **Phase 4: Consensus** | DVN consensus for level elevation requests. ZK credential proofs for privacy-preserving elevation. TEE attestation bonus. | DVN, ZK, TEE services (Phase 4) |

---

## 16. Glossary

| Term | Definition |
|------|-----------|
| **Sandbox Level** | One of three graduated access tiers (STRICT, ADAPTIVE, OPEN) determined by trust score |
| **Entry Gate** | The DID + trust score check performed before any agent enters a sandbox |
| **Component Override** | A rule that forces a specific sandbox level based on an individual trust component score |
| **Trust-Adaptive** | Sandbox boundaries that change automatically based on real-time trust score changes |
| **Policy Brain** | DAT's role as the decision-maker for sandbox levels (vs execution isolation as the enforcer) |
| **Bond** | Escrow deposit required for sandbox access, slashed on bad behavior |
| **DVN Consensus** | Multi-verifier vote required for sandbox level elevation |
| **Anomaly Observer** | ML model monitoring agent behavior inside the sandbox for deviations |
