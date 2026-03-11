# DAT Platform - Phase 4 Technical Guide
# DVN + ZK-Identity + TEE Attestation + Escrow/Slashing

**Date:** February 6, 2026
**Target Audience:** Junior Developers & New Team Members
**Status:** IMPLEMENTED

---

## Table of Contents

1. [Why Phase 4 Exists](#1-why-phase-4-exists)
2. [The Problem We Are Solving](#2-the-problem-we-are-solving)
3. [Architecture Overview](#3-architecture-overview)
4. [Service 1: Escrow & Slashing (Port 3013)](#4-service-1-escrow--slashing-port-3013)
5. [Service 2: Decentralized Verifier Network - DVN (Port 3010)](#5-service-2-decentralized-verifier-network---dvn-port-3010)
6. [Service 3: ZK-Identity Masking (Port 3011)](#6-service-3-zk-identity-masking-port-3011)
7. [Service 4: TEE Attestation (Port 3012)](#7-service-4-tee-attestation-port-3012)
8. [How All 4 Services Work Together](#8-how-all-4-services-work-together)
9. [Feature Flags and Backward Compatibility](#9-feature-flags-and-backward-compatibility)
10. [HTTP Headers Added in Phase 4](#10-http-headers-added-in-phase-4)
11. [OPA Policy Extensions](#11-opa-policy-extensions)
12. [SDK Methods for Agents](#12-sdk-methods-for-agents)
13. [Database Overview](#13-database-overview)
14. [Inter-Service Communication Map](#14-inter-service-communication-map)
15. [Testing Strategy](#15-testing-strategy)
16. [Glossary](#16-glossary)

---

## 1. Why Phase 4 Exists

### The DAT Platform Story So Far

The DAT (Decentralized Agent Trust) platform lets AI agents act on behalf of humans in a trusted way. Before Phase 4, we had:

- **Identity Service (3001):** Registers agents with DIDs (Decentralized Identifiers) and manages their identity lifecycle.
- **Binding Service (3002):** Creates cryptographic bonds between humans and their AI agents ("this agent works for me").
- **Authorization Service (3003):** Decides whether an agent is allowed to perform a specific action using OPA (Open Policy Agent).
- **Gateway Service (3004):** The API gateway that routes requests and verifies identity headers.
- **Monitoring Service (3005):** Anomaly detection and kill-switch for suspicious agent behavior.
- **Reputation Service (3006):** Trust scores that reflect an agent's track record.

These 6 services handle the basics: "Who is this agent? Who does it work for? Is it allowed to do this?" But they have limitations:

1. **Single point of verification** - One entity (the platform operator) decides if an agent is trustworthy. If that entity is compromised or biased, the whole system is at risk.
2. **No privacy** - When an agent proves it has a valid human binding, it reveals the human's full identity. There's no way to prove "I have a valid binding" without showing who the human is.
3. **No hardware guarantees** - We trust agents running in software, but we have no way to verify that the agent code hasn't been tampered with at the hardware level.
4. **No financial accountability** - If an agent causes harm, there's no financial recourse. Trust scores go down, but that's just a number.

Phase 4 adds four new services that solve these exact problems.

---

## 2. The Problem We Are Solving

Think of it like a real-world business scenario:

| Real World | DAT Phase 1-3 | DAT Phase 4 |
|------------|---------------|-------------|
| One background check company verifies an employee | One platform operator verifies an agent | **Multiple independent verifiers** vote on whether to trust an agent (DVN) |
| Employee shows full passport to prove identity | Agent reveals full binding to prove authorization | **Agent proves it has authorization without revealing the human's identity** (ZK) |
| Trust the employee's self-reported resume | Trust the agent's self-reported code integrity | **Hardware-level proof** that agent code is genuine and unmodified (TEE) |
| No financial deposit required to work | No financial consequence for misbehavior | **Financial bond** that gets slashed if the agent acts maliciously (Escrow) |

Each service addresses a specific trust gap:

```
Before Phase 4:                          After Phase 4:

  "Trust me, I'm verified"               "N independent verifiers confirmed me" (DVN)
  "Here's my full identity"              "I can prove I'm authorized, privately" (ZK)
  "My code is trustworthy"               "Hardware attestation proves it"        (TEE)
  "I promise I'll behave"                "My $10,000 bond is on the line"        (Escrow)
```

---

## 3. Architecture Overview

### New Services

| Service | Port | Database | What It Does |
|---------|------|----------|-------------|
| Escrow Service | 3013 | `dat_escrow` | Manages financial bonds, locks funds for risky operations, slashes bad actors |
| Verifier Service (DVN) | 3010 | `dat_verifier` | Coordinates multi-party verification through weighted voting consensus |
| ZK Service | 3011 | `dat_zk` | Generates and verifies zero-knowledge proofs for privacy-preserving identity |
| TEE Attestation Service | 3012 | `dat_tee` | Verifies Intel SGX/TDX hardware attestation quotes |

### Build Order (Why This Order Matters)

```
Step 1: Escrow Service (no dependencies on other Phase 4 services)
   |
Step 2: Verifier Service (DVN verifiers must stake bonds via Escrow)
   |
Step 3a: ZK Service         (ZK credentials issued through DVN rounds)
Step 3b: TEE Service         (TEE attestations verified by DVN as optional)
         (3a and 3b are parallel - they don't depend on each other)
```

**Why Escrow first?** Because DVN verifiers need to deposit a financial bond before they can participate. The bond acts as "skin in the game" - if a verifier votes dishonestly, their bond gets slashed. Without the Escrow service, there's no way to enforce this.

**Why DVN before ZK and TEE?** Because ZK credentials can be issued as part of a DVN verification round, and TEE attestations can optionally be submitted as evidence to DVN rounds.

---

## 4. Service 1: Escrow & Slashing (Port 3013)

### Why This Service Exists

Imagine you hire a contractor to renovate your house. You wouldn't hand them $50,000 upfront with no recourse. Instead, you might:
1. Require a **performance bond** (they deposit money upfront)
2. **Hold funds in escrow** during the work
3. Apply a **cooldown period** before releasing payment
4. **Slash the bond** if they damage your property

The Escrow service does exactly this for AI agents. Organizations deposit bonds, and when their agents perform high-risk actions (large financial transactions, accessing sensitive data), funds are locked in escrow. If the agent misbehaves, the bond gets slashed.

### Directory Structure

```
src/services/escrow/
  prisma/schema.prisma         -- Database models
  src/
    index.ts                   -- Express server, background tasks
    routes/
      health.ts                -- Health check endpoint
      bonds.ts                 -- Bond deposit/release/query endpoints
      escrows.ts               -- Escrow lock/release/check endpoints
      slashing.ts              -- Slash propose/execute/DVN callback endpoints
      providers.ts             -- Provider configuration endpoints
    services/
      bondService.ts           -- Bond lifecycle: deposit, lock, unlock, slash, release
      escrowService.ts         -- Escrow lifecycle: lock, release, process expired
      slashingService.ts       -- Slash proposal, DVN voting, execution
      providers/
        escrowProvider.ts      -- Abstract provider interface
        internalProvider.ts    -- Database-backed provider (default)
        evmProvider.ts         -- EVM blockchain stub (future)
    middleware/
      errorHandler.ts          -- DATError handling
      metrics.ts               -- Prometheus metrics
```

### Data Models (What's Stored in the Database)

**Bond** - An organization's financial deposit

```
Bond
  id:              UUID
  organizationDid: "did:dat:mainnet:org_acme_corp"   -- Who deposited the bond
  agentDid:        "did:dat:mainnet:agent_helper_1"   -- Optional: bond for specific agent
  amount:          10000.0000                          -- Total bond amount (DAT_CREDIT)
  lockedAmount:    2500.0000                           -- Currently locked in escrows
  availableAmount: 7500.0000                           -- Available for new escrows
  status:          "active"                            -- active | locked | depleted | released
  providerType:    "internal"                          -- internal (DB-backed) or evm (blockchain)
```

**Escrow** - A temporary fund lock for a specific action

```
Escrow
  id:              UUID
  bondId:          -> Bond                             -- Which bond backs this escrow
  agentDid:        "did:dat:mainnet:agent_helper_1"
  actionType:      "transaction"                       -- What kind of action
  actionName:      "transfer_funds"                    -- Specific action name
  actionAmount:    5000.00                             -- Dollar value of the action
  escrowAmount:    500.00                              -- How much is locked (10% of action)
  status:          "locked"                            -- created -> locked -> releasing -> released | slashed
  cooldownPeriod:  604800                              -- 7 days (in seconds)
  lockExpiresAt:   "2026-02-13T..."                    -- When cooldown ends
```

**SlashEvent** - A record of penalizing bad behavior

```
SlashEvent
  id:              UUID
  bondId:          -> Bond
  agentDid:        "did:dat:mainnet:agent_helper_1"
  proposerDid:     "did:dat:mainnet:verifier_dvn_system"  -- Who proposed the slash
  proposalReason:  "Persistent dissensus: 4/10 votes against consensus"
  evidenceHash:    "abc123..."                         -- Link to audit evidence
  slashAmount:     500.00                              -- How much to slash
  slashPercentage: 5.00                                -- As percentage of bond
  status:          "proposed"                          -- proposed -> voting -> approved/rejected -> executed
  dvnRoundId:      UUID                                -- DVN verification round for the slash vote
```

**BondTransaction** - Audit trail for every balance change

```
BondTransaction
  id:              UUID
  bondId:          -> Bond
  type:            "lock"         -- deposit | lock | unlock | slash | release | refund
  amount:          500.00
  balanceAfter:    10000.00       -- Bond total after this transaction
  lockedAfter:     500.00         -- Locked amount after this transaction
```

### Key Business Logic

#### How Bond Sufficiency Is Calculated

When an agent tries to perform an action, the Authorization service asks: "Does this agent have enough bond?"

```
File: src/services/escrow/src/services/bondService.ts

Required Bond = max(1.0, actionAmount * 10%)

Example:
  - Agent wants to transfer $5,000
  - Required bond = max(1.0, 5000 * 0.1) = $500
  - System checks if any active bonds for this agent/org have >= $500 available
```

The minimum bond is always 1.0 DAT_CREDIT, even for small actions. For large transactions, it's 10% of the action amount.

#### How Funds Get Locked and Released

```
1. Agent requests action "transfer $5,000"
2. Authorization service says: "OK, but lock $500 in escrow first"
3. Escrow service:
   a. Checks bond has $500 available        -- bondService.checkSufficiency()
   b. Locks $500 from bond                  -- bondService.lockFunds()
   c. Creates escrow record with cooldown   -- escrowService.lockEscrow()
4. Action executes
5. Cooldown period runs (7 days for "high" risk)
6. After cooldown: escrow moves to "releasing" status  -- Background task every 60s
7. Agent or system calls release             -- escrowService.releaseEscrow()
   a. Checks cooldown has expired
   b. Checks no pending slash events
   c. Unlocks $500 back to bond              -- bondService.unlockFunds()
```

#### Cooldown Tiers (From EscrowProviderConfig)

| Risk Level | Cooldown | Use Case |
|-----------|----------|----------|
| Low | 24 hours | Read-only API calls, basic queries |
| Medium | 3 days | Data modifications, sending messages |
| High | 7 days | Financial transactions, large data transfers |
| Critical | 30 days | Account deletion, full data export, admin operations |

#### How Slashing Works

```
1. Fraud detected (by Monitoring service, DVN, or manual report)
2. SlashingService.proposeSlash() creates a slash proposal
3. If DVN is configured:
   a. Creates a DVN verification round for the slash vote
   b. Verifiers review evidence and vote
   c. DVN sends callback to slashing/dvn-result endpoint
4. If approved (or if DVN not configured, stays as "proposed"):
   a. SlashingService.executeSlash()
   b. BondService.slashFunds() - permanently removes funds from bond
   c. Notifies Reputation service with weight=-1.0 signal (maximum negative impact)
   d. Stores evidence in Audit Storage
```

### API Endpoints

| Method | Path | What It Does |
|--------|------|-------------|
| POST | `/api/v1/escrow/bonds/deposit` | Deposit a new bond |
| GET | `/api/v1/escrow/bonds` | List bonds for org/agent |
| GET | `/api/v1/escrow/bonds/:id` | Get bond details |
| POST | `/api/v1/escrow/bonds/:id/release` | Release entire bond (must have no active escrows) |
| GET | `/api/v1/escrow/bonds/:id/transactions` | Get bond transaction history |
| POST | `/api/v1/escrow/lock` | Lock escrow for action |
| POST | `/api/v1/escrow/check` | Check bond sufficiency |
| GET | `/api/v1/escrow/:id` | Get escrow details |
| POST | `/api/v1/escrow/:id/release` | Release escrow after cooldown |
| POST | `/api/v1/slashing/propose` | Propose a slash |
| GET | `/api/v1/slashing` | List slash events |
| GET | `/api/v1/slashing/:id` | Get slash event details |
| POST | `/api/v1/slashing/:id/execute` | Execute approved slash |
| POST | `/api/v1/slashing/:id/dvn-result` | DVN vote result callback |

### Provider Abstraction (Why It Matters)

The Escrow service uses an **abstract provider interface**:

```typescript
// File: src/services/escrow/src/services/providers/escrowProvider.ts

interface EscrowProvider {
  deposit(orgDid, amount, currency): Promise<{ ref: string }>;
  lock(bondRef, amount): Promise<boolean>;
  unlock(bondRef, amount): Promise<boolean>;
  slash(bondRef, amount, evidenceHash): Promise<{ ref: string }>;
  release(bondRef): Promise<boolean>;
  getBalance(bondRef): Promise<{ total, locked, available }>;
}
```

Today, we ship with `InternalEscrowProvider` (database-backed). In the future, `EVMEscrowProvider` will integrate with Ethereum smart contracts so bonds are on-chain. The abstraction means we don't need to rewrite any business logic when that happens.

### Background Tasks

- **Process Expired Escrows** (every 60 seconds): Finds escrows past their cooldown deadline and moves them from `locked` to `releasing` status.

---

## 5. Service 2: Decentralized Verifier Network - DVN (Port 3010)

### Why This Service Exists

Before DVN, a single entity (our platform) decided if an agent was verified. This is like one judge deciding every court case alone - it works, but it's centralized and vulnerable. If that single verifier is compromised, hacked, or biased, every verification decision is suspect.

DVN replaces this with a panel of independent verifiers who vote. Think of it like a jury system:
- Multiple verifiers are randomly selected
- Each verifier independently reviews the evidence
- They cast weighted votes
- A supermajority (67%) must agree for the decision to pass
- Verifiers who consistently vote against consensus get punished (slashed)

This means no single party controls verification. Even if one verifier is compromised, the consensus of the group protects the system.

### Directory Structure

```
src/services/verifier/
  prisma/schema.prisma
  src/
    index.ts                       -- Express server + background deadline checker (every 30s)
    routes/
      health.ts
      verifiers.ts                 -- Register, get, list, activate, deregister
      rounds.ts                    -- Create round, vote, tally, get result
      admin.ts                     -- DVN configuration management
    services/
      verifierService.ts           -- Verifier registration, activation, weight calculation
      roundService.ts              -- Round lifecycle, verifier assignment, weighted random selection
      consensusService.ts          -- Vote casting, tallying, slashing persistent dissenters
    middleware/
      errorHandler.ts
      metrics.ts                   -- dat_verification_rounds_total, dat_verification_votes_total, etc.
```

### Data Models

**Verifier** - A node that participates in voting

```
Verifier
  did:              "did:dat:mainnet:verifier_alice_1"
  name:             "Alice's Verifier Node"
  operatorOrgDid:   "did:dat:mainnet:org_alice_inc"    -- Which organization runs this verifier
  publicKey:        "ed25519:abc123..."                 -- For signature verification
  endpoint:         "https://verifier.alice.com"        -- API endpoint
  bondId:           -> Escrow Bond                      -- Must have a bond to participate
  stakedAmount:     5000.0000                           -- How much is staked
  status:           "active"                            -- pending -> active -> suspended | deregistered
  trustScore:       75.00                               -- 0-100, affects weight
  weight:           1.2345                              -- Calculated from trustScore + stakedAmount
  totalVotes:       100                                 -- Lifetime vote count
  consensusVotes:   92                                  -- Votes aligned with final decision
  dissensusVotes:   8                                   -- Votes against final decision
  slashCount:       0                                   -- Times slashed
  specializations:  ["identity", "financial"]           -- What types of verification this node handles
```

**VerificationRound** - A single verification decision

```
VerificationRound
  id:              UUID
  agentDid:        "did:dat:mainnet:agent_to_verify"    -- Who is being verified
  requestedLevel:  "enhanced"                           -- basic | standard | enhanced | maximum
  requesterDid:    "did:dat:mainnet:org_requester"      -- Who requested the verification
  threshold:       0.6700                               -- 67% weighted approval needed
  minVerifiers:    3                                    -- At least 3 must be assigned
  maxVerifiers:    7                                    -- At most 7
  status:          "voting"                             -- submitted -> assigned -> voting -> tallying -> approved/rejected/expired
  approvalWeight:  3.5000                               -- Sum of weights that voted approve
  rejectionWeight: 1.2000                               -- Sum of weights that voted reject
  totalWeight:     4.7000                               -- Total non-abstain weight
  finalDecision:   null                                 -- approved | rejected | expired (set after tally)
  votingDeadline:  "2026-02-07T12:00:00Z"               -- 24 hours from assignment
```

**VerificationVote** - A single verifier's vote

```
VerificationVote
  roundId:            -> VerificationRound
  verifierDid:        "did:dat:mainnet:verifier_alice_1"
  decision:           "approve"                         -- approve | reject | abstain
  weight:             1.2345                            -- Verifier's weight at time of vote
  reasoning:          "Identity documents verified..."  -- Optional explanation
  evidence:           { "documents": [...] }            -- Optional supporting evidence
  signature:          "ed25519:sig..."                   -- Cryptographic signature of the vote
  alignedWithConsensus: true                            -- Set after tally
  slashed:            false                             -- Set if verifier was penalized
```

### Key Algorithms

#### The Weight Formula

Every verifier has a `weight` that determines how much their vote counts. The formula combines trust score and financial stake:

```
File: src/services/verifier/src/services/verifierService.ts:256-259

weight = (trustScore / 100) * (1 + log2(1 + stakedAmount / 1000))

Minimum weight: 0.1 (even low-trust verifiers get a small voice)
```

**Why this formula?**

- `trustScore / 100`: Normalizes trust to 0-1. A verifier with trust score 75 gets a base factor of 0.75.
- `log2(1 + stakedAmount / 1000)`: Logarithmic scaling for stake. This means the first $1,000 staked has the most impact. Staking $10,000 doesn't give you 10x the weight of $1,000 - it gives you ~3.5x. This prevents wealthy actors from dominating.

**Examples:**

| Trust Score | Staked Amount | Weight Calculation | Final Weight |
|-------------|---------------|-------------------|-------------|
| 50 | 0 | 0.50 * (1 + log2(1)) = 0.50 * 1.0 | **0.50** |
| 75 | 1,000 | 0.75 * (1 + log2(2)) = 0.75 * 2.0 | **1.50** |
| 90 | 5,000 | 0.90 * (1 + log2(6)) = 0.90 * 3.58 | **3.23** |
| 100 | 10,000 | 1.00 * (1 + log2(11)) = 1.00 * 4.46 | **4.46** |
| 30 | 0 | 0.30 * (1 + log2(1)) = 0.30 * 1.0 | **0.30** |

#### Weighted Random Verifier Selection

When a round is created, we don't pick verifiers alphabetically or by highest weight. We use **weighted random selection without replacement**:

```
File: src/services/verifier/src/services/roundService.ts:216-245

Algorithm:
1. Start with all active verifiers and their weights
2. For each slot (up to maxVerifiers):
   a. Sum all remaining weights -> totalWeight
   b. Generate random number between 0 and totalWeight
   c. Walk through verifiers, subtracting each weight from the random number
   d. When random <= 0, that verifier is selected
   e. Remove selected verifier from the pool (without replacement)
3. Repeat until we have enough verifiers
```

**Why weighted random instead of "pick the top N"?**

- **Prevents oligarchy:** If we always picked the highest-weight verifiers, the same small group would control all decisions.
- **Gives newcomers a chance:** A new verifier with weight 0.5 still has a chance of being selected, just less likely than one with weight 3.0.
- **Keeps verifiers honest:** Since selection is random, verifiers can't predict which rounds they'll be assigned to, making collusion harder.

#### Consensus Calculation

```
File: src/services/verifier/src/services/consensusService.ts:181-231

1. Collect all votes (ignore abstains for threshold calculation)
2. Sum approval weights and rejection weights
3. Calculate approval ratio = approvalWeight / totalWeight
4. If approvalRatio >= threshold (default 0.67): APPROVED
5. Otherwise: REJECTED

Example:
  5 verifiers vote, one abstains:
  - Alice (weight 1.5): approve    -> approvalWeight += 1.5
  - Bob (weight 2.0): approve      -> approvalWeight += 2.0
  - Carol (weight 1.0): reject     -> rejectionWeight += 1.0
  - Dave (weight 0.8): approve     -> approvalWeight += 0.8
  - Eve (weight 1.2): abstain      -> ignored

  approvalWeight = 4.3, rejectionWeight = 1.0, totalWeight = 5.3
  approvalRatio = 4.3 / 5.3 = 0.811 (81.1%)
  0.811 >= 0.67 -> APPROVED
```

#### Auto-Slashing Persistent Dissenters

After tallying, verifiers who voted against the final decision are tracked. If a verifier consistently votes against consensus, they may be acting in bad faith:

```
File: src/services/verifier/src/services/consensusService.ts:326-367

Conditions for auto-slash proposal:
  1. Verifier has cast at least 5 votes (DISSENSUS_MIN_VOTES)
  2. More than 30% of their votes were against consensus (DISSENSUS_SLASH_THRESHOLD)

If both conditions are met:
  - Propose a 5% bond slash via the Escrow service
  - Increment the verifier's slashCount
```

### API Endpoints

| Method | Path | What It Does |
|--------|------|-------------|
| POST | `/api/v1/verifiers/register` | Register new verifier (requires bond) |
| GET | `/api/v1/verifiers/:did` | Get verifier info |
| GET | `/api/v1/verifiers` | List verifiers (filter by status) |
| POST | `/api/v1/verifiers/:did/activate` | Activate verifier (bond must be confirmed active) |
| POST | `/api/v1/verifiers/:did/deregister` | Deregister verifier |
| POST | `/api/v1/rounds/create` | Create a new verification round |
| GET | `/api/v1/rounds/:id` | Get round with votes and assignments |
| GET | `/api/v1/rounds` | List rounds (filter by agentDid, status) |
| POST | `/api/v1/rounds/:id/vote` | Cast a weighted vote (requires Ed25519 signature) |
| GET | `/api/v1/rounds/:id/result` | Get consensus result |
| POST | `/api/v1/rounds/:id/tally` | Force tally after deadline |
| GET | `/api/v1/admin/config` | Get DVN configuration |
| PUT | `/api/v1/admin/config` | Update DVN configuration |

### Background Tasks

- **Deadline Checker** (every 30 seconds): Finds rounds past their `votingDeadline` and auto-tallies them. This ensures rounds don't hang forever if some verifiers don't vote.

### Lifecycle: End-to-End Verification Round

```
1. Identity service (or external caller) creates round:
   POST /api/v1/rounds/create
   { agentDid, requestedLevel: "enhanced", requesterDid }

2. System auto-assigns verifiers (weighted random selection):
   Round status: submitted -> assigned -> voting
   Voting deadline set: now + 24 hours

3. Each assigned verifier reviews evidence and votes:
   POST /api/v1/rounds/:id/vote
   { verifierDid, decision: "approve", reasoning, signature }

4. After all votes received (or deadline passes):
   POST /api/v1/rounds/:id/tally (or auto-tally by background task)

5. Consensus calculated:
   - If >= 67% weighted approval: status -> "approved"
   - Otherwise: status -> "rejected"

6. Post-tally:
   - Each vote marked as aligned/dissensus
   - Verifier stats updated (totalVotes, consensusVotes, dissensusVotes)
   - Persistent dissenters flagged for potential slashing
   - Identity service notified of result (fire-and-forget)
```

---

## 6. Service 3: ZK-Identity Masking (Port 3011)

### Why This Service Exists

Consider this scenario: An AI agent wants to make a purchase on behalf of its human owner. The store needs to know "this agent has a valid, active binding to a real human." But the human doesn't want the store to know their full identity.

Without ZK (zero-knowledge proofs), the agent would have to share: "I am agent_helper_1, bound to human John Smith (did:dat:mainnet:human_john_smith), with binding ID bind_abc123, which expires on 2027-01-01."

With ZK, the agent can prove: "I have a valid, unexpired binding to a real human" without revealing who the human is, what the binding ID is, or any other private details.

This is called **selective disclosure** - proving something is true without revealing the underlying data.

### What Is a Zero-Knowledge Proof? (Simplified)

A zero-knowledge proof lets you prove a statement is true without revealing the evidence. Classic analogy:

> You're colorblind, and I want to prove I can see color. I give you two balls - one red, one blue. You put them behind your back, maybe switch them, and show me one. I tell you if you switched or not. After 100 rounds of me being correct, you're convinced I can see color, but you never learned what "red" or "blue" look like.

In our system:
- **Prover** (the agent): Has private data (binding details, trust score)
- **Verifier** (anyone): Checks the proof is valid using only public data
- **Circuit**: Mathematical rules that define what the proof must demonstrate

### Our ZK Implementation: Groth16 via SnarkJS

We use the **Groth16** proof system, which is:
- The most battle-tested ZK proof system (used in Zcash, Tornado Cash, etc.)
- Produces very small proofs (~200 bytes)
- Verification is extremely fast (milliseconds)
- Requires a one-time "trusted setup" ceremony per circuit

We implement this using **SnarkJS** (JavaScript library) and **Circom** (circuit programming language).

### Directory Structure

```
src/services/zk/
  prisma/schema.prisma
  circuits/                       -- Circom circuit definitions
    binding_proof.circom          -- "I have a valid human binding"
    trust_threshold.circom        -- "My trust score exceeds X"
    spending_limit.circom         -- "I'm authorized to spend up to $X"
    org_membership.circom         -- "I belong to organization Y"
  trusted_setup/                  -- Trusted setup ceremony artifacts
    pot12_final.ptau
  src/
    index.ts
    routes/
      health.ts
      proofs.ts                   -- Generate and verify proofs
      credentials.ts              -- Issue, get, revoke ZK credentials
      setup.ts                    -- Trusted setup ceremony management
    services/
      proofService.ts             -- Groth16 proof generation and verification
      credentialService.ts        -- ZK credential lifecycle
      circuitManager.ts           -- Load circuit artifacts (WASM, zkey files)
      witnessGenerator.ts         -- Generate witness from inputs
    middleware/
      errorHandler.ts
      metrics.ts
```

### The 4 Circuits (What Can Be Proved)

#### 1. `binding_proof` - "I have a valid human binding"

**Purpose:** Prove an agent has a valid, unexpired binding to a human without revealing who the human is.

```
Private Inputs (known only to prover):
  - humanDid        -- The human's identity
  - bindingId       -- The specific binding
  - bindingSecret   -- Secret from the binding ceremony
  - bindingExpiresAt -- When the binding expires

Public Inputs (visible to verifier):
  - agentDid        -- Which agent is making the claim
  - currentTimestamp -- Current time (to check expiry)
  - outputCommitment -- Poseidon hash commitment

What the circuit proves:
  1. Poseidon(humanDid, bindingId, bindingSecret) == commitment  (binding is real)
  2. currentTimestamp < bindingExpiresAt                          (binding hasn't expired)
```

The verifier sees: "Agent X has a valid, unexpired binding" but learns nothing about the human.

#### 2. `trust_threshold` - "My trust score exceeds X"

**Purpose:** Prove a trust score exceeds a minimum threshold without revealing the actual score.

```
Private Inputs:
  - actualTrustScore    -- e.g., 85.0
  - agentDid
  - scoreSignature      -- Reputation service's signature on the score

Public Inputs:
  - threshold           -- e.g., 70.0
  - reputationServicePublicKey
  - currentTimestamp

What it proves:
  1. The signature is valid (score was really issued by Reputation service)
  2. actualTrustScore >= threshold
```

A service provider can require "trust score >= 70" without learning the agent's actual score is 85.

#### 3. `spending_limit` - "I'm authorized to spend up to $X"

**Purpose:** Prove spending authorization without revealing the actual limit.

```
Private Inputs:
  - actualSpendingLimit  -- e.g., $10,000
  - bindingId
  - limitSignature       -- Signed by the binding authority

Public Inputs:
  - claimedMinimumLimit  -- e.g., $5,000
  - signerPublicKey

What it proves:
  actualSpendingLimit >= claimedMinimumLimit
```

A merchant can verify "this agent can spend at least $5,000" without learning the actual limit is $10,000.

#### 4. `org_membership` - "I belong to organization Y"

**Purpose:** Prove membership in an organization without revealing the agent's full identity.

```
Private Inputs:
  - agentDid            -- The agent's DID
  - membershipProof     -- Merkle proof (path from leaf to root)

Public Inputs:
  - orgDid              -- Which organization
  - membershipRoot      -- Merkle tree root of all members

What it proves:
  The agent's DID is included in the organization's Merkle tree
```

### Data Models

**ZKCredential** - A reusable credential that can generate multiple proofs

```
ZKCredential
  id:              UUID
  agentDid:        "did:dat:mainnet:agent_helper_1"
  credentialType:  "binding_proof"                     -- Which circuit this credential uses
  circuitId:       "binding_proof_circuit"
  circuitVersion:  "1.0.0"
  commitment:      "a1b2c3..."                         -- Poseidon hash commitment (unique)
  publicInputs:    { "agentDid": "...", "threshold": 70 }
  issuedBy:        "did:dat:mainnet:system"
  expiresAt:       "2026-03-08T..."                    -- 30 days from issuance
  status:          "active"                            -- active | revoked | expired
  nullifierHash:   "d4e5f6..."                         -- Prevents double-use (unique)
```

**ZKProof** - A generated proof (expires in 5 minutes)

```
ZKProof
  id:              UUID
  credentialId:    -> ZKCredential (optional)
  circuitId:       "binding_proof_circuit"
  proofData:       { pi_a, pi_b, pi_c, protocol: "groth16", curve: "bn128" }
  publicSignals:   ["signal1", "signal2", ...]
  verified:        false                               -- Set to true after verification
  agentDid:        "did:dat:mainnet:agent_helper_1"
  nonce:           "unique_random_hex"                  -- Prevents replay attacks
  expiresAt:       "2026-02-06T12:05:00Z"              -- 5 minutes from generation
```

**VerificationKey** - The public key for a circuit (used to verify proofs)

```
VerificationKey
  circuitId:        "binding_proof_circuit"              -- Unique
  circuitName:      "Binding Proof"
  verificationKey:  { ... }                             -- JSON from snarkjs
  wasmPath:         "circuits/binding_proof/circuit.wasm" -- Circuit WASM artifact
  zkeyPath:         "circuits/binding_proof/circuit.zkey" -- Proving key artifact
  setupCeremonyId:  UUID                                -- Which trusted setup produced this
```

### How Proof Generation Works

```
File: src/services/zk/src/services/proofService.ts:31-127

1. Client sends: { circuitId, privateInputs, publicInputs, agentDid }

2. Load circuit artifacts:
   - WASM file (circuit compiled to WebAssembly)
   - zkey file (proving key from trusted setup)

3. Call snarkjs.groth16.fullProve(inputs, wasmPath, zkeyPath)
   This internally:
   a. Generates the witness (evaluates the circuit with all inputs)
   b. Produces the Groth16 proof (pi_a, pi_b, pi_c points on BN128 curve)
   c. Extracts public signals

4. Generate unique nonce (32 random bytes) for replay protection

5. Store proof in database with 5-minute expiry

6. Return: { proofId, proofData, publicSignals, nonce, expiresAt }
```

### How Proof Verification Works

```
File: src/services/zk/src/services/proofService.ts:133-201

1. Client sends: { circuitId, proof: { pi_a, pi_b, pi_c }, publicSignals }

2. Load verification key for this circuit

3. Call snarkjs.groth16.verify(vkey, publicSignals, proof)
   This checks mathematical properties without needing private inputs

4. Return: { valid: true/false }
```

### API Endpoints

| Method | Path | What It Does |
|--------|------|-------------|
| POST | `/api/v1/zk/credentials/issue` | Issue a new ZK credential |
| GET | `/api/v1/zk/credentials/:id` | Get credential details |
| DELETE | `/api/v1/zk/credentials/:id` | Revoke a credential |
| GET | `/api/v1/zk/credentials` | List credentials (filter by agent, type) |
| POST | `/api/v1/zk/proofs/generate` | Generate a Groth16 proof |
| POST | `/api/v1/zk/proofs/verify` | Verify a proof |
| GET | `/api/v1/zk/circuits` | List available circuits |
| GET | `/api/v1/zk/circuits/:id/verification-key` | Get verification key for a circuit |
| POST | `/api/v1/zk/setup/contribute` | Contribute to trusted setup ceremony |
| GET | `/api/v1/zk/setup/ceremonies` | List setup ceremonies |

### What Is Trusted Setup? (Important Concept)

Groth16 proofs require a one-time "trusted setup" per circuit. During setup, toxic waste (random secrets) is generated and must be destroyed. If anyone keeps this toxic waste, they could forge proofs.

To mitigate this risk, we use a **ceremony** where multiple parties contribute randomness. As long as at least ONE participant destroys their contribution honestly, the system is secure.

```
Setup Ceremony Flow:
1. Create ceremony for circuit "binding_proof"
2. Party A contributes random data -> partial transcript
3. Party B contributes random data -> builds on Party A's transcript
4. Party C contributes random data -> builds on Party B's transcript
5. Finalize: produce final zkey file and verification key
6. Store artifacts in MinIO (WASM, zkey)
```

---

## 7. Service 4: TEE Attestation (Port 3012)

### Why This Service Exists

Trust scores and verification votes tell us about an agent's behavioral history. ZK proofs tell us about the agent's credentials. But none of these tell us about the **physical environment** where the agent runs.

What if the agent's code has been modified? What if someone swapped the real agent with a malicious version? What if the agent is running in an insecure environment where its secrets can be stolen?

**Trusted Execution Environments (TEEs)** solve this by using special hardware to:
1. Run code in an isolated "enclave" that even the host operating system can't read or modify
2. Produce a cryptographic "attestation quote" that proves exactly what code is running
3. Allow remote parties to verify the quote and confirm the agent is genuine

Think of it like a tamper-evident seal on a shipping container. If anyone opens the container (modifies the code), the seal breaks (attestation fails).

### Intel SGX: The TEE We Support

We currently support **Intel SGX (Software Guard Extensions)** with the DCAP (Data Center Attestation Primitives) protocol. This is the most widely deployed TEE technology for server environments.

Key SGX concepts:
- **Enclave:** A protected memory region where agent code runs. Even root/admin can't read it.
- **MRENCLAVE:** A SHA-256 hash of the enclave's code and initial data. If anyone changes a single byte of code, MRENCLAVE changes.
- **MRSIGNER:** Hash of the signing key that built the enclave. Identifies who created the code.
- **ISV SVN:** Independent Software Vendor Security Version Number. Tracks security patches.
- **TCB (Trusted Computing Base):** The overall security level of the platform (CPU firmware + enclave code).
- **Quote:** A signed attestation data structure that contains all of the above measurements.

### Directory Structure

```
src/services/tee-attestation/
  prisma/schema.prisma
  src/
    index.ts                       -- Express server + background freshness checker (every 5 min)
    routes/
      health.ts
      attestation.ts               -- Submit, get, refresh attestations
      enclaves.ts                  -- Register, revoke, list approved enclaves
      tcb.ts                       -- TCB info cache management
    services/
      attestationService.ts        -- Core attestation lifecycle
      enclaveService.ts            -- Enclave allowlist management
      tcbInfoService.ts            -- Intel PCS integration for TCB info
      freshnessTracker.ts          -- Tracks attestation expiry
    providers/
      teeProvider.ts               -- Abstract provider interface
      sgxProvider.ts               -- Intel SGX DCAP implementation
    middleware/
      errorHandler.ts
      metrics.ts
```

### Data Models

**TEEAttestation** - A verified attestation from an agent

```
TEEAttestation
  id:                    UUID
  agentDid:              "did:dat:mainnet:agent_helper_1"
  platform:              "sgx"                          -- sgx | tdx | sev-snp | trustzone
  quoteHash:             "sha256:abc123..."             -- SHA-256 of raw quote (unique, prevents replay)
  rawQuotePath:          "tee/quotes/abc123.bin"        -- MinIO path for raw quote data
  mrEnclave:             "7a8b9c..."                    -- 32 bytes hex - code measurement
  mrSigner:              "1d2e3f..."                    -- 32 bytes hex - signer measurement
  isvProdId:             1                              -- Product ID
  isvSvn:                3                              -- Security version
  tcbLevel:              "up_to_date"                   -- TCB security status
  advisoryIds:           ["INTEL-SA-00289"]             -- Known vulnerabilities
  verificationStatus:    "valid"                        -- pending | valid | invalid | expired
  attestedAt:            "2026-02-06T12:00:00Z"
  expiresAt:             "2026-02-13T12:00:00Z"         -- 7 days (maxAttestationAgeHours)
  nextAttestationDue:    "2026-02-07T12:00:00Z"         -- 24 hours (attestationIntervalHours)
```

**EnclaveMeasurement** - An approved enclave on the allowlist

```
EnclaveMeasurement
  mrEnclave:         "7a8b9c..."                        -- Unique, the "fingerprint" of approved code
  mrSigner:          "1d2e3f..."
  name:              "DAT Agent Runtime v2.1"
  version:           "2.1.0"
  buildHash:         "git:abc123"
  approvedBy:        "did:dat:mainnet:admin"
  status:            "active"                           -- active | deprecated | revoked
  minIsvSvn:         2                                  -- Minimum security version required
  requiredTcbLevel:  "up_to_date"                       -- Minimum TCB level
```

**TCBInfo** - Cached Intel TCB data

```
TCBInfo
  fmspc:          "00906EA10000"                        -- Intel platform identifier (unique)
  tcbInfoJson:    { ... }                               -- Full TCB info from Intel
  tcbLevels:      [ ... ]                               -- Parsed TCB levels
  fetchedAt:      "2026-02-06T..."
  nextUpdate:     "2026-03-06T..."
```

### How SGX Quote Verification Works (Step by Step)

This is the most complex verification in Phase 4. Here's what happens when an agent submits an attestation:

```
File: src/services/tee-attestation/src/providers/sgxProvider.ts

SGX Quote Structure (binary, minimum 432 bytes):

Offset 0-47:  HEADER (48 bytes)
  [0-1]   version: 3 (DCAP)
  [2-3]   attKeyType: 2 (ECDSA P-256)
  [8-9]   qeSvn
  [10-11]  pceSvn
  [12-27]  qeVendorId (Intel's UUID)
  [28-47]  userData

Offset 48-431: BODY / REPORT (384 bytes)
  [48-63]   cpuSvn (16 bytes)
  [112-143]  MRENCLAVE (32 bytes) <- The code fingerprint
  [176-207]  MRSIGNER (32 bytes)  <- Who built the code
  [304-305]  isvProdId (2 bytes)
  [306-307]  isvSvn (2 bytes)     <- Security patch level
  [368-431]  reportData (64 bytes)

Offset 432+: SIGNATURE DATA (variable)
  [432-435]  signatureDataLength
  [436-499]  ISV Enclave Report Signature (64 bytes, ECDSA P-256)
  [500-563]  Attestation Public Key (64 bytes, x||y coordinates)
  [564-947]  QE Report (384 bytes)
  [948+]     QE Report Signature, Auth Data, Certification Data
```

Verification flow:

```
1. Parse quote binary:
   - Validate minimum size (432 bytes)
   - Check version == 3 (DCAP format)
   - Check QE Vendor ID matches Intel's UUID
   - Extract MRENCLAVE, MRSIGNER, ISV_PROD_ID, ISV_SVN

2. Verify ECDSA signature:
   - Extract signature (r||s format, 64 bytes)
   - Extract attestation public key (x||y coordinates, 64 bytes)
   - Construct uncompressed EC public key (0x04 || x || y)
   - Convert raw (r||s) signature to DER encoding
   - Verify signature over header+body using SHA-256 + ECDSA P-256

3. Check enclave allowlist:
   - Look up MRENCLAVE in EnclaveMeasurement table
   - If not found: REJECT (unknown code)
   - If found but status != "active": REJECT (deprecated/revoked)
   - Check ISV_SVN >= minIsvSvn for this enclave

4. Determine TCB level:
   - Compare CPU SVN, ISV SVN, PCE SVN against Intel's TCB info
   - Possible levels: up_to_date, sw_hardening_needed, configuration_needed, out_of_date, revoked

5. Store attestation with expiry:
   - expiresAt = now + maxAttestationAgeHours (default 168 hours / 7 days)
   - nextAttestationDue = now + attestationIntervalHours (default 24 hours)
```

### TCB Info from Intel

The TCB (Trusted Computing Base) tells us about the security status of the entire platform - not just the enclave code, but the CPU firmware too. Intel publishes this information through their Provisioning Certification Service (PCS):

```
URL: https://api.trustedservices.intel.com/sgx/certification/v4/tcb?fmspc={fmspc}

We cache this data in the TCBInfo table to avoid hitting Intel's API on every attestation.
The data includes TCB levels, advisory IDs, and is refreshed periodically.
```

### API Endpoints

| Method | Path | What It Does |
|--------|------|-------------|
| POST | `/api/v1/tee/attestations/submit` | Submit an SGX/TDX quote for verification |
| GET | `/api/v1/tee/attestations/:id` | Get attestation details |
| POST | `/api/v1/tee/attestations/:id/refresh` | Refresh attestation with new quote |
| GET | `/api/v1/tee/attestations` | List attestations (filter by agent, platform, status) |
| POST | `/api/v1/tee/enclaves/register` | Register an approved enclave measurement |
| DELETE | `/api/v1/tee/enclaves/:mrEnclave` | Revoke an enclave |
| GET | `/api/v1/tee/enclaves` | List approved enclaves |
| GET | `/api/v1/tee/tcb/:fmspc` | Get cached TCB info |
| POST | `/api/v1/tee/tcb/refresh` | Refresh TCB from Intel PCS |
| GET | `/api/v1/tee/providers` | List TEE platform providers |

### Provider Abstraction

Like Escrow, the TEE service uses an abstract provider interface:

```typescript
// File: src/services/tee-attestation/src/providers/teeProvider.ts

interface TEEProvider {
  platform: string;  // "sgx", "tdx", etc.
  verifyQuote(rawQuote: Buffer): Promise<TEEQuoteVerificationResult>;
}
```

Today we ship with `SGXProvider`. Future providers (`TDXProvider`, `SEVSNPProvider`) can be added without changing the core attestation logic.

### Background Tasks

- **Freshness Checker** (every 5 minutes): Finds attestations past their expiry date and marks them as `expired`. Also logs attestations that are due for refresh so agents know to re-attest.

### Attestation Refresh

Attestations expire (default: 7 days). Agents must periodically re-attest to prove their enclave is still running genuine code. The refresh process:

1. Agent submits a new raw quote for an existing attestation
2. Service verifies the new quote
3. Checks that MRENCLAVE matches the original (same code must still be running)
4. Updates the attestation with new expiry dates

If MRENCLAVE doesn't match, the refresh is rejected - this means the agent's code changed.

---

## 8. How All 4 Services Work Together

### End-to-End Scenario: Agent Makes a High-Risk Financial Transaction

```
Step 1: Setup (done once)
  Org deposits $10,000 bond              -> Escrow Service
  Registers verifier with bond stake     -> DVN Service
  Agent's enclave registered on allowlist -> TEE Service

Step 2: Agent Gets Verified via DVN
  Agent requests enhanced verification   -> DVN creates round
  5 verifiers randomly selected          -> weighted random
  Verifiers review evidence + vote       -> 4 approve, 1 rejects
  Consensus: 80% approval >= 67%         -> APPROVED
  Identity service notified              -> agent is "dvn:verified"

Step 3: Agent Gets ZK Credential
  Agent requests binding_proof credential -> ZK Service
  ZK Service validates agent via Identity
  Poseidon hash commitment generated
  Credential issued (valid 30 days)

Step 4: Agent Submits TEE Attestation
  Agent sends SGX quote from enclave     -> TEE Service
  Quote parsed, signature verified
  MRENCLAVE checked against allowlist     -> approved
  TCB level determined                   -> "up_to_date"
  Attestation stored (valid 7 days)

Step 5: Agent Makes High-Risk Request
  Agent sends request through Gateway:
    Headers:
      X-DAT-Agent-DID: did:dat:mainnet:agent_helper_1
      X-DAT-ZK-Proof: <groth16 proof data>
      X-DAT-ZK-Circuit: binding_proof
      X-DAT-ZK-Public-Signals: <signals>
      X-DAT-TEE-Attestation-ID: <attestation uuid>
      X-DAT-Escrow-ID: <escrow uuid>

  Gateway processes request:
    a. Verifies agent identity (Identity Service)      -> agent exists, enabled
    b. Extracts ZK/TEE/Escrow headers into datContext

  Authorization Service checks (via OPA):
    a. agent_verified: true (DVN consensus approved)
    b. binding_valid: true (ZK proof verified)
    c. tee_attested: true (TEE attestation valid)
    d. escrow_sufficient: true (bond has enough funds)
    e. action_permitted: true (within spending limits)
    f. risk_acceptable: true (risk level OK)

  All checks pass -> ALLOWED

Step 6: Escrow Lock
  $500 locked from bond                   -> Escrow Service
  7-day cooldown starts

Step 7: Action Executes
  The financial transaction proceeds

Step 8: Cooldown & Release
  7 days pass with no fraud detected
  Background task moves escrow to "releasing"
  System releases $500 back to bond

Step 9: (Alternative) Fraud Detected
  Monitoring service detects anomaly
  Slash proposed                          -> Escrow Service
  DVN verifiers vote on slash             -> DVN Service
  If approved: $500 slashed from bond
  Reputation score drops by -1.0          -> Reputation Service
  Evidence stored in audit log            -> Audit Storage
```

---

## 9. Feature Flags and Backward Compatibility

All Phase 4 features are opt-in via environment variables:

```env
ENABLE_DVN=true|false          # Decentralized verification
ENABLE_ZK=true|false           # Zero-knowledge proofs
ENABLE_TEE=true|false          # TEE attestation
ENABLE_ESCROW=true|false       # Escrow and slashing
```

### What Happens When Features Are Disabled

| Feature | When Disabled |
|---------|---------------|
| DVN | Identity service uses existing single-verifier path. Agents verified the old way. |
| ZK | Gateway ignores ZK headers. Authorization treats binding as valid via traditional binding check. |
| TEE | `tee_attested` rule defaults to `true` in OPA. No hardware attestation required. |
| Escrow | `escrow_sufficient` rule defaults to `true` in OPA. No bond required. |

**Zero breaking changes:** All existing agents, bindings, and authorizations continue to work exactly as before. Phase 4 adds new verification paths alongside existing ones - it never removes them.

---

## 10. HTTP Headers Added in Phase 4

These headers are passed from agents through the Gateway to downstream services:

| Header | Example Value | Service |
|--------|--------------|---------|
| `X-DAT-ZK-Proof` | `<base64 proof data>` | ZK Service |
| `X-DAT-ZK-Circuit` | `binding_proof` | ZK Service |
| `X-DAT-ZK-Public-Signals` | `["signal1","signal2"]` | ZK Service |
| `X-DAT-TEE-Attestation-ID` | `uuid-of-attestation` | TEE Service |
| `X-DAT-Escrow-ID` | `uuid-of-escrow` | Escrow Service |

The Gateway middleware (`src/services/gateway/src/middleware/identity.ts`) extracts these headers and adds them to `req.datContext`, which is passed to the Authorization service.

---

## 11. OPA Policy Extensions

The Authorization service uses Open Policy Agent (OPA) to make decisions. Phase 4 adds new rules in `infrastructure/opa/policies/dvn.rego`:

```
Main allow rule (updated):

allow = true IF ALL of these are true:
  1. agent_verified     -- Agent identity confirmed (existing OR DVN)
  2. binding_valid      -- Agent has valid human binding (existing OR ZK proof)
  3. action_permitted   -- Action is within allowed scope
  4. within_spending_limits -- Transaction doesn't exceed limits
  5. risk_acceptable    -- Risk level is acceptable
  6. escrow_sufficient  -- Bond covers the action (NEW)
  7. tee_attested       -- Hardware attestation is valid (NEW)
```

Each new rule defaults to `true` when its feature flag is disabled, ensuring backward compatibility.

---

## 12. SDK Methods for Agents

The Agent SDK (`packages/agent-sdk/src/client.ts`) provides these new methods:

### DVN Methods
- `requestDVNVerification(level, attestations?)` - Start a DVN verification round
- `getVerificationStatus(agentDid?)` - Check verification status

### ZK Methods
- `proveBinding(bindingId, privateWitness)` - Generate a binding proof
- `proveThreshold(type, threshold, privateWitness)` - Prove trust threshold
- `proveOrgMembership(orgDid, privateWitness)` - Prove org membership
- `verifyZKProof(circuitId, proof, publicSignals)` - Verify a proof

### TEE Methods
- `attestTEE(platform, rawQuote, enclaveInfo)` - Submit TEE attestation
- `refreshAttestation(attestationId, rawQuote)` - Refresh attestation
- `getTEEStatus()` - Get all attestations

### Escrow Methods
- `depositBond(amount, currency?)` - Deposit a bond
- `checkEscrow(actionType, actionAmount?)` - Check bond sufficiency
- `getBondStatus()` - Get bond details
- `releaseFunds(escrowId)` - Release escrow after cooldown

---

## 13. Database Overview

Each service has its own PostgreSQL database:

| Database | Tables | Key Relationships |
|----------|--------|-------------------|
| `dat_verifier` | Verifier, VerificationRound, RoundAssignment, VerificationVote, DVNConfig | Vote -> Round, Vote -> Verifier, Assignment -> Round + Verifier |
| `dat_zk` | ZKCredential, ZKProof, VerificationKey, SetupCeremony | Proof -> Credential, VerificationKey stores circuit artifacts |
| `dat_tee` | TEEAttestation, EnclaveMeasurement, TCBInfo, TEEProviderConfig | Attestation references EnclaveMeasurement via mrEnclave |
| `dat_escrow` | Bond, Escrow, SlashEvent, BondTransaction, EscrowProviderConfig | Escrow -> Bond, SlashEvent -> Bond, BondTransaction -> Bond |

All models use UUIDs as primary keys. Timestamps use `@default(now())` and `@updatedAt`. Decimal fields use `@db.Decimal(18, 4)` for financial precision.

---

## 14. Inter-Service Communication Map

```
                    +------------------+
                    |  Gateway (3004)  |
                    +--------+---------+
                             |
                    +--------+---------+
                    | Authorization    |
                    | (3003 + OPA)     |
                    +--------+---------+
                             |
         +-------------------+-------------------+
         |                   |                   |
+--------+--------+ +--------+--------+ +--------+--------+
| Identity (3001) | | Reputation      | | Monitoring      |
|                 | | (3006)          | | (3005)          |
+--------+--------+ +--------+--------+ +--------+--------+
         |                   |                   |
         |    +==============+==================+|
         |    ||   PHASE 4 SERVICES             ||
         |    || +-----------+  +-------------+ ||
         |    || | DVN       |  | ZK Service  | ||
         |    || | (3010)    |  | (3011)      | ||
         |    || +-----+-----+  +------+------+ ||
         |    ||       |               |         ||
         |    || +-----+-----+                   ||
         |    || | TEE       |                   ||
         |    || | (3012)    |                   ||
         |    || +-----+-----+                   ||
         |    ||       |                         ||
         |    || +-----+-----------+             ||
         |    || | Escrow Service  |             ||
         |    || | (3013)          |             ||
         |    || +-----------------+             ||
         |    +==================================+|
         +----------------------------------------+

Communication flows:
  DVN     -> Identity (get agent info)
  DVN     -> Reputation (get verifier reputation)
  DVN     -> Escrow (verify bonds, propose slashing)
  DVN     <- Identity (notify verification result)

  ZK      -> Identity (validate agent DIDs)
  ZK      -> MinIO (store circuit artifacts)

  TEE     -> Intel PCS (fetch TCB info)

  Escrow  -> Identity (verify org/agent DIDs)
  Escrow  -> Reputation (emit slash trust signals)
  Escrow  -> DVN (request slash vote)
  Escrow  -> Audit Storage (store slash evidence)
```

---

## 15. Testing Strategy

### Running Tests

```bash
# Individual service tests
npm run test --workspace=src/services/escrow
npm run test --workspace=src/services/verifier
npm run test --workspace=src/services/zk
npm run test --workspace=src/services/tee-attestation

# Integration tests
npm run test:integration

# Full E2E with Docker
docker compose up -d
npm run test:e2e
```

### What to Test (by Service)

**Escrow:**
- Bond deposit/lock/unlock/slash/release lifecycle
- Bond sufficiency calculation (10% minimum, floor at 1.0)
- Cooldown enforcement (can't release before cooldown expires)
- Can't release when pending slash exists
- Provider abstraction (internal provider)
- Atomic transactions (if escrow creation fails, funds unlock)

**DVN:**
- Verifier registration and activation (requires active bond)
- Weight calculation formula
- Weighted random selection algorithm
- Consensus: >= 67% threshold passes, < 67% fails
- Duplicate vote rejection
- Auto-tally expired rounds (background task)
- Persistent dissenter detection and slash proposal

**ZK:**
- Proof generation via snarkjs.groth16.fullProve
- Proof verification via snarkjs.groth16.verify
- Credential issuance with Poseidon hash commitment
- Credential revocation
- Proof expiry (5 minutes)
- Nonce uniqueness (replay protection)

**TEE:**
- SGX quote parsing (correct byte offsets)
- ECDSA P-256 signature verification
- MRENCLAVE allowlist check
- ISV SVN minimum version check
- Attestation expiry and freshness checking
- Quote deduplication (same quote rejected)
- Refresh requires matching MRENCLAVE

---

## 16. Glossary

| Term | Definition |
|------|-----------|
| **DID** | Decentralized Identifier - a self-sovereign identity like `did:dat:mainnet:agent_xyz` |
| **DVN** | Decentralized Verifier Network - multiple parties vote on verification decisions |
| **ZK / ZKP** | Zero-Knowledge Proof - proves a statement without revealing underlying data |
| **Groth16** | A specific ZK proof system. Very small proofs, fast verification, requires trusted setup |
| **SnarkJS** | JavaScript library for generating and verifying Groth16 proofs |
| **Circom** | Programming language for writing ZK circuits |
| **TEE** | Trusted Execution Environment - hardware-isolated code execution |
| **SGX** | Intel Software Guard Extensions - Intel's TEE technology |
| **DCAP** | Data Center Attestation Primitives - SGX's remote attestation protocol |
| **MRENCLAVE** | SHA-256 measurement of enclave code. Changes if code changes. |
| **MRSIGNER** | SHA-256 of the key that signed the enclave. Identifies the developer. |
| **TCB** | Trusted Computing Base - the overall security posture of a platform |
| **Enclave** | A hardware-protected memory region that even the OS can't access |
| **Attestation** | Cryptographic proof of what code is running inside an enclave |
| **Bond** | Financial deposit that can be slashed if an agent misbehaves |
| **Escrow** | Temporary fund lock during a high-risk operation |
| **Slashing** | Permanently removing funds from a bond as punishment |
| **Cooldown** | Waiting period before escrowed funds can be released |
| **OPA** | Open Policy Agent - the policy engine that makes authorization decisions |
| **Poseidon Hash** | A ZK-friendly hash function (efficient inside circuits) |
| **Nullifier** | A unique value that prevents double-use of a ZK credential |
| **Trusted Setup** | One-time ceremony to generate proving/verification keys for a circuit |
| **Witness** | The full set of inputs (private + public) that satisfies a ZK circuit |
| **Verification Key** | Public key used to verify a ZK proof. Generated during trusted setup. |
| **FMSPC** | Intel platform identifier used to look up TCB information |
| **ISV SVN** | Independent Software Vendor Security Version Number - tracks enclave security patches |
| **DAT_CREDIT** | The platform's internal currency unit for bonds and escrow |

---

*Last Updated: February 6, 2026*
