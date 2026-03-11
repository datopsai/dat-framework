# Agentic Economy Roadmap

**Version**: 1.0.0
**Date**: February 24, 2026
**Status**: Planning
**Author**: DatOps Engineering

---

## 1. Vision

The DAT platform moves from "agent acting for you" to "agent negotiating and transacting with other agents" as a primary economic actor. This is the M2M (Machine-to-Machine) economy frontier for 2026.

**Core thesis**: The "Chatbot" era is over. 2026 is the year of Agentic AI acting as autonomous economic participants. For DAT, this means moving from "Researching Hotels" to "Negotiating with the Hotel's AI for a better rate based on your verified trust status."

---

## 2. Current Capability Assessment

### What's Built (Foundation)

| Capability | Service/File | Maturity | Notes |
|---|---|---|---|
| **Ed25519 Cryptographic Identity** | `dat-agent/src/services/didResolver.ts`, `shared/crypto/` | 95% | Key mgmt, request signing, signature verification, DID Document resolution |
| **A2A Delegation + Trust Attenuation** | `dat-agent/src/services/delegationService.ts`, `gateway/src/routes/a2a.ts` | 95% | Gated model, depth 3, 120s timeout, Ed25519 signed, DelegationRecord audit, parallel dispatch (N delegations in 1 iteration) |
| **Trust-Gated Tool Execution** | `dat-agent/src/services/trustGate.ts`, `toolRegistry.ts` | 95% | 3 sandbox levels, 11 MCP servers, per-tool rate limiting |
| **x402 Payment Infrastructure** | `gateway/src/routes/x402.ts` | 85% | Trust-to-pricing tiers, facilitator integration, replay protection, Redis tracking |
| **Escrow/Bonding/Slashing** | `escrow/` service (port 3013) | 95% | Bond deposit/release/slash, trust multiplier 1.0x-1.5x, reputation integration |
| **20 Compound Skills** | `dat-agent/src/mcp-servers/skills.ts` | 90% | Deterministic pipelines, no LLM calls inside, helpers for search/email/calendar |
| **Reputation/Trust Scoring (5 pillars)** | `reputation/` service (port 3006) | 98% | R/P/C/S/RF, anti-farming, shadow scoring, investigation/exoneration |
| **Proactive Monitoring** | `dat-agent/src/services/monitoringWorker.ts` | 90% | 4 check types, Telegram push, SHA-256 diff detection |
| **Semantic RAG Memory** | `dat-agent/src/services/memoryStore.ts` | 85% | pgvector, hybrid search, auto-indexing, 500 memories/user |

### What's Scaffolded (Partially Built)

| Capability | Service/File | Maturity | Gap |
|---|---|---|---|
| **ZK Service** | `zk/` service (port 3011) | 35% | Schema + snarkjs import exist. Missing: circuit compilation, trusted setup, proof generation |
| **ZK Credential Types** | `zk/prisma/schema.prisma` | 40% | 4 credential types defined (binding_proof, trust_threshold, spending_limit, org_membership). No W3C VC JSON-LD wrapper |
| **TEE Attestation** | `tee-attestation/` (port 3012) | 30% | Service skeleton + models. No actual SGX/TDX/SEV-SNP quote verification |
| **Agent Credentials** | `agent-registry/src/routes/credentials.ts` | 70% | Full CRUD + AES-256-GCM encryption. Not connected to VC issuance flow |

### What's Missing (Needs Building)

| Capability | Why Needed | Effort |
|---|---|---|
| **W3C Verifiable Credential Issuance** | Standard VC format for interop with external agents/services | 2-3 weeks |
| **ZKP Circuit Compilation** | Generate proofs for trust threshold, org membership, etc. | 3-4 weeks |
| **VC Presentation Protocol** | Agent presents credentials during negotiation without revealing raw data | 2 weeks |
| **Cross-Org Agent Discovery** | Find/verify external agents on different infrastructure | 2-3 weeks |
| **On-Chain Payment Settlement** | Atomic trust-query + payment via smart contract | 3-4 weeks |
| **Recursive Skill Builder** | Agent writes its own tools from discovered APIs | 6-8 weeks |
| **Agent Negotiation Protocol** | Structured offer/counter-offer/accept flow between agents | 3-4 weeks |

---

## 3. Three Pillars of the Agentic Economy

### Pillar 1: Verifiable Credentials & Zero-Knowledge Proofs

**Goal**: Agent proves attributes (trust level, org membership, credential status) to other agents/services without revealing raw identity data.

