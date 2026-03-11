# Quantum-Era Cybersecurity Roadmap for DAT

**Version:** 1.0.0 | **Date:** February 2026 | **Status:** Planning

---

## Table of Contents

1. [Non-Technical Overview](#non-technical-overview)
2. [Technical Overview](#technical-overview)
3. [Current Cryptographic Inventory](#current-cryptographic-inventory)
4. [Quantum Threat Analysis](#quantum-threat-analysis)
5. [Phase 1 — Immediate Fixes (Pre-Quantum)](#phase-1--immediate-fixes-pre-quantum)
6. [Phase 2 — Hybrid Post-Quantum](#phase-2--hybrid-post-quantum)
7. [Phase 3 — Full Post-Quantum Migration](#phase-3--full-post-quantum-migration)
8. [Implementation Plan for Phase 3](#implementation-plan-for-phase-3)
9. [Risk Assessment & Timeline](#risk-assessment--timeline)
10. [Glossary](#glossary)

---

## Non-Technical Overview

### What Is Quantum Computing?

Regular computers store information as bits — tiny switches that are either **0** or **1**. Quantum computers use "qubits" that can be **both 0 and 1 at the same time** (called superposition). This lets them try millions of possibilities simultaneously instead of one at a time.

Think of it like this: if you needed to find one specific book in a library of 1 million books, a regular computer would check each book one by one. A quantum computer could check thousands of books at once.

### Why Should DAT Care?

DAT's entire trust system relies on **digital locks and keys** (cryptography). Every agent has a unique identity (DID) protected by a mathematical lock that's practically impossible for today's computers to break. These locks protect:

- **Agent identities** — proving an agent is who it claims to be
- **Trust scores** — ensuring no one can fake a good reputation
- **Credentials** — certificates that verify an agent's capabilities
- **User accounts** — passwords, two-factor authentication, sessions

**The problem:** Quantum computers can pick these specific types of locks almost instantly. The mathematical puzzles that take today's computers billions of years to solve would take a quantum computer minutes or hours.

### The "Harvest Now, Decrypt Later" Threat

Here's the scary part: bad actors can **record encrypted data today** and store it. When quantum computers become available (estimated 10-20 years), they can go back and **decrypt everything they saved**. This means sensitive data transmitted today could be exposed in the future.

For DAT, this means:
- Agent DIDs published today could be impersonated in the future
- Verifiable credentials issued today could be forged
- Any intercepted API communications could be decoded

### What's the Solution?

New types of mathematical locks have been designed that **even quantum computers can't break**. These are called **post-quantum** algorithms. The U.S. National Institute of Standards and Technology (NIST) finalized these new standards in 2024:

| Standard | What It Replaces | Analogy |
|---|---|---|
| **ML-KEM (Kyber)** | Key exchange | A new way to securely pass secret notes |
| **ML-DSA (Dilithium)** | Digital signatures | A new type of unforgeable wax seal |
| **SLH-DSA (SPHINCS+)** | Digital signatures | An alternative unforgeable seal using a different method |

### DAT's Three-Phase Plan

| Phase | What Happens | When | Impact on Users |
|---|---|---|---|
| **Phase 1** | Fix existing weak spots (not quantum-related, just good hygiene) | Now | No user impact — backend improvements |
| **Phase 2** | Add quantum-proof locks alongside existing ones | 6-12 months | Agents get stronger protection automatically |
| **Phase 3** | Replace all old locks with quantum-proof ones | 12-24 months | Existing agents re-issued with new credentials |

**The bottom line:** DAT is planning ahead to ensure that agent trust remains unbreakable — even when quantum computers arrive.

---

## Technical Overview

### Current State

DAT's cryptographic foundation is built on **Ed25519 elliptic curve cryptography** (via `@noble/ed25519`). Every DID, every verifiable credential, and every signature in the platform depends on the computational hardness of the Elliptic Curve Discrete Logarithm Problem (ECDLP).

**Quantum Impact:** Shor's algorithm solves ECDLP in polynomial time on a sufficiently powerful quantum computer, completely breaking Ed25519. A quantum computer with ~2,330 logical qubits could break a 256-bit elliptic curve key.

### NIST Post-Quantum Standards (Finalized 2024)

| FIPS Standard | Algorithm | Type | Based On | Key Size | Signature Size |
|---|---|---|---|---|---|
| FIPS 203 | ML-KEM (Kyber) | Key Encapsulation | Module Lattices | 1,568 bytes (Kyber-768) | N/A |
| FIPS 204 | ML-DSA (Dilithium) | Digital Signature | Module Lattices | 2,592 bytes (Dilithium3) | 3,293 bytes |
| FIPS 205 | SLH-DSA (SPHINCS+) | Digital Signature | Hash-based | 64 bytes (SPHINCS+-256s) | 29,792 bytes |

### Key Trade-offs for DAT

| Consideration | Ed25519 (Current) | Dilithium3 (Proposed) | SPHINCS+-256s (Alternative) |
|---|---|---|---|
| Public key size | 32 bytes | 1,952 bytes | 64 bytes |
| Signature size | 64 bytes | 3,293 bytes | 29,792 bytes |
| Sign speed | ~68,000/sec | ~5,000/sec | ~200/sec |
| Verify speed | ~27,000/sec | ~28,000/sec | ~6,000/sec |
| Quantum-safe | No | Yes | Yes |
| Maturity | 15+ years | Finalized 2024 | Finalized 2024 |
| Trust assumption | ECDLP hardness | Lattice hardness | Hash function security |

**Recommendation:** **Dilithium (ML-DSA)** for DAT because:
- Verification speed is comparable to Ed25519 (critical for trust verification at scale)
- Key/signature sizes are large but manageable for a platform (not constrained like IoT)
- Lattice-based math is well-studied and trusted by the cryptographic community
- SPHINCS+ is a fallback if lattice math is ever broken (different trust assumption)

---

## Current Cryptographic Inventory

### Quantum-Vulnerable Components

| Component | Algorithm | Library | File | Risk Level |
|---|---|---|---|---|
| DID key pairs | Ed25519 | @noble/ed25519 | `src/shared/crypto/src/index.ts` | **CRITICAL** |
| Message signing | Ed25519 + SHA-256 | @noble/ed25519, @noble/hashes | `src/shared/crypto/src/index.ts` | **CRITICAL** |
| Signature verification | Ed25519 + SHA-256 | @noble/ed25519, @noble/hashes | `src/shared/crypto/src/index.ts` | **CRITICAL** |
| TOTP authentication | HMAC-SHA1 | Node.js crypto | `identity/src/routes/twoFactor.ts` | **HIGH** |
| API key hashing | SHA-256 | @noble/hashes | `src/shared/crypto/src/index.ts` | **MEDIUM** |
| Password hashing | PBKDF2-SHA512 | Node.js crypto | `identity/src/routes/auth.ts` | **MEDIUM** |
| Credential encryption | AES-256-GCM | Node.js crypto | `agent-registry/src/routes/credentials.ts` | **MEDIUM** |
| Cookie signing | HMAC-SHA256 | cookie-parser | `identity/src/index.ts` | **MEDIUM** |
| TLS/HTTPS | ECDSA P-256 (Cloudflare) | Cloudflare managed | Infrastructure | **MEDIUM** |

### Already Quantum-Resistant (Symmetric Crypto)

| Component | Algorithm | Quantum Impact | Notes |
|---|---|---|---|
| AES-256-GCM encryption | 256-bit symmetric | Effective strength reduced to 128-bit by Grover's | Still secure — 128-bit is sufficient |
| PBKDF2-SHA512 passwords | Hash-based | Grover's speeds up brute-force by √n | Still secure with high iteration count (600K) |
| Random number generation | Node.js CSPRNG | Not affected | Quantum-safe by nature |

### Pre-Quantum Bugs Found During Audit

| Issue | Location | Severity | Fix |
|---|---|---|---|
| TOTP uses HMAC-SHA1 | `twoFactor.ts:101` | High | Upgrade to HMAC-SHA256 |
| Credential KDF uses `padEnd().slice()` | `credentials.ts:63` | High | Replace with HKDF or PBKDF2 |
| TOTP secret only 160-bit | `twoFactor.ts:40` | Medium | Increase to 256-bit |

---

## Quantum Threat Analysis

### Non-Technical Explanation

Imagine your house has a lock that works by solving a giant jigsaw puzzle. It takes a regular person 1 billion years to solve the puzzle and unlock your door. But someone invents a machine that can try all puzzle pieces simultaneously — now it takes 5 minutes.

That's what quantum computing does to DAT's current locks (Ed25519). The math puzzle protecting every agent's identity becomes trivially solvable.

**What could an attacker do?**
- **Impersonate any agent** — create fake messages that appear to come from trusted agents
- **Forge credentials** — issue fake verifiable credentials with perfect-looking signatures
- **Manipulate trust scores** — submit fraudulent verification events signed with stolen keys
- **Break the entire trust chain** — if the platform's own signing key is compromised, every credential becomes untrusted

### Technical Threat Model

| Attack Vector | Quantum Algorithm | Qubits Required | Timeline Estimate |
|---|---|---|---|
| Break Ed25519 private key from public key | Shor's (ECDLP) | ~2,330 logical | 2035-2045 |
| Break RSA-2048 (if used) | Shor's (factoring) | ~4,096 logical | 2035-2045 |
| Break AES-256 | Grover's (search) | Reduces to AES-128 equivalent | Still secure |
| Break SHA-256 | Grover's (preimage) | Reduces to 128-bit security | Still secure |
| Break PBKDF2 | Grover's (brute-force) | √n speedup on password search | Still secure with 600K iterations |

### DAT-Specific Attack Scenarios

**Scenario 1: Agent Identity Theft**
```
1. Attacker records agent's public key from DID document (publicly available)
2. Years later, uses quantum computer to derive private key
3. Signs malicious messages as the agent
4. Reports fake reputation events, issues fake credentials
5. Trust system compromised for that agent
```

**Scenario 2: Credential Forgery**
```
1. Attacker captures any valid credential (publicly verifiable)
2. Derives the issuer's private key via quantum attack
3. Issues unlimited fake credentials
4. Agents with forged credentials gain unearned trust
5. Platform integrity destroyed
```

**Scenario 3: Harvest Now, Decrypt Later**
```
1. Nation-state actor records all TLS-encrypted traffic today
2. Stores petabytes of encrypted API calls, credential exchanges
3. In 2040, decrypts everything with quantum computer
4. Obtains all historical agent keys, credentials, user data
5. Complete retroactive compromise
```

---

## Phase 1 — Immediate Fixes (Pre-Quantum)

**Timeline:** Now (1-2 weeks)
**Goal:** Fix existing cryptographic weaknesses that aren't quantum-related but are poor security hygiene.

### Non-Technical Explanation
Before upgrading to quantum-proof locks, we need to fix the existing locks that have known weaknesses today. It's like fixing a broken window before installing a better alarm system.

### Technical Changes

#### 1.1 Upgrade TOTP from HMAC-SHA1 to HMAC-SHA256

**Why:** SHA-1 has known collision vulnerabilities. RFC 6238 recommends SHA-256 or SHA-512.

**File:** `src/services/identity/src/routes/twoFactor.ts`

**Current (line 101):**
```typescript
const hmac = crypto.createHmac('sha1', secret);
```

**Target:**
```typescript
const hmac = crypto.createHmac('sha256', secret);
```

**Impact:** Existing TOTP secrets remain valid (only the HMAC algorithm changes). Users may need to re-scan their QR codes in authenticator apps. Google Authenticator supports SHA-256.

#### 1.2 Fix Credential Encryption Key Derivation

**Why:** Using `padEnd().slice()` is not a proper key derivation function. It provides zero key stretching and is predictable.

**File:** `src/services/agent-registry/src/routes/credentials.ts`

**Current (line 63):**
```typescript
Buffer.from(encryptionKey.padEnd(32).slice(0, 32))
```

**Target:**
```typescript
// Use HKDF to derive a proper 256-bit key
const derivedKey = crypto.hkdfSync('sha256', encryptionKey, salt, 'dat-credential-encryption', 32);
```

**Impact:** Requires re-encryption of all existing credentials with new KDF. Migration script needed.

#### 1.3 Increase TOTP Secret Entropy

**Why:** 160-bit secrets (20 bytes) provide less margin. 256-bit (32 bytes) is recommended.

**File:** `src/services/identity/src/routes/twoFactor.ts`

**Current (line 40):**
```typescript
const secret = crypto.randomBytes(20);
```

**Target:**
```typescript
const secret = crypto.randomBytes(32);
```

**Impact:** Only affects new TOTP setups. Existing 2FA secrets remain valid.

---

## Phase 2 — Hybrid Post-Quantum

**Timeline:** 6-12 months
**Goal:** Add quantum-resistant algorithms alongside existing Ed25519, creating a dual-signature system. Old systems keep working; new agents get quantum protection.

### Non-Technical Explanation
Instead of replacing all locks at once (risky!), we add a second quantum-proof lock next to the existing one. Every door now has two locks — the old one that works with current keys, and a new one that's quantum-proof. If someone breaks the old lock with a quantum computer, the new lock still holds.

This is called **hybrid cryptography** — the industry best practice for transitioning to quantum-safe systems without breaking everything.

### Technical Changes

#### 2.1 Add Dilithium Key Pair Generation

**Library:** `crystals-kyber-js` or `liboqs-node` (NIST-approved implementations)

**File:** `src/shared/crypto/src/index.ts`

```typescript
// Hybrid key pair: Ed25519 + Dilithium3
interface HybridKeyPair {
  ed25519: {
    publicKey: Uint8Array;    // 32 bytes
    privateKey: Uint8Array;   // 64 bytes
  };
  dilithium: {
    publicKey: Uint8Array;    // 1,952 bytes
    privateKey: Uint8Array;   // 4,000 bytes
  };
}
```

#### 2.2 Update DID Documents

Add a second verification method to every DID document:

```json
{
  "@context": ["https://www.w3.org/ns/did/v1"],
  "id": "did:dat:mainnet:agent_abc123",
  "verificationMethod": [
    {
      "id": "did:dat:mainnet:agent_abc123#key-1",
      "type": "Ed25519VerificationKey2020",
      "publicKeyMultibase": "z6Mk..."
    },
    {
      "id": "did:dat:mainnet:agent_abc123#key-2",
      "type": "Dilithium3VerificationKey2024",
      "publicKeyMultibase": "z2Dm..."
    }
  ]
}
```

#### 2.3 Dual Signatures on Credentials

Every verifiable credential gets signed twice:

```json
{
  "proof": [
    {
      "type": "Ed25519Signature2020",
      "verificationMethod": "did:dat:mainnet:agent_abc123#key-1",
      "proofValue": "z3abc..."
    },
    {
      "type": "Dilithium3Signature2024",
      "verificationMethod": "did:dat:mainnet:agent_abc123#key-2",
      "proofValue": "z5def..."
    }
  ]
}
```

**Verification rule:** Credential is valid if **both** signatures verify. During transition, accept credentials with only Ed25519 signature (backward compatibility). After Phase 3, require Dilithium signature.

#### 2.4 Hybrid Key Exchange for API Communication

Add ML-KEM (Kyber) key encapsulation alongside X25519 for any direct agent-to-agent communication:

```
Client → Server: X25519_ephemeral_pub || Kyber768_ciphertext
Server → Client: X25519_shared_secret XOR Kyber768_shared_secret = final_key
```

This ensures forward secrecy even against quantum adversaries.

---

## Phase 3 — Full Post-Quantum Migration

**Timeline:** 12-24 months (after Phase 2 is stable)
**Goal:** Complete transition to post-quantum cryptography. Phase out Ed25519. All agents use Dilithium. All existing credentials re-issued.

### Non-Technical Explanation

This is the final step — removing the old, quantum-vulnerable locks entirely. Every agent gets new quantum-proof keys, and all old credentials are replaced with new ones signed by quantum-proof signatures.

Think of it like a city-wide lock replacement program:
1. **Announce the change** — tell all agents the old locks will stop working on a specific date
2. **Issue new keys** — generate new quantum-proof identity keys for every agent
3. **Replace credentials** — re-issue every certificate with new quantum-proof signatures
4. **Sunset the old system** — stop accepting the old lock type after the deadline

### Technical Changes

#### 3.1 Phase Out Ed25519 Key Generation

**What changes:**
- `generateKeyPair()` produces only Dilithium3 keys
- `generateAgentDID()` creates DID documents with only `Dilithium3VerificationKey2024`
- Ed25519 code kept but deprecated (used only for verifying legacy credentials)

**File changes:**
```
src/shared/crypto/src/index.ts
├── generateKeyPair()         → generates Dilithium3 only
├── generateKeyPairSync()     → generates Dilithium3 only
├── signMessage()             → signs with Dilithium3 only
├── signMessageSync()         → signs with Dilithium3 only
├── verifySignature()         → tries Dilithium3 first, falls back to Ed25519 for legacy
├── verifySignatureSync()     → tries Dilithium3 first, falls back to Ed25519 for legacy
├── generateAgentDID()        → Dilithium3 verification method only
├── generateOrganizationDID() → Dilithium3 verification method only
└── [deprecated] ed25519Legacy.ts → Ed25519 verification only (read-only)
```

#### 3.2 All New DIDs Use Dilithium Only

**New DID document structure:**
```json
{
  "@context": [
    "https://www.w3.org/ns/did/v1",
    "https://w3id.org/security/suites/dilithium-2024/v1"
  ],
  "id": "did:dat:mainnet:agent_xyz789",
  "verificationMethod": [
    {
      "id": "did:dat:mainnet:agent_xyz789#key-1",
      "type": "Dilithium3VerificationKey2024",
      "controller": "did:dat:mainnet:agent_xyz789",
      "publicKeyMultibase": "z2Dm..."
    }
  ],
  "authentication": ["did:dat:mainnet:agent_xyz789#key-1"],
  "assertionMethod": ["did:dat:mainnet:agent_xyz789#key-1"],
  "keyAgreement": [{
    "id": "did:dat:mainnet:agent_xyz789#key-2",
    "type": "Kyber768KeyAgreement2024",
    "controller": "did:dat:mainnet:agent_xyz789",
    "publicKeyMultibase": "z4Ky..."
  }]
}
```

**Storage considerations:**
| Property | Ed25519 (Current) | Dilithium3 (Phase 3) | Impact |
|---|---|---|---|
| Public key in DB | 32 bytes | 1,952 bytes | ~61x larger |
| Private key in DB | 64 bytes | 4,000 bytes | ~62x larger |
| Signature per credential | 64 bytes | 3,293 bytes | ~51x larger |
| DID document size | ~500 bytes | ~3,000 bytes | ~6x larger |

**Database impact for 2M agents:**
- Public keys: 32 bytes × 2M = 64 MB → 1,952 bytes × 2M = 3.9 GB
- Needs PostgreSQL column type change from `text` to `text` (base64/multibase encoded, already text)
- Index size increases proportionally

#### 3.3 Credential Re-Issuance Program

This is the most complex part of Phase 3. Every existing verifiable credential must be re-signed with Dilithium because Ed25519 signatures will eventually be forgeable.

**Re-issuance workflow:**

```
┌─────────────────────────────────────────────────────────────┐
│                 CREDENTIAL RE-ISSUANCE FLOW                  │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  1. Platform announces migration window                      │
│     └─ Email notification to all org admins                  │
│     └─ Dashboard banner: "Quantum security upgrade"          │
│     └─ API deprecation notice for Ed25519-only endpoints     │
│                                                              │
│  2. Automated key rotation (per agent)                       │
│     ├─ Generate new Dilithium3 key pair                      │
│     ├─ Update DID document (remove Ed25519, add Dilithium)   │
│     ├─ Store new private key (encrypted with AES-256-GCM)    │
│     └─ Publish updated DID document                          │
│                                                              │
│  3. Credential re-signing (per credential)                   │
│     ├─ Load existing credential data (claims unchanged)      │
│     ├─ Remove old Ed25519 proof                              │
│     ├─ Generate new Dilithium3 proof                         │
│     ├─ Update issuanceDate to migration date                 │
│     ├─ Add migrationNote: "Re-issued for PQ migration"       │
│     └─ Store new credential, archive old one                 │
│                                                              │
│  4. Verification update                                      │
│     ├─ Verifier service accepts Dilithium3 signatures        │
│     ├─ Legacy Ed25519 accepted during grace period           │
│     └─ After grace period: Ed25519-only = REJECTED           │
│                                                              │
│  5. Grace period expires                                     │
│     ├─ Ed25519 verification disabled                         │
│     ├─ All un-migrated agents marked "suspended"             │
│     └─ Dashboard shows migration status per agent            │
│                                                              │
└─────────────────────────────────────────────────────────────┘
```

---

## Implementation Plan for Phase 3

### Step 3.1: Post-Quantum Crypto Library Integration

**Duration:** 1-2 weeks

| Task | Details |
|---|---|
| Evaluate PQ libraries | `liboqs-node` (C bindings, fastest), `crystals-dilithium` (pure JS), `pqcrypto` |
| Install chosen library | Add to `src/shared/crypto/package.json` |
| Create PQ wrapper | `src/shared/crypto/src/pq.ts` — thin wrapper over Dilithium3 API |
| Unit tests | Key generation, signing, verification, serialization round-trip |
| Benchmark | Compare signing/verification speed vs Ed25519 on ARM64 (Hetzner VPS) |

**File: `src/shared/crypto/src/pq.ts`** (new)
```typescript
// Post-quantum cryptography wrapper
export interface PQKeyPair {
  publicKey: Uint8Array;    // 1,952 bytes (Dilithium3)
  privateKey: Uint8Array;   // 4,000 bytes (Dilithium3)
  algorithm: 'dilithium3';
}

export function generatePQKeyPair(): PQKeyPair;
export function pqSign(message: Uint8Array, privateKey: Uint8Array): Uint8Array;
export function pqVerify(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean;
export function pqKeyToMultibase(publicKey: Uint8Array): string;
export function multibaseToPQKey(multibase: string): Uint8Array;
```

### Step 3.2: Database Schema Migration

**Duration:** 1 week

| Task | Details |
|---|---|
| Add `pqPublicKey` column | Agents table — stores Dilithium3 public key (multibase encoded) |
| Add `pqPrivateKeyEncrypted` column | Agents table — stores encrypted Dilithium3 private key |
| Add `keyAlgorithm` column | Agents table — `'ed25519'`, `'dilithium3'`, `'hybrid'` |
| Add `pqMigrationStatus` column | Agents table — `'pending'`, `'migrated'`, `'legacy'` |
| Add `credentialVersion` column | Credentials table — tracks re-issuance |
| Create `credential_archive` table | Stores old Ed25519-signed credentials for audit trail |
| Prisma migration | `npx prisma migrate dev --name add-pq-fields` |

**Schema additions:**
```prisma
model Agent {
  // ... existing fields ...
  pqPublicKey            String?   // Dilithium3 public key (multibase)
  pqPrivateKeyEncrypted  String?   // Encrypted Dilithium3 private key
  keyAlgorithm           String    @default("ed25519")  // ed25519 | dilithium3 | hybrid
  pqMigrationStatus      String    @default("pending")  // pending | migrated | legacy
}

model VerifiableCredential {
  // ... existing fields ...
  credentialVersion      Int       @default(1)
  pqProof               Json?      // Dilithium3 proof object
  migratedAt            DateTime?
  migrationNote         String?
}

model CredentialArchive {
  id                    String    @id @default(uuid())
  originalCredentialId  String
  originalProof         Json      // Ed25519 proof (archived)
  archivedAt           DateTime   @default(now())
  reason               String     @default("pq_migration")
}
```

### Step 3.3: Update Crypto Module

**Duration:** 2 weeks

| Task | Details |
|---|---|
| Modify `generateKeyPair()` | Return Dilithium3 keys by default, Ed25519 via `{ legacy: true }` option |
| Modify `signMessage()` | Use Dilithium3 by default, detect key type automatically |
| Modify `verifySignature()` | Try Dilithium3 first, fall back to Ed25519 for legacy credentials |
| Update `generateAgentDID()` | DID documents use `Dilithium3VerificationKey2024` |
| Update `generateOrganizationDID()` | Same as agent DID |
| Move Ed25519 code | Isolate in `src/shared/crypto/src/legacy/ed25519.ts` |
| Update multibase encoding | Support Dilithium3 key prefix (new multicodec value) |

**Files modified:**
```
src/shared/crypto/src/index.ts          — Main crypto functions updated
src/shared/crypto/src/pq.ts             — New: Dilithium3 wrapper
src/shared/crypto/src/legacy/ed25519.ts — New: Legacy Ed25519 (verification only)
src/shared/crypto/src/types.ts          — New: Shared types for PQ + legacy
```

### Step 3.4: Update Agent Registry Service

**Duration:** 1-2 weeks

| Task | Details |
|---|---|
| Agent registration | Generate Dilithium3 keys for new agents |
| DID resolution | Return Dilithium3 verification method in DID document |
| Key rotation endpoint | `POST /api/v1/agents/:did/rotate-keys` — generates new PQ keys |
| Migration endpoint | `POST /api/v1/agents/:did/migrate-pq` — migrates single agent |
| Bulk migration endpoint | `POST /api/v1/admin/migrate-pq-batch` — migrates agents in batches |

**Files modified:**
```
src/services/agent-registry/src/routes/agents.ts       — Registration uses PQ keys
src/services/agent-registry/src/routes/did.ts           — DID resolution returns PQ keys
src/services/agent-registry/src/routes/credentials.ts   — Re-signs credentials with PQ
src/services/agent-registry/src/services/migration.ts   — New: PQ migration logic
```

### Step 3.5: Credential Re-Issuance Engine

**Duration:** 2-3 weeks

This is the core of Phase 3 — a background service that systematically re-signs all existing credentials.

| Task | Details |
|---|---|
| Migration worker | Background job that processes agents in batches of 50 |
| Per-agent migration | Generate PQ keys → update DID → re-sign all credentials |
| Credential archival | Move old Ed25519 proofs to `credential_archive` table |
| Progress tracking | Redis key `pq:migration:progress` with counts |
| Dashboard UI | Migration progress bar on admin dashboard |
| Rollback capability | If migration fails mid-way, agent stays in `hybrid` state |
| Email notifications | Notify org admins when their agents are migrated |

**New file: `src/services/agent-registry/src/services/migration.ts`**
```typescript
export class PQMigrationService {
  // Migrate a single agent to post-quantum keys
  async migrateAgent(agentDid: string): Promise<MigrationResult>;

  // Migrate all agents in batches
  async migrateBatch(batchSize: number): Promise<BatchResult>;

  // Re-sign a single credential with Dilithium3
  async reissueCredential(credentialId: string, pqPrivateKey: Uint8Array): Promise<Credential>;

  // Check migration status
  async getMigrationStatus(): Promise<MigrationStatus>;

  // Rollback a failed migration
  async rollbackAgent(agentDid: string): Promise<void>;
}

interface MigrationStatus {
  totalAgents: number;
  migrated: number;
  pending: number;
  failed: number;
  totalCredentials: number;
  credentialsMigrated: number;
  estimatedTimeRemaining: string;
}
```

**Migration batch processing:**
```
For each batch of 50 agents:
  1. Begin database transaction
  2. For each agent:
     a. Generate Dilithium3 key pair
     b. Encrypt private key with AES-256-GCM
     c. Update agent record (pqPublicKey, pqPrivateKeyEncrypted, keyAlgorithm='dilithium3')
     d. Update DID document in database
     e. For each credential of this agent:
        i.   Load credential data
        ii.  Archive old Ed25519 proof
        iii. Sign with new Dilithium3 key
        iv.  Update credential record
        v.   Increment credentialVersion
     f. Set pqMigrationStatus = 'migrated'
  3. Commit transaction
  4. Update Redis progress counter
  5. Log batch completion
  6. Sleep 100ms (prevent overwhelming the database)
```

### Step 3.6: Update Verifier Service

**Duration:** 1 week

| Task | Details |
|---|---|
| Dilithium3 verification | Accept and verify Dilithium3 signatures |
| Grace period logic | Accept Ed25519 during transition, log deprecation warning |
| Post-grace enforcement | Reject Ed25519-only credentials after deadline |
| Verification endpoint | Auto-detect signature type from proof object |

**Files modified:**
```
src/services/verifier/src/routes/verify.ts  — Add Dilithium3 verification
src/services/verifier/src/services/crypto.ts — PQ signature verification
```

### Step 3.7: Update Verification Flow

**Duration:** 1 week

| Task | Details |
|---|---|
| Binding service | Accept Dilithium3-signed binding proofs |
| Authorization service | Verify Dilithium3 signatures on authorization requests |
| Monitoring service | Log key algorithm type in events |
| Reputation service | No crypto changes needed (trusts verifier output) |

### Step 3.8: Dashboard & SDK Updates

**Duration:** 1 week

| Task | Details |
|---|---|
| Agent details modal | Show key algorithm (Ed25519/Dilithium3/Hybrid) |
| Migration status | Admin view showing per-agent migration progress |
| SDK update | `@datops/dat-sdk` generates PQ keys by default |
| API documentation | Update all crypto-related API docs |
| Migration banner | Dashboard notification during migration window |

### Step 3.9: Grace Period & Sunset

**Duration:** 3-6 months (after migration completes)

| Week | Action |
|---|---|
| Week 0 | Migration complete — all agents have PQ keys |
| Week 1-4 | Grace period — accept both Ed25519 and Dilithium3 |
| Week 4 | Warning: Ed25519 deprecation emails sent |
| Week 8 | Soft enforcement — Ed25519 accepted with warning header |
| Week 12 | Hard enforcement — Ed25519-only credentials rejected |
| Week 12+ | Legacy Ed25519 code can be removed from verifier |

### Step 3.10: Testing & Validation

| Test | Description |
|---|---|
| Unit tests | PQ key generation, signing, verification, serialization |
| Integration tests | Full agent registration → credential issuance → verification with PQ keys |
| Migration tests | Migrate 100 test agents, verify all credentials still valid |
| Performance tests | Benchmark Dilithium3 sign/verify on ARM64 VPS |
| Rollback tests | Simulate failed migration, verify rollback works |
| E2E tests | Update all 84 e2e tests to work with PQ keys |
| Backward compat | Verify legacy Ed25519 credentials still verify during grace period |

---

## Risk Assessment & Timeline

### Timeline Summary

```
Month 1-2:    Phase 1 — Fix TOTP SHA-1, credential KDF, secret entropy
Month 3-4:    Phase 2 — Add Dilithium alongside Ed25519 (hybrid)
Month 5-6:    Phase 2 — Testing, SDK update, documentation
Month 7-8:    Phase 3 — PQ library integration, schema migration
Month 9-10:   Phase 3 — Crypto module update, credential re-issuance engine
Month 11-12:  Phase 3 — Migration execution, verifier update, dashboard
Month 13-15:  Phase 3 — Grace period, monitoring, sunset Ed25519
```

### Risk Matrix

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Dilithium3 algorithm broken | Very Low | Critical | SPHINCS+ as fallback (different math) |
| Migration corrupts credentials | Low | High | Database transactions, rollback capability, archived proofs |
| Performance degradation | Medium | Medium | Benchmark on ARM64 before deploy, cache verification results |
| Key size impacts database | Medium | Low | PostgreSQL handles large text columns well, monitor disk usage |
| Library supply chain attack | Low | Critical | Pin versions, audit dependencies, use NIST reference implementations |
| User confusion during migration | Medium | Low | Clear dashboard UI, email notifications, documentation |
| Quantum computers arrive sooner than expected | Low | Critical | Phase 2 (hybrid) provides immediate protection |

### Quantum Computer Timeline (Industry Estimates)

| Milestone | Estimated Year | Source |
|---|---|---|
| 1,000 logical qubits | 2028-2030 | IBM, Google roadmaps |
| 4,000 logical qubits (break RSA-2048) | 2035-2040 | NIST estimates |
| 2,330 logical qubits (break Ed25519) | 2033-2040 | Academic consensus |
| NIST mandates PQ migration | 2035 | NIST PQC Project |
| "Harvest now, decrypt later" active today | Now | NSA, CISA advisories |

**Key insight:** Even though quantum computers that break Ed25519 are 10-15 years away, the "harvest now, decrypt later" threat means migration should begin now for any data with long-term value.

---

## Glossary

| Term | Non-Technical | Technical |
|---|---|---|
| **Quantum computer** | A new type of computer that can solve certain problems impossibly fast | A computing device exploiting quantum mechanical phenomena (superposition, entanglement) for computation |
| **Post-quantum (PQ)** | Security that works even against quantum computers | Cryptographic algorithms resistant to both classical and quantum attacks |
| **Ed25519** | The current "lock" used by DAT | Elliptic curve digital signature algorithm using Curve25519 |
| **Dilithium (ML-DSA)** | The new quantum-proof "lock" | Lattice-based digital signature scheme standardized as FIPS 204 |
| **SPHINCS+** | A backup quantum-proof "lock" using different math | Hash-based digital signature scheme standardized as FIPS 205 |
| **Kyber (ML-KEM)** | A quantum-proof way to share secrets | Lattice-based key encapsulation mechanism standardized as FIPS 203 |
| **Shor's algorithm** | The quantum method that breaks current locks | Quantum algorithm for integer factorization and discrete logarithms |
| **Grover's algorithm** | The quantum method that weakens (but doesn't break) other crypto | Quantum search algorithm providing quadratic speedup |
| **DID** | A unique digital identity for an agent | Decentralized Identifier — self-sovereign, globally unique, resolvable |
| **Verifiable credential** | A digital certificate proving something about an agent | W3C standard for tamper-evident, cryptographically verifiable claims |
| **Hybrid cryptography** | Using old and new locks together during transition | Running classical and PQ algorithms in parallel for defense-in-depth |
| **Key encapsulation** | A secure way to exchange secret keys | Mechanism for establishing shared secrets using public-key cryptography |
| **Multibase** | An encoding format for public keys | Self-describing base encoding with prefix indicating the encoding scheme |
| **NIST** | U.S. standards body that approves crypto algorithms | National Institute of Standards and Technology |
| **FIPS** | Government-approved security standards | Federal Information Processing Standards |
| **KDF** | A function that creates strong keys from passwords | Key Derivation Function — converts input material into cryptographic keys |
| **Grace period** | Time window where old and new locks both work | Transition period during which both legacy and PQ signatures are accepted |

---

## References

- [NIST Post-Quantum Cryptography Standards (FIPS 203, 204, 205)](https://csrc.nist.gov/projects/post-quantum-cryptography)
- [CISA Post-Quantum Cryptography Initiative](https://www.cisa.gov/quantum)
- [NSA Cybersecurity Advisory: Quantum-Resistant Algorithms](https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSA_CNSA_2.0_ALGORITHMS_.PDF)
- [W3C DID Core Specification](https://www.w3.org/TR/did-core/)
- [W3C Verifiable Credentials Data Model](https://www.w3.org/TR/vc-data-model-2.0/)
- [RFC 8032 — Edwards-Curve Digital Signature Algorithm (EdDSA)](https://datatracker.ietf.org/doc/html/rfc8032)
- [CRYSTALS-Dilithium Algorithm Specifications](https://pq-crystals.org/dilithium/)
- [CRYSTALS-Kyber Algorithm Specifications](https://pq-crystals.org/kyber/)
