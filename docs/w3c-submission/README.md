# W3C DID Method Registry Submission

## Overview

This directory contains the files needed to register `did:dat` in the [W3C DID Specification Registries](https://www.w3.org/TR/did-spec-registries/) via the [w3c/did-extensions](https://github.com/w3c/did-extensions/) repository.

## Submission Process

### 1. Fork the Repository

```bash
gh repo fork w3c/did-extensions --clone
cd did-extensions
```

### 2. Add the Method Entry

Copy `dat.json` to the `methods/` directory:

```bash
cp /path/to/dat-platform/docs/w3c-submission/dat.json methods/dat.json
```

### 3. Submit the Pull Request

```bash
git checkout -b add-did-dat-method
git add methods/dat.json
git commit -m "Add did:dat method registration for DAT (Decentralized Agent Trust)"
git push origin add-did-dat-method
gh pr create \
  --title "Add did:dat method" \
  --body "## DID Method Registration: dat

**Method name:** dat
**Specification:** https://github.com/your-org/dat-platform/blob/main/docs/did-method-dat-spec.md
**Status:** Implementer's Draft
**Verifiable Data Registry:** DAT Network (PostgreSQL + optional Ethereum via ERC-8004 bridge)
**Contact:** DatOps, Inc. (https://datops.ai)

### Description

The \`did:dat\` method provides decentralized identifiers for AI agents, organizations, humans, and verifier nodes within the DAT (Decentralized Agent Trust) platform. It is purpose-built for AI agent identity infrastructure, enabling cryptographically verifiable, self-sovereign identity for autonomous software agents.

### Key Features

- 4 DID types: agent, organization, human, verifier
- 3 networks: mainnet, testnet, local
- Ed25519 cryptography with multibase encoding
- Full CRUD operations (Create, Resolve, Update, Deactivate)
- W3C DID Core v1.0 conformant (see conformance table in spec)
- Live deployment at https://www.datops.ai/api/v1/did/

+@your-org"
```

### 4. Wait for Review

The W3C DID Working Group will review the PR. The typical process:
- Automated checks verify JSON schema conformance
- A Working Group member reviews the spec link
- PR is merged if all requirements are met

## Files

| File | Purpose |
|------|---------|
| `dat.json` | Method entry for `w3c/did-extensions/methods/` directory |
| `README.md` | This submission guide |

## Prerequisites

Before submitting, ensure:
- [x] DID method specification is publicly accessible
- [x] Specification conforms to W3C DID Core v1.0
- [x] Resolution endpoint is live and returns W3C DID Resolution Result format
- [x] Error responses use W3C error codes (invalidDid, notFound, methodNotSupported)
- [x] Conformance test suite exists (`tests/e2e/did-conformance.test.ts`)
- [x] Status updated to "Implementer's Draft"