**Use Case**: DAT agent searches for a hotel. Instead of revealing user's full profile, it presents a ZKP proving "trust score > 70" and "verified Dublin resident" to unlock a hidden discount — without revealing the actual trust score or home address.

**Architecture**:
```
┌─────────────────┐    VC Issuance     ┌──────────────────┐
│  DAT Platform    │ ────────────────►  │  Agent Wallet    │
│  (Issuer)        │   W3C JSON-LD     │  (Holder)        │
│  zk:3011         │                    │  didResolver.ts  │
└─────────────────┘                    └────────┬─────────┘
                                                │
                                       ZKP Presentation
                                       (selective disclosure)
                                                │
                                                ▼
                                       ┌──────────────────┐
                                       │  External Agent   │
                                       │  (Verifier)       │
                                       │  Hotel/Service AI │
                                       └──────────────────┘
```

**Implementation Phases**:

**Phase 1A — VC Issuance (weeks 1-2)**:
- W3C VerifiableCredential JSON-LD wrapper in ZK service
- Credential types: `TrustThresholdCredential`, `OrgMembershipCredential`, `AgentVerificationCredential`, `ReputationBadgeCredential`
- Issuer DID = platform org DID, subject DID = agent DID
- Ed25519Signature2020 proof suite (reuse `@dat/crypto`)
- Storage in existing `ZKCredential` Prisma model
- Issuance endpoint: `POST /api/v1/zk/credentials/issue`
- Verification endpoint: `POST /api/v1/zk/credentials/verify`

**Phase 1B — ZKP Trust Threshold Proofs (weeks 2-3)**:
- Pre-compiled Groth16 circuits for:
  - `trust_threshold`: prove score > N without revealing exact score
  - `org_membership`: prove org membership without revealing org DID
  - `badge_holder`: prove holding a specific badge tier without revealing all badges
- Circuit artifacts (.wasm + .zkey) generated offline, shipped with service
- Proof generation: `POST /api/v1/zk/proofs/generate`
- Proof verification: `POST /api/v1/zk/proofs/verify` (public, no auth)
- Integration with `didResolver.ts` for proof signing

**Phase 1C — Presentation Protocol (week 3)**:
- 10th MCP server: `credentials.ts` with tools:
  - `present_credential` — generate ZKP presentation for a specific claim
  - `verify_credential` — verify an incoming VC/ZKP from another agent
  - `list_credentials` — list agent's held credentials
  - `request_credential` — request a VC from the platform (triggers issuance)
- Presentation flow: agent selects which claims to prove → generates ZKP → sends to verifier → verifier checks proof against DID Document
- Trust-gated: ADAPTIVE+ for present/verify/list, OPEN+ for request

**Key Files to Modify/Create**:
- `zk/src/services/credentialIssuer.ts` (NEW — W3C VC JSON-LD generation)
- `zk/src/services/proofGenerator.ts` (NEW — snarkjs Groth16 wrapper)
- `zk/src/services/circuitManager.ts` (EXISTING — add circuit loading)
- `zk/src/routes/credentials.ts` (EXISTING — add issuance/verification endpoints)
- `dat-agent/src/mcp-servers/credentials.ts` (NEW — 10th MCP server)
- `shared/crypto/` (add VC signature utilities)
- `zk/circuits/` (NEW — trust_threshold.circom, org_membership.circom)

**Dependencies**: `snarkjs` (already in zk package.json), `circomlibjs` (for Poseidon hashing), `jsonld` (W3C JSON-LD processing)

---

### Pillar 2: Self-Evolving Agent-Ops (Recursive Skill Builder)

**Goal**: Agent discovers an API or website without an existing tool, drafts a TypeScript data pipeline, tests it in sandbox, and submits for human approval before adding to the tool registry.

**Use Case**: Agent is tasked with finding apartment listings on a new Dublin real estate site. No existing skill covers it. Agent inspects the site via `browse_url`, identifies the data structure, generates a scraper skill definition, tests it in an isolated sandbox, and sends a Telegram approval request. On approval, the skill is registered and immediately available.

**Architecture**:
```
┌─────────────────┐   1. Discover    ┌──────────────────┐
│  Orchestrator    │ ────────────►    │  Browser MCP     │
│  (ReAct Loop)    │                  │  browse_url      │
└────────┬────────┘                  └──────────────────┘
         │
         │ 2. Generate skill definition (JSON DSL)
         ▼
┌─────────────────┐   3. Validate    ┌──────────────────┐
│  Skill Builder   │ ────────────►    │  QuickJS Sandbox │
│  MCP Server      │                  │  (Isolated VM)   │
│  build_skill     │   4. Test run   └──────────────────┘
└────────┬────────┘
         │ 5. HITL approval (Telegram/Dashboard)
         ▼
┌─────────────────┐
│  Tool Registry   │
│  Runtime add     │
└─────────────────┘
```

