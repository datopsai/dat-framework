# DAT Healthcare POC Demo

## MedSecure Health Portal - AI Agent Trust Verification

This proof-of-concept demonstrates how the **Decentralized Agent Trust (DAT)** platform enables secure AI agent access to Protected Health Information (PHI) in healthcare settings.

---

## Overview

Healthcare organizations face a critical challenge: how to allow AI agents to assist with patient care while ensuring compliance with HIPAA, protecting patient privacy, and maintaining accountability.

This demo showcases:

- **Real-time agent identity verification** using DAT's DID-based identity system
- **Trust score thresholds** for PHI access (configurable, default 70%)
- **Visual access control** showing ALLOW/DENY decisions in real-time
- **Complete audit trail** of all access attempts
- **Compliance indicators** for HIPAA, SOC2, and other standards

---

## Quick Start

### Prerequisites

1. **DAT Platform Running**: Ensure the DAT backend services are running on `localhost:8080`
2. **Modern Browser**: Chrome, Firefox, Safari, or Edge

### Running the Demo

1. **Option A - Via nginx (recommended)**:
   ```bash
   # If nginx is serving the website on port 8080
   open http://localhost:8080/demos/healthcare-poc/
   ```

2. **Option B - Direct file**:
   ```bash
   # Open directly in browser
   open /path/to/demos/healthcare-poc/index.html
   ```

3. **Option C - Simple HTTP server**:
   ```bash
   cd demos/healthcare-poc
   python3 -m http.server 3000
   # Then open http://localhost:3000
   ```

---

## Demo Features

### 1. Agent Verification Panel

The left panel displays AI agents requesting access to patient records. Each agent shows:

- **DID**: Decentralized identifier (e.g., `did:dat:testnet:agent:abc123`)
- **Trust Score**: Real-time score from 0-100%
- **Verification Status**: Verified, Pending, or Unverified
- **Compliance Badges**: HIPAA, SOC2, EU AI Act

### 2. Patient Records Viewer

The center panel shows a mock EHR (Electronic Health Record) interface:

- Patient demographics
- Medical history
- Current medications
- Lab results
- Provider notes

**Records are only revealed when an agent passes the trust threshold.**

### 3. Trust Threshold Control

Administrators can adjust the minimum trust score required for PHI access:

- **Slider**: Adjust from 0% to 100%
- **Preset Buttons**: Quick settings for common scenarios
  - 50% - Development/Testing
  - 70% - Standard Production
  - 85% - High Security
  - 95% - Maximum Security

### 4. Audit Log

Real-time log of all access attempts showing:

- Timestamp
- Agent DID
- Action attempted
- Trust score at time of request
- Decision (GRANTED/DENIED)
- Reason

---

## Architecture

```
+------------------+     +------------------+     +------------------+
|                  |     |                  |     |                  |
|  MedSecure UI    |---->|   DAT Gateway    |---->|   Identity Svc   |
|  (This Demo)     |     |  localhost:8080  |     |                  |
|                  |     |                  |     +------------------+
+------------------+     +------------------+            |
        |                        |                      v
        |                        |              +------------------+
        |                        |              |                  |
        |                        +------------->|  Reputation Svc  |
        |                                       |                  |
        v                                       +------------------+
+------------------+
|                  |
|   Audit Log      |
|   (Local Demo)   |
|                  |
+------------------+
```

---

## API Integration

The demo integrates with the following DAT API endpoints:

### Agent Verification
```
GET /api/v1/agents/{did}
GET /api/v1/agents/{did}/card
```

### Trust Score
```
GET /api/v1/reputation/{did}
```

### Verification Status
```
GET /api/v1/verification/agents/{did}/status
```

---

## Demo Scenarios

### Scenario 1: Trusted Agent Access

1. Click on "MedAssist AI" (Trust Score: 87%)
2. Observe the verification flow animation
3. See "ACCESS GRANTED" with green indicators
4. Patient record is revealed

### Scenario 2: Untrusted Agent Denied

1. Click on "Unknown Bot" (Trust Score: 23%)
2. Watch the verification fail
3. See "ACCESS DENIED" with red indicators
4. Patient record remains hidden

### Scenario 3: Threshold Adjustment

1. Set threshold to 90%
2. Previously trusted agents now fail
3. Demonstrates dynamic policy enforcement

### Scenario 4: Live Agent Test

1. Click "Test with Real Agent"
2. Enter an agent DID from your DAT testnet
3. See real verification results

---

## For Investors & Healthcare Executives

### Why DAT for Healthcare?

1. **HIPAA Compliance**: Every AI access is verified, logged, and auditable
2. **Zero Trust Architecture**: No implicit trust - every request is verified
3. **Decentralized Identity**: No single point of failure or compromise
4. **Real-time Risk Assessment**: Trust scores update based on behavior
5. **Regulatory Ready**: Built-in compliance for EU AI Act, GDPR, HIPAA

### Key Metrics This Demo Illustrates

- **Sub-100ms verification latency**: Real-time access decisions
- **100% audit coverage**: Every access attempt logged
- **Configurable policies**: Organizations control their risk tolerance
- **Portable identities**: Agents work across healthcare systems

---

## Technical Requirements

- DAT Platform v1.0+
- Modern web browser with JavaScript enabled
- Network access to DAT API (localhost:8080 by default)

---

## Support

For questions about this demo or DAT healthcare integration:

- Documentation: https://dat.datops.ai/docs
- GitHub: https://github.com/scloud57185/dat-framework
- Contact: sales@datops.ai

---

**DAT - Decentralized Agent Trust**
*A DatOps Product*
