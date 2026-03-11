# DID Method Specification: `did:dat`

**Version:** 1.1.0
**Status:** Implementer's Draft
**Date:** 2026-02-14
**Authors:** DatOps, Inc.
**Latest version:** https://github.com/your-org/dat-platform/blob/main/docs/did-method-dat-spec.md

---

## Abstract

The `did:dat` DID method provides decentralized identifiers for AI agents, organizations, humans, and verifier nodes within the DAT (Decentralized Agent Trust) platform. This method specification defines the syntax, CRUD operations, security model, and privacy considerations for `did:dat` identifiers in conformance with the [W3C DID Core Specification](https://www.w3.org/TR/did-core/).

The `did:dat` method is purpose-built for AI agent identity infrastructure, enabling cryptographically verifiable, self-sovereign identity for autonomous software agents operating across trust boundaries.

---

## 1. Introduction

### 1.1 Purpose

As AI agents increasingly operate autonomously across organizational boundaries, there is a critical need for a standardized identity system that provides:

- **Cryptographic verification** of agent identity in every interaction
- **Trust scoring** tied to verifiable, persistent identities
- **Interoperability** with W3C standards for decentralized identity
- **Auditability** through immutable identity records

The `did:dat` method addresses these needs by combining W3C DID standards with AI-agent-specific metadata extensions.

### 1.2 Conformance

This specification conforms to the requirements of the [W3C DID Core Specification v1.0](https://www.w3.org/TR/did-core/). All normative statements in this document use the keywords defined in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

### 1.3 Terminology

| Term | Definition |
|------|-----------|
| **DID** | Decentralized Identifier, a globally unique identifier that does not require a centralized registration authority |
| **DID Document** | A set of data describing the DID subject, including verification methods and service endpoints |
| **DID Subject** | The entity identified by a DID — an AI agent, organization, human, or verifier node |
| **DID Controller** | The entity authorized to make changes to a DID Document |
| **Verifier** | A node in the Decentralized Verifier Network (DVN) that participates in identity verification consensus |
| **Trust Score** | A composite metric (0-100) reflecting an agent's reliability, performance, compliance, and security history |

---

## 2. DID Method Name

The method name for this DID method is: **`dat`**

A DID that uses this method MUST begin with the prefix `did:dat:`. Per the DID Core specification, the method name MUST be lowercase.

---

## 3. Method-Specific Identifier

### 3.1 Syntax

The `did:dat` method-specific identifier is defined by the following ABNF:

```abnf
dat-did         = "did:dat:" network ":" type-prefix "_" identifier
network         = "mainnet" / "testnet" / "local"
type-prefix     = "agent" / "org" / "human" / "verifier"
identifier      = 8*64(ALPHA / DIGIT / "_" / "-")
```

### 3.2 Components

| Component | Description | Example |
|-----------|-------------|---------|
| `network` | The network namespace isolating identities | `mainnet`, `testnet`, `local` |
| `type-prefix` | The type of DID subject | `agent`, `org`, `human`, `verifier` |
| `identifier` | A unique identifier for the subject | `a1b2c3d4e5f6g7h8` |

### 3.3 DID Types

| Type | Format | Description | Example |
|------|--------|-------------|---------|
| Agent | `did:dat:{net}:agent_{id}` | Autonomous AI agent | `did:dat:mainnet:agent_a1b2c3d4e5f6g7h8` |
| Organization | `did:dat:{net}:org_{slug}_{id}` | Company or entity that operates agents | `did:dat:mainnet:org_datops_d7fe3f07` |
| Human | `did:dat:{net}:human_{id}` | Human user (supervised interactions) | `did:dat:mainnet:human_a1b2c3d4e5f6g7h8` |
| Verifier | `did:dat:{net}:verifier_{id}` | DVN verifier node | `did:dat:mainnet:verifier_a1b2c3d4e5f6g7h8` |

### 3.4 Network Isolation

DIDs on different networks are completely independent. A DID on `testnet` has no relationship to a DID with the same identifier on `mainnet`. This enables safe testing and development without risk to production identities.

- **`mainnet`** — Production network. DIDs are permanent and publicly resolvable.
- **`testnet`** — Testing network. DIDs may be periodically purged.
- **`local`** — Local development. DIDs exist only on the local instance.

---

## 4. DID Document

### 4.1 Structure

Every `did:dat` DID Document conforms to the W3C DID Core specification and includes the following properties:

```json
{
  "@context": [
    "https://www.w3.org/ns/did/v1",
    "https://dat.io/ns/v1"
  ],
  "id": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8",
  "controller": "did:dat:mainnet:org_datops_d7fe3f07",
  "verificationMethod": [
    {
      "id": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#primary",
      "type": "Ed25519VerificationKey2020",
      "controller": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8",
      "publicKeyMultibase": "z6Mkf..."
    }
  ],
  "authentication": [
    "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#primary"
  ],
  "assertionMethod": [
    "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#primary"
  ],
  "service": [
    {
      "id": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#agent-card",
      "type": "AgentCard",
      "serviceEndpoint": "https://api.datops.ai/agents/a1b2c3d4e5f6g7h8/card"
    }
  ],
  "datMetadata": {
    "version": "1.0.0",
    "created": "2026-02-10T12:00:00.000Z",
    "updated": "2026-02-10T12:00:00.000Z",
    "agentType": "autonomous",
    "runtimeEnvironment": "cloud"
  }
}
```

### 4.2 Required Properties

| Property | Type | Description |
|----------|------|-------------|
| `@context` | string[] | MUST include `https://www.w3.org/ns/did/v1`. MAY include `https://dat.io/ns/v1` for DAT extensions. |
| `id` | string | The DID itself. MUST match the `did:dat` syntax defined in Section 3. |
| `controller` | string or string[] | The DID(s) authorized to make changes. For agents, this is typically the organization's DID. Self-controlled DIDs set `controller` to their own DID. |
| `verificationMethod` | VerificationMethod[] | At least one verification method MUST be present. |
| `authentication` | string[] | References to verification methods for authentication. MUST contain at least one entry. |
| `assertionMethod` | string[] | References to verification methods for making assertions. |

### 4.3 Optional Properties

| Property | Type | Description |
|----------|------|-------------|
| `alsoKnownAs` | string[] | Alternative identifiers for the DID subject (e.g., ERC-8004 NFT URIs, other DID method URIs). See [W3C DID Core §5.1.1](https://www.w3.org/TR/did-core/#also-known-as). |
| `capabilityInvocation` | string[] | References to verification methods for invoking capabilities |
| `capabilityDelegation` | string[] | References to verification methods for delegating capabilities |
| `service` | DIDService[] | Service endpoints associated with the DID subject |
| `datMetadata` | DATMetadata | DAT-specific metadata extension (see Section 4.6) |

### 4.4 Verification Methods

The `did:dat` method supports the following verification method types:

| Type | Key Format | Description |
|------|-----------|-------------|
| `Ed25519VerificationKey2020` | `publicKeyMultibase` | Primary key type. Ed25519 public key encoded as multibase (base58btc with `z` prefix) using the `0xed01` multicodec prefix. |

Each verification method has a unique fragment identifier (e.g., `#primary`) and specifies its own `controller`.

### 4.5 Service Endpoints

The following service types are defined for `did:dat`:

| Service Type | Description | Applicable To |
|-------------|-------------|---------------|
| `AgentCard` | Agent capability card endpoint | agent |
| `VerifierEndpoint` | DVN verifier service endpoint | verifier |

Implementers MAY define additional service types as needed.

### 4.6 DAT Metadata Extension

The `datMetadata` property is a DAT-specific extension that provides agent lifecycle metadata:

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `version` | string | Yes | DID Document schema version (currently `1.0.0`) |
| `created` | string (ISO 8601) | Yes | Timestamp when the DID was created |
| `updated` | string (ISO 8601) | Yes | Timestamp of the last DID Document update |
| `deactivated` | boolean | No | `true` if the DID has been deactivated |
| `deactivatedAt` | string (ISO 8601) | No | Timestamp when the DID was deactivated |
| `agentType` | string | Yes | `autonomous`, `assisted`, or `supervised` |
| `runtimeEnvironment` | string | Yes | `cloud`, `edge`, `local`, or `hybrid` |
| `frameworkId` | string | No | Identifier of the agent framework (e.g., `langchain`, `autogen`) |

---

## 5. Operations

### 5.1 Create

A new `did:dat` DID is created through the DAT Platform API.

**Endpoint:** `POST /api/v1/agents` (for agent DIDs)

**Process:**

1. The client submits agent registration data (name, capabilities, endpoints, organization DID).
2. The server generates a new Ed25519 key pair using `@noble/ed25519`.
3. A unique identifier is generated (UUID-derived, 16 hex characters for agents, 8 for organizations).
4. The DID string is constructed: `did:dat:{network}:{type}_{identifier}`.
5. A DID Document is created with the public key in multibase format.
6. The DID Document is stored as JSONB in PostgreSQL.
7. The private key is returned to the client (displayed only once).
8. An API key is generated and associated with the DID.

**Key Generation:**

```
Private key: 32 bytes from CSPRNG
Public key:  Ed25519 point multiplication
Multibase:   'z' + base58btc(0xed01 || publicKey)
```

**Authorization:** Creating an agent DID requires a valid organization DID and API key.

**Result:** The DID and DID Document are immediately resolvable after creation.

### 5.2 Read (Resolve)

DID resolution returns the DID Document and associated metadata.

**Endpoint:** `GET /api/v1/did/{did}` (also available at `GET /api/v1/did/{did}/resolve`)

**Process:**

1. The DID is validated against the `did:dat` syntax rules.
2. The DID is parsed to extract network, type, and identifier.
3. The corresponding entity is looked up in PostgreSQL.
4. The stored DID Document is returned in W3C DID Resolution format.

**Response Format (DID Resolution):**

```json
{
  "@context": "https://w3id.org/did-resolution/v1",
  "didDocument": { ... },
  "didResolutionMetadata": {
    "contentType": "application/did+ld+json",
    "retrieved": "2026-02-10T12:00:00.000Z"
  },
  "didDocumentMetadata": {
    "created": "2026-02-10T12:00:00.000Z",
    "updated": "2026-02-10T12:00:00.000Z",
    "deactivated": false,
    "method": {
      "published": true
    }
  }
}
```

**Error Handling:**

Error responses use the W3C DID Resolution Result format with `didDocument: null` and the error code in `didResolutionMetadata.error`:

| Condition | HTTP Status | `didResolutionMetadata.error` |
|-----------|------------|-------------------------------|
| Invalid DID syntax | 400 | `invalidDid` |
| DID not found | 404 | `notFound` |
| Unsupported DID type | 501 | `methodNotSupported` |
| Internal error | 500 | `internalError` |

Error response example:
```json
{
  "@context": "https://w3id.org/did-resolution/v1",
  "didDocument": null,
  "didResolutionMetadata": {
    "error": "notFound",
    "contentType": "application/did+ld+json",
    "retrieved": "2026-02-14T12:00:00.000Z"
  },
  "didDocumentMetadata": {}
}
```

**Batch Resolution:** `POST /api/v1/did/batch-resolve` accepts up to 100 DIDs for efficient bulk resolution.

### 5.3 Update

DID Document updates modify the stored document and increment the `updated` timestamp.

**Endpoint:** `PUT /api/v1/did/{did}`

**Updatable Properties:**

| Property | Description |
|----------|-------------|
| `service` | Add, remove, or modify service endpoints |
| `controller` | Change the controlling DID(s) |

**Not Updatable** (requires key rotation):

| Property | Reason |
|----------|--------|
| `verificationMethod` | Keys are immutable; use key rotation instead |
| `id` | DIDs are permanent identifiers |
| `@context` | Managed by the system |

**Process:**

1. The caller is authenticated via API key.
2. The caller's identity is verified as the DID controller.
3. Deactivated DIDs reject updates with `410 Gone`.
4. The update payload is validated.
5. The DID Document is updated in PostgreSQL.
6. `datMetadata.updated` is set to the current timestamp.
7. A `did.updated` webhook event is emitted.

**Authorization:** Only the DID controller (the entity whose DID matches the `controller` field) may update the DID Document. This is enforced by API key authentication — the API key must belong to the agent or its controlling organization.

### 5.4 Deactivate

DID deactivation permanently marks a DID as inactive. Per the W3C specification, deactivation is irreversible.

**Endpoint:** `DELETE /api/v1/did/{did}`

**Process:**

1. The caller is authenticated via API key.
2. The caller's identity is verified as the DID controller.
3. Already-deactivated DIDs return `410 Gone`.
4. The DID Document's `datMetadata.deactivated` is set to `true`.
5. The `datMetadata.deactivatedAt` timestamp is recorded.
6. The agent's `enabled` flag is set to `false`.
7. All associated API keys are revoked.
8. A `did.deactivated` webhook event is emitted.

**Post-Deactivation Behavior:**

- The DID Document remains resolvable (W3C requirement).
- Resolution returns `deactivated: true` in `didDocumentMetadata`.
- Authentication attempts with the deactivated DID will fail.
- Update operations on the DID are rejected.
- The DID cannot be reactivated.

---

## 6. Security Considerations

### 6.1 Cryptographic Algorithms

| Purpose | Algorithm | Key Size |
|---------|-----------|----------|
| Identity key pair | Ed25519 | 256-bit private, 256-bit public |
| Request signing | Ed25519 with SHA-256 pre-hash | 512-bit signature |
| Key derivation (credentials) | HKDF-SHA-256 | 256-bit derived key |
| TOTP (2FA) | HMAC-SHA-256 | 256-bit secret |

Ed25519 was selected for its performance characteristics (fast signing/verification suitable for high-throughput API gateways), resistance to timing attacks, and compact key/signature sizes.

### 6.2 Key Management

- **Private keys** are generated using a cryptographically secure random number generator (CSPRNG).
- **Private keys** are returned to the client only once during DID creation and are not stored on the server in plaintext.
- **Optional encrypted storage:** If the client opts in, the private key may be stored encrypted using AES-256-GCM with a key derived via HKDF from the `CREDENTIAL_ENCRYPTION_KEY`.
- **Key rotation** is supported through the API key rotation endpoint. New Ed25519 key pairs can be generated while revoking previous keys.

### 6.3 Authentication and Authorization

- All mutating operations (Create, Update, Deactivate) require API key authentication.
- API keys are hashed with SHA-256 before storage — plaintext keys are never stored.
- API keys support fine-grained scoping (16 scope categories).
- Controller authorization is enforced: only the DID controller can modify a DID Document.

### 6.4 Replay Protection

Signed messages include a timestamp and cryptographic nonce to prevent replay attacks:

```json
{
  "payload": "<base64-encoded>",
  "signature": "<hex-encoded Ed25519 signature>",
  "signerDid": "did:dat:mainnet:agent_...",
  "timestamp": 1707566400000,
  "nonce": "<hex-encoded random value>"
}
```

### 6.5 Data Integrity

- DID Documents are stored in PostgreSQL with ACID guarantees.
- All modifications are transactional.
- Webhook events provide an audit trail for all DID lifecycle operations.

### 6.6 Network Security

- All API communication is encrypted via TLS 1.3.
- Rate limiting is enforced at the nginx and application layers.
- WAF rules (Cloudflare) protect against common web attacks.
- Fail2ban monitors for brute-force attempts.

---

## 7. Privacy Considerations

### 7.1 Correlation Risk

`did:dat` DIDs are persistent identifiers. An entity that observes the same DID across multiple interactions can correlate those interactions. Mitigations:

- **Network isolation:** DIDs on `testnet` and `local` networks are not linked to `mainnet` identities.
- **Minimal disclosure:** DID resolution returns only the DID Document, not the agent's interaction history or trust score.
- **Controller indirection:** Agent DIDs list their organization as `controller`, which does not reveal the agent's internal architecture.

### 7.2 Data Minimization

- DID Documents contain only identity and service endpoint information.
- Trust scores, interaction history, and behavioral data are NOT stored in the DID Document.
- The `datMetadata` extension contains only type and lifecycle information, not behavioral data.

### 7.3 Right to Be Forgotten

DID deactivation marks the DID as inactive but does not delete the DID Document (per W3C requirements — deactivated DIDs must remain resolvable). Organizations requiring data deletion should contact the platform operator for GDPR-compliant data removal beyond the DID method scope.

### 7.4 Surveillance Considerations

- DID resolution does not require authentication, allowing anonymous verification.
- Resolution requests are not logged at the per-DID level by default.
- Bulk resolution is capped at 100 DIDs per request to prevent enumeration attacks.

---

## 8. Reference Implementation

### 8.1 Live Deployment

The `did:dat` method is deployed and publicly resolvable at:

| Endpoint | URL |
|----------|-----|
| DID Resolution | `https://www.datops.ai/api/v1/did/{did}` |
| DID Resolution (alias) | `https://www.datops.ai/api/v1/did/{did}/resolve` |
| DID Verification | `https://www.datops.ai/api/v1/did/{did}/verify` |
| Batch Resolution | `POST https://www.datops.ai/api/v1/did/batch-resolve` |

**Example resolution request:**
```bash
curl https://www.datops.ai/api/v1/did/did:dat:testnet:agent_a1b2c3d4e5f6g7h8
```

### 8.2 Source Code

The reference implementation is available in the DAT Platform repository:

| Component | Location |
|-----------|----------|
| DID Generation | `src/shared/crypto/src/index.ts` |
| DID Resolution | `src/services/agent-registry/src/routes/did.ts` |
| Agent Service | `src/services/agent-registry/src/services/agentService.ts` |
| Type Definitions | `src/shared/types/src/index.ts` |
| Conformance Tests | `tests/e2e/did-conformance.test.ts` |

**Repository:** [github.com/your-org/dat-platform](https://github.com/your-org/dat-platform)

### 8.3 Dependencies

| Library | Purpose | Version |
|---------|---------|---------|
| `@noble/ed25519` | Ed25519 key generation, signing, verification | ^2.x |
| `@noble/hashes` | SHA-256, SHA-512 hash functions | ^1.x |
| `uuid` | Unique identifier generation | ^11.x |
| `prisma` | Database ORM for DID Document storage | ^7.x |

---

## 9. Conformance

### 9.1 W3C DID Core Conformance

| Requirement | Section | Status | Notes |
|-------------|---------|--------|-------|
| DID Syntax | 3.1 | ✅ Conformant | ABNF grammar defined, 4 DID types, 3 networks |
| DID Document Properties | 4-5 | ✅ Conformant | All required + optional properties supported |
| `alsoKnownAs` | 5.1.1 | ✅ Conformant | Optional field for cross-platform identity links |
| DID Resolution | 7.1 | ✅ Conformant | Returns DID Resolution Result with `didDocument`, `didResolutionMetadata`, `didDocumentMetadata` |
| DID Resolution Errors | 7.1 | ✅ Conformant | Error responses use `{ didDocument: null, didResolutionMetadata: { error } }` format |
| DID URL Dereferencing | 7.2 | ⚠️ Partial | Fragment identifiers supported (`#primary`); query parameters not yet supported |
| Create Operation | 5.2.1 | ✅ Conformant | Agent, organization DID creation via API |
| Read Operation | 5.3.1 | ✅ Conformant | Full resolution with metadata |
| Update Operation | 5.3.2 | ✅ Conformant | Service endpoints, controller update |
| Deactivate Operation | 5.4 | ✅ Conformant | Irreversible deactivation per spec |
| JSON-LD Production | 6.3 | ✅ Conformant | `@context` includes W3C DID v1 namespace |
| `contentType` metadata | 7.1.2 | ✅ Conformant | Returns `application/did+ld+json` |
| Method Specification Requirements | 8 | ✅ Conformant | This document |

### 9.2 Conformance Test Results

The `did:dat` method has an automated conformance test suite (`tests/e2e/did-conformance.test.ts`) that validates:

- **DID Syntax** (8 tests): Validates ABNF grammar for all 4 DID types across all 3 networks, rejects malformed DIDs
- **DID Document Structure** (7 tests): Verifies required properties, `@context` includes W3C DID v1 URI, verification method structure, Ed25519 multibase encoding
- **DID Resolution** (6 tests): Validates resolution result format, `contentType`, `didDocumentMetadata`, deactivated DID handling, error response format
- **CRUD Operations** (6 tests): Create, resolve, update service endpoints, update controller, deactivate, post-deactivation resolution
- **Error Handling** (4 tests): Invalid DID format → `invalidDid`, not found → `notFound`, unsupported type → `methodNotSupported`, error response structure

Run the conformance tests:
```bash
npx vitest run tests/e2e/did-conformance.test.ts
```

### 9.3 Interoperability

The `did:dat` method is designed for interoperability with:

| Standard/Protocol | Integration | Status |
|-------------------|-------------|--------|
| **ERC-8004** (Ethereum Agent Identity) | Bridge service maps `did:dat` to ERC-8004 NFT identity. Trust scores published to Ethereum reputation registry. `alsoKnownAs` field links DID to NFT URI. | Planned (Move 1) |
| **x402** (Machine Payments) | Trust-gated payment terms derived from `did:dat` trust scores via TaaS API. | Planned (Move 2) |
| **W3C Verifiable Credentials** | Agents can receive and present VCs tied to their `did:dat` identity. ZK-SNARK proofs (Groth16) support selective disclosure. | Implemented |
| **TaaS (Trust as a Service)** | External platforms query `did:dat` trust scores via public API (`/api/v1/public/trust/`). | Implemented |

### 9.4 Related Specifications

- [W3C DID Core v1.0](https://www.w3.org/TR/did-core/)
- [W3C DID Specification Registries](https://www.w3.org/TR/did-spec-registries/)
- [W3C DID Extensions](https://github.com/w3c/did-extensions/)
- [W3C Verifiable Credentials Data Model 2.0](https://www.w3.org/TR/vc-data-model-2.0/)
- [Ed25519 Verification Key 2020](https://w3c-ccg.github.io/lds-ed25519-2020/)
- [Multibase Data Format](https://www.w3.org/TR/controller-document/#multibase)
- [ERC-8004: AI Agent Identity Standard](https://eips.ethereum.org/EIPS/eip-8004)

---

## 10. Registration

This DID method is submitted for registration in the [W3C DID Specification Registries](https://www.w3.org/TR/did-spec-registries/) via a pull request to [w3c/did-extensions](https://github.com/w3c/did-extensions/).

| Property | Value |
|----------|-------|
| Method Name | `dat` |
| Status | Implementer's Draft |
| Verifiable Data Registry | DAT Network (PostgreSQL + optional Ethereum via ERC-8004 bridge) |
| Specification | This document |
| Contact | https://datops.ai |
| Repository | https://github.com/your-org/dat-platform |

---

## Appendix A: Complete DID Document Examples

### A.1 Agent DID Document

```json
{
  "@context": [
    "https://www.w3.org/ns/did/v1",
    "https://dat.io/ns/v1"
  ],
  "id": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8",
  "controller": "did:dat:mainnet:org_datops_d7fe3f07",
  "verificationMethod": [
    {
      "id": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#primary",
      "type": "Ed25519VerificationKey2020",
      "controller": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8",
      "publicKeyMultibase": "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK"
    }
  ],
  "authentication": [
    "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#primary"
  ],
  "assertionMethod": [
    "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#primary"
  ],
  "service": [
    {
      "id": "did:dat:mainnet:agent_a1b2c3d4e5f6g7h8#agent-card",
      "type": "AgentCard",
      "serviceEndpoint": "https://api.datops.ai/agents/a1b2c3d4e5f6g7h8/card"
    }
  ],
  "datMetadata": {
    "version": "1.0.0",
    "created": "2026-02-10T12:00:00.000Z",
    "updated": "2026-02-10T12:00:00.000Z",
    "agentType": "autonomous",
    "runtimeEnvironment": "cloud",
    "frameworkId": "langchain"
  }
}
```

### A.2 Organization DID Document

```json
{
  "@context": [
    "https://www.w3.org/ns/did/v1",
    "https://dat.io/ns/v1"
  ],
  "id": "did:dat:mainnet:org_datops_d7fe3f07",
  "controller": "did:dat:mainnet:org_datops_d7fe3f07",
  "verificationMethod": [
    {
      "id": "did:dat:mainnet:org_datops_d7fe3f07#primary",
      "type": "Ed25519VerificationKey2020",
      "controller": "did:dat:mainnet:org_datops_d7fe3f07",
      "publicKeyMultibase": "z6MkpTHR8VNs5xhqTEmRj6Rn9AvqpZqKhN3cDrCuPF4Dkwp"
    }
  ],
  "authentication": [
    "did:dat:mainnet:org_datops_d7fe3f07#primary"
  ],
  "assertionMethod": [
    "did:dat:mainnet:org_datops_d7fe3f07#primary"
  ],
  "service": [],
  "datMetadata": {
    "version": "1.0.0",
    "created": "2026-02-10T10:00:00.000Z",
    "updated": "2026-02-10T10:00:00.000Z",
    "agentType": "autonomous",
    "runtimeEnvironment": "cloud"
  }
}
```

### A.3 Deactivated DID Document

```json
{
  "@context": [
    "https://www.w3.org/ns/did/v1",
    "https://dat.io/ns/v1"
  ],
  "id": "did:dat:mainnet:agent_deactivated01",
  "controller": "did:dat:mainnet:org_example_abc12345",
  "verificationMethod": [
    {
      "id": "did:dat:mainnet:agent_deactivated01#primary",
      "type": "Ed25519VerificationKey2020",
      "controller": "did:dat:mainnet:agent_deactivated01",
      "publicKeyMultibase": "z6MkrHKY2EC..."
    }
  ],
  "authentication": [
    "did:dat:mainnet:agent_deactivated01#primary"
  ],
  "assertionMethod": [
    "did:dat:mainnet:agent_deactivated01#primary"
  ],
  "service": [],
  "datMetadata": {
    "version": "1.0.0",
    "created": "2026-01-15T08:00:00.000Z",
    "updated": "2026-02-10T14:30:00.000Z",
    "deactivated": true,
    "deactivatedAt": "2026-02-10T14:30:00.000Z",
    "agentType": "autonomous",
    "runtimeEnvironment": "cloud"
  }
}
```

---

## Appendix B: DID Resolution Response Examples

### B.1 Successful Resolution

```json
{
  "@context": "https://w3id.org/did-resolution/v1",
  "didDocument": { "..." },
  "didResolutionMetadata": {
    "contentType": "application/did+ld+json",
    "retrieved": "2026-02-10T12:00:00.000Z"
  },
  "didDocumentMetadata": {
    "created": "2026-02-10T12:00:00.000Z",
    "updated": "2026-02-10T12:00:00.000Z",
    "deactivated": false,
    "method": {
      "published": true
    }
  }
}
```

### B.2 Deactivated DID Resolution

```json
{
  "@context": "https://w3id.org/did-resolution/v1",
  "didDocument": { "..." },
  "didResolutionMetadata": {
    "contentType": "application/did+ld+json",
    "retrieved": "2026-02-10T15:00:00.000Z"
  },
  "didDocumentMetadata": {
    "created": "2026-01-15T08:00:00.000Z",
    "updated": "2026-02-10T14:30:00.000Z",
    "deactivated": true,
    "method": {
      "published": true
    }
  }
}
```

### B.3 Resolution Error (Not Found)

```json
{
  "@context": "https://w3id.org/did-resolution/v1",
  "didDocument": null,
  "didResolutionMetadata": {
    "error": "notFound",
    "contentType": "application/did+ld+json",
    "retrieved": "2026-02-10T12:00:00.000Z"
  },
  "didDocumentMetadata": {}
}
```