**Implementation Phases**:

**Phase 2A — Skill Definition DSL (weeks 4-5)**:
- JSON schema for skill definitions:
  ```json
  {
    "name": "scrape_daft_ie",
    "description": "Extract apartment listings from daft.ie",
    "domain": "Market_Scout",
    "inputs": [{ "name": "location", "type": "string", "required": true }],
    "outputs": [{ "name": "listings", "type": "array" }],
    "pipeline": [
      { "step": "fetch_url", "url": "https://daft.ie/search?q={{location}}", "tool": "fetch_url" },
      { "step": "extract", "pattern": "price|beds|address", "from": "step_0" },
      { "step": "structure", "schema": { "price": "string", "beds": "number", "address": "string" } }
    ],
    "minSandboxLevel": "ADAPTIVE",
    "riskLevel": "medium"
  }
  ```
- Skill definition validator (Zod schema)
- Persistence: `DynamicSkill` Prisma model in dat-agent DB

**Phase 2B — Sandbox Execution Engine (weeks 5-6)**:
- QuickJS or isolated-vm for executing generated pipeline code
- Memory limit (64MB), CPU timeout (10s), no filesystem/network access from sandbox
- Test execution: dry-run with mock data before registration
- Output validation against declared schema

**Phase 2C — HITL Approval + Registry (weeks 6-7)**:
- `build_skill` MCP tool (OPEN+, requiresApproval: true):
  - Agent generates skill definition from context (browsed page, API docs)
  - Sandbox test execution
  - Creates TaskApproval with full skill definition for human review
  - On approval: persists to DynamicSkill table, registers in toolRegistry at runtime
- `list_dynamic_skills` MCP tool (ADAPTIVE+): list user's custom skills
- `remove_skill` MCP tool (OPEN+): deregister a dynamic skill
- Dashboard: "Custom Skills" section in Agent Framework page
- Telegram: approval message shows skill name, pipeline steps, test results

**Key Files to Modify/Create**:
- `dat-agent/src/mcp-servers/skillBuilder.ts` (NEW — 11th MCP server)
- `dat-agent/src/services/skillSandbox.ts` (NEW — QuickJS execution engine)
- `dat-agent/src/services/skillValidator.ts` (NEW — DSL validation + security checks)
- `dat-agent/src/services/toolRegistry.ts` (MODIFY — runtime skill registration)
- `dat-agent/prisma/schema.prisma` (ADD — DynamicSkill model)

**Dependencies**: `quickjs-emscripten` (sandboxed JS execution), existing `skills.ts` patterns

**Security Constraints**:
- Generated code NEVER has direct network/filesystem access — uses existing MCP tools via pipeline DSL
- All dynamic skills require HITL approval before registration
- Skills are org-scoped (not global)
- Max 20 dynamic skills per org
- Skills auto-expire after 30 days without use (configurable)

---

### Pillar 3: Cross-Framework Delegation & Agentic Marketplace

**Goal**: DAT agent discovers, hires, and pays third-party agents (Legal-Bot, Concierge-Bot, etc.) through the A2A protocol with cryptographic contracts and micropayments.

**Use Case**: DAT agent needs legal review of a lease. It discovers a "LegalBot" via the agent marketplace, verifies its trust score and credentials (via ZKP), negotiates a price (via x402), delegates the lease review task, receives results, and pays upon satisfaction.

**Architecture**:
```
┌─────────────────┐   1. Discover    ┌──────────────────┐
│  DAT Agent       │ ────────────►    │  Agent Registry   │
│  (Delegator)     │                  │  DID-based lookup  │
│                  │   2. Verify VC   │  + VC verification │
│                  │ ◄────────────    └──────────────────┘
│                  │
│                  │   3. Negotiate price (x402)
│                  │ ────────────►    ┌──────────────────┐
│                  │                  │  External Agent    │
│                  │   4. Delegate    │  (LegalBot)        │
│                  │ ────────────►    │  did:dat:mainnet:  │
│                  │                  │  agent_abc123      │
│                  │   5. Result      │                    │
│                  │ ◄────────────    └──────────────────┘
│                  │
│                  │   6. Settle payment
│                  │ ────────────►    ┌──────────────────┐
│                  │                  │  Payment Contract  │
│                  │                  │  (Escrow/x402)     │
└─────────────────┘                  └──────────────────┘
```

**Implementation Phases**:

**Phase 3A — Agent Marketplace Discovery (weeks 7-8)**:
- Public agent registry: `GET /api/v1/agents/marketplace` — agents opt-in with capabilities, pricing, trust score
- Agent Card v2: extended with `services` (offered tasks), `pricing` (per-task rates), `credentials` (held VCs), `availability`
- Discovery MCP tool enhancement: `discover_agents` now searches by service type, trust threshold, price range
- DNS-based discovery for cross-org: `_dat._tcp.example.com` SRV records

**Phase 3B — Negotiation Protocol (weeks 8-9)**:
- 10th MCP tool in delegation server: `negotiate_task`
  - Agent sends `ServiceRequest` (task description, max price, required trust, deadline)
  - External agent responds with `ServiceOffer` (price, estimated time, required credentials)
  - DAT agent evaluates offer (price within budget, trust above threshold, credentials valid)
  - Accept/reject with HITL approval for payments above threshold
- Redis-backed negotiation state: `dat:agent:negotiation:{sessionId}`
- Timeout: 60s per negotiation round, max 3 rounds

**Phase 3C — Micropayment Settlement (weeks 9-10)**:
- Connect x402 payment flow to delegation:
  - Pre-task: escrow bond deposited (existing escrow service)
  - Post-task: payment released based on satisfaction (result quality + trust signal)
  - Dispute: escrow holds payment, admin resolves
- Smart contract: `DATServiceEscrow.sol` (extends existing DATReputationRegistry)
  - `createServiceAgreement(delegatorDid, delegateeDid, amount, taskHash)`
  - `completeService(taskId, satisfaction)` — releases payment
  - `disputeService(taskId, reason)` — holds in escrow
- Trust signal feedback: delegation outcome feeds back into delegatee's reputation
  - Successful completion: `action_success` (source: `delegation_payment`)
  - Failed/disputed: `action_failure` or `violation`

**Key Files to Modify/Create**:
- `agent-registry/src/routes/marketplace.ts` (NEW — public agent marketplace)
- `dat-agent/src/mcp-servers/delegation.ts` (MODIFY — add negotiate_task)
- `dat-agent/src/services/negotiationService.ts` (NEW — offer/counter-offer state machine)
- `dat-agent/src/services/paymentService.ts` (NEW — x402 + escrow integration)
- `gateway/src/routes/x402.ts` (MODIFY — delegation payment support)
- `contracts/dat-service-escrow/` (NEW — Solidity escrow contract)

---

## 4. Implementation Roadmap

### Phase 1: Verifiable Credentials + ZKP (Weeks 1-3) ✅ COMPLETE
- **Week 1**: W3C VC JSON-LD issuance in ZK service, Ed25519Signature2020 proof suite ✅
- **Week 2**: Groth16 circuits for trust_threshold + org_membership, proof generation/verification endpoints ✅
- **Week 3**: Credentials MCP server (10th), presentation protocol, integration with A2A delegation ✅

**Deliverable**: Agent can present ZKP to external services proving "trust > 70" without revealing exact score.

### Phase 2: Recursive Skill Builder (Weeks 4-7)
- **Week 4**: Skill definition DSL (JSON schema), DynamicSkill Prisma model, validator
- **Week 5**: QuickJS sandbox engine, skill pipeline interpreter
- **Week 6**: `build_skill` MCP tool with HITL approval, Telegram integration
- **Week 7**: Dashboard UI for custom skills, skill lifecycle (create/test/approve/retire)

**Deliverable**: Agent discovers a new website, writes a scraper skill, tests in sandbox, gets human approval, uses it immediately.

### Phase 3: Agentic Marketplace (Weeks 7-10)
- **Week 7**: Agent marketplace discovery (public registry + DNS SRV)
- **Week 8**: Negotiation protocol (ServiceRequest/ServiceOffer state machine)
- **Week 9**: Micropayment settlement (x402 + escrow integration)
- **Week 10**: Smart contract deployment, end-to-end demo

**Deliverable**: Agent hires external LegalBot, negotiates price, delegates lease review, pays on completion.

---

## 5. The "Viral Demo" Moment

Live demonstration where the DAT agent:

1. **Receives task** via Telegram: "Find me an apartment near Grafton Street, Dublin"
2. **Discovers** that the local site (daft.ie) has no existing scraper skill
3. **Browses** the site via Browser MCP, identifies data structure
4. **Generates** a new scraper skill definition via Skill Builder
5. **Tests** the skill in QuickJS sandbox — extracts 5 sample listings
6. **Sends Telegram approval**: "I created a new skill `scrape_daft_ie`. Test results: 5 listings found. Approve?"
7. **On approval**: Registers skill, runs full search, finds 12 apartments
8. **Discovers** a LegalBot agent on the marketplace with trust 82 and `LeaseReviewCredential`
9. **Negotiates** price: LegalBot offers 0.005 USDC per review, DAT agent accepts
10. **Delegates** lease review for top 3 apartments
11. **Presents ZKP** to landlord's AI proving "verified Dublin resident + trust > 70" — unlocks 5% discount
12. **Sends results** to Telegram: apartment shortlist with legal review notes and discount confirmation
13. **Asks**: "Block calendar for viewings?" — **1-tap approval**

---

## 6. Dependency Matrix

| Phase | Depends On | External Dependencies |
|---|---|---|
| Phase 1 (VC/ZKP) | `@dat/crypto` (built), ZK service schema (built) | `circomlibjs`, `jsonld` npm packages |
| Phase 2 (Skill Builder) | Browser MCP (built), skills.ts patterns (built) | `quickjs-emscripten` npm package |
| Phase 3 (Marketplace) | Phase 1 (VC verification), delegation (built), x402 (built) | Sepolia testnet ETH, Solidity contract |

---

## 7. Risk Assessment

| Risk | Impact | Mitigation |
|---|---|---|
| ZKP circuit compilation complexity | High | Use pre-compiled circuits, avoid runtime compilation |
| QuickJS sandbox escape | Critical | No network/FS access in sandbox, existing MCP tools only via DSL |
| Cross-org agent availability | Medium | Start with same-org fleet agents, expand to external |
| Micropayment gas costs | Medium | Batch settlements, Layer 2 (Optimism/Base) for production |
| Skill generation quality | Medium | HITL approval gate, test-before-register, auto-expire unused |

---

## 8. Success Metrics

| Metric | Target | Measurement |
|---|---|---|
| VC issuance latency | < 500ms | Service monitoring |
| ZKP generation time | < 2s | Circuit benchmark |
| Skill builder approval rate | > 70% | HITL approval tracking |
| Cross-agent delegation success | > 85% | DelegationRecord completion rate |
| Negotiation completion rate | > 90% | Negotiation session tracking |
| End-to-end demo time | < 5 minutes | Live demo timing |

---

## 9. Files Reference (Existing Foundation)

### Cryptographic Identity
- `dat-agent/src/services/didResolver.ts` — Ed25519 key management, request signing, signature verification
- `src/shared/crypto/index.ts` — Key generation, DID generation, signing/verification, multibase encoding
- `docs/did-method-dat-spec.md` — W3C DID method specification for `did:dat`

### A2A Delegation
- `dat-agent/src/services/delegationService.ts` — Trust attenuation, agent discovery, delegate/accept/poll
- `dat-agent/src/mcp-servers/delegation.ts` — discover_agents + delegate_task MCP tools
- `dat-agent/src/routes/a2a.ts` — A2A receiver routes (accept, poll, agent card, chain)
- `gateway/src/routes/a2a.ts` — A2A gateway proxy for cross-service delegation

### ZK/Credential Infrastructure
- `zk/prisma/schema.prisma` — ZKProof, ZKCredential, VerificationKey, SetupCeremony models
- `zk/src/services/circuitManager.ts` — Circuit artifact loading
- `zk/src/services/proofService.ts` — Groth16 proof operations
- `zk/src/services/credentialService.ts` — Credential CRUD
- `agent-registry/src/routes/credentials.ts` — Credential management (AES-256-GCM encrypted)

### Payment Infrastructure
- `gateway/src/routes/x402.ts` — x402 trust-gated payment endpoints
- `escrow/src/services/bondService.ts` — Bond deposit/release/slash
- `contracts/dat-reputation-registry/` — Solidity contract + Hardhat project
- `erc8004-bridge/src/services/bridgeService.ts` — Ethereum bridge sync

### Compound Skills (Pattern Reference)
- `dat-agent/src/mcp-servers/skills.ts` — 20 compound skills (deterministic pipelines)
- `dat-agent/src/services/toolRegistry.ts` — Tool registration + sandbox filtering
- `docs/SKILL-WRAPPED-MCP.md` — Skill architecture documentation

### Monitoring & Alerting
- `dat-agent/src/services/monitoringWorker.ts` — Background monitoring worker
- `dat-agent/src/services/telegramNotifier.ts` — Telegram push alerts
- `gateway/src/services/telegramService.ts` — Telegram bot integration
