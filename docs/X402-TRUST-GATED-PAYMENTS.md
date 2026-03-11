# x402 Trust-Gated Payments

## Version 1.0.0 | February 2026

---

## What is This? (Non-Technical)

### The Problem

AI agents need to pay for services — API calls, data, compute — just like humans pay for SaaS subscriptions. But today, every agent is treated the same. A brand-new agent with no track record pays the same price as an agent that has been reliably operating for months. There's no concept of "creditworthiness" for machines.

### The Solution

DAT adds a trust layer to agent payments using the x402 protocol. Think of it like a credit score for AI agents:

- **Trusted agents** (high trust score) pay less or nothing — they've earned it through consistent, honest behavior
- **New agents** pay a standard rate — fair starting point
- **Untrusted agents** pay a premium — higher risk means higher cost

This creates a powerful incentive: agents that behave well get rewarded with cheaper access. Agents that misbehave pay more. Trust becomes money.

### How It Works (Simple Version)

1. An AI agent wants to query another agent's trust score via the DAT API
2. DAT checks: does this agent have an API key? If yes, use existing billing
3. If no API key, DAT looks up the agent's own trust score
4. Based on their trust tier, DAT tells the agent how much to pay (in USDC stablecoin)
5. The agent signs a payment, DAT verifies it, and delivers the data
6. The whole thing takes about 2 seconds

### The Business Model

This turns DAT trust scores into a revenue stream:

| Agent Trust | Price per Query | Analogy |
|-------------|----------------|---------|
| 85–100 | Free | Platinum member — earned free access |
| 70–84 | $0.001 | Good customer — minimal fee |
| 50–69 | $0.005 | Regular customer — standard rate |
| 30–49 | $0.01 | New/risky customer — elevated rate |
| 0–29 | $0.05 | Unknown/untrusted — premium rate |

### The Strategic Position

```
Okta authenticates (who are you?)
  → DAT scores behavior (should I trust you?)
    → ERC-8004 stores reputation on-chain (permanent record)
      → x402 gates payments (can you pay/be paid?)
```

DAT is the intelligence layer that makes payments trust-aware.

---

## Technical Architecture

### Overview

x402 integration lives entirely in the **gateway service** (port 3004), following the same pattern as MCP, A2A, and Okta protocol handling. No new microservice is needed.

```
AI Agent
  │
  ├─ Has API key? ──→ /api/v1/public/trust/* (existing TaaS, unchanged)
  │
  └─ No API key? ──→ /gateway/x402/trust/*
                        │
                        ├─ Trust ≥ 85? → Free (pass-through)
                        │
                        ├─ Has X-PAYMENT header? → Verify → Serve → Settle
                        │
                        └─ No payment? → 402 Payment Required
                              (price based on trust score)
```

### The x402 Protocol

x402 is Coinbase's HTTP 402 Payment Required protocol. It enables AI agents to pay for API access using USDC stablecoins, with payments completing in ~2 seconds.

**Payment flow:**

```
1. Agent REQUEST → Gateway (no payment)
         ↓
2. Gateway RESPONSE: HTTP 402
   Header: PAYMENT-REQUIRED (base64 JSON with price, wallet, network)
   Body: { error: "Payment Required", price, trustScore, tier }
         ↓
3. Agent signs EIP-712 payment (USDC transfer authorization)
   RETRY with X-PAYMENT header containing signed payload
         ↓
4. Gateway verifies payment via facilitator service
   On success: serves resource, then settles payment
   Header: PAYMENT-RESPONSE (settlement confirmation)
```

**Supported networks:**
- Base (Coinbase L2) — primary
- Base Sepolia — testnet
- Ethereum, Polygon, Solana — future

**Payment asset:** USDC (USD Coin stablecoin)

### Dual Access Model

TaaS endpoints support two authentication methods:

| Method | Path | Auth | Use Case |
|--------|------|------|----------|
| API Key | `/api/v1/public/trust/*` | `X-TaaS-API-Key` header | Enterprise customers with quota plans |
| x402 Payment | `/gateway/x402/trust/*` | USDC micropayment | Anonymous agents, pay-per-use |

API key holders can also use the x402 path — the middleware detects the `X-TaaS-API-Key` header and bypasses payment.

### Trust-to-Pricing Engine

The pricing engine maps trust scores to USDC prices per request:

```
┌─────────────────────────────────────────────────────┐
│  Trust Score    Price      Label       Rationale     │
├─────────────────────────────────────────────────────┤
│  85 – 100      Free       trusted     Earned free    │
│  70 – 84       $0.001     minimal     Good standing  │
│  50 – 69       $0.005     standard    Normal rate    │
│  30 – 49       $0.01      elevated    Higher risk    │
│   0 – 29       $0.05      untrusted   Premium rate   │
└─────────────────────────────────────────────────────┘
```

Pricing tiers are stored in Redis for dynamic admin updates. Default tiers are loaded from environment/code if Redis is empty.

**Trust score caching:** Each agent's trust score is cached in Redis for 60 seconds (`dat:x402:trust:{did}`) to avoid hitting the reputation service on every request.

### Payment Verification

The gateway does NOT verify payments directly — it delegates to a **facilitator service** (hosted by Coinbase or self-hosted). The facilitator:

1. Validates the EIP-712 signature
2. Checks the USDC transfer authorization
3. Confirms sufficient balance
4. Returns `{ valid: true/false }`

After the resource is served, the gateway calls the facilitator's `/settle` endpoint to execute the actual USDC transfer.

**Implementation note:** We call the facilitator via plain HTTP `fetch()` — no x402 npm dependencies needed. The gateway is CommonJS; x402 packages are ESM-only. Two REST calls replace the entire SDK.

### Payment → Trust Signal

Successful x402 payments create positive trust signals, feeding back into the trust system:

```
Agent pays via x402
  → Gateway records payment
  → Gateway creates trust signal:
      event: "action_success"
      source: "x402_payment"
      description: "x402: trust query payment (SUCCESS)"
      metadata: { integration: "x402", amount, network, txRef }
  → Reputation service processes signal
  → Agent's reliability score improves slightly
```

This creates a virtuous cycle: paying agents build trust, which lowers their future prices.

### Replay Protection

Two layers of protection against payment replay attacks:

1. **Facilitator nonce tracking** — The Coinbase facilitator maintains nonce state and rejects duplicate payments
2. **Gateway nonce tracking** — Redis key `dat:x402:nonce:{hash}` (24h TTL) as belt-and-suspenders defense

### Graceful Degradation

The x402 system is designed to fail gracefully:

| Scenario | Behavior |
|----------|----------|
| `X402_ENABLED=false` (default) | Trust proxy works without payment — free pass-through |
| Facilitator unreachable | Returns 503 with error, does not block existing TaaS |
| Reputation service down | Uses default trust score (50), standard pricing |
| Redis down | Falls back to default pricing tiers, skips caching |
| Invalid wallet config | Discovery endpoint shows null wallet, payments disabled |

---

## API Reference

### Discovery

```
GET /gateway/x402/
```

Returns integration status, network, endpoints. No auth required.

**Response:**
```json
{
  "integration": "x402",
  "version": "1.0.0",
  "status": "active",
  "network": "eip155:84532",
  "facilitatorUrl": "https://x402.org/facilitator",
  "walletAddress": "0x1234...abcd",
  "pricingTiers": [
    { "minTrust": 85, "maxTrust": 100, "priceUSD": "0", "label": "trusted" },
    { "minTrust": 70, "maxTrust": 84, "priceUSD": "0.001", "label": "minimal" },
    { "minTrust": 50, "maxTrust": 69, "priceUSD": "0.005", "label": "standard" },
    { "minTrust": 30, "maxTrust": 49, "priceUSD": "0.01", "label": "elevated" },
    { "minTrust": 0, "maxTrust": 29, "priceUSD": "0.05", "label": "untrusted" }
  ],
  "endpoints": { ... }
}
```

### x402-Protected Trust Queries

All trust query endpoints require either x402 payment or a valid `X-TaaS-API-Key` header.

```
GET  /gateway/x402/trust/:agentDid           — Trust score + 5 pillars
GET  /gateway/x402/trust/:agentDid/pillars   — Detailed pillar breakdown
POST /gateway/x402/trust/batch               — Batch lookup (up to 100 DIDs)
GET  /gateway/x402/trust/:agentDid/badges    — Active badges
GET  /gateway/x402/trust/:agentDid/verify    — Boolean trust check
```

**402 Response (when payment required):**
```
HTTP/1.1 402 Payment Required
PAYMENT-REQUIRED: <base64 encoded JSON>
Content-Type: application/json

{
  "error": "Payment Required",
  "message": "x402 payment required for this endpoint",
  "trustScore": 45,
  "priceTier": "elevated",
  "price": "0.01",
  "network": "eip155:84532",
  "payTo": "0x1234...abcd"
}
```

**Successful Response (after payment verified):**
```
HTTP/1.1 200 OK

{
  "agentDid": "did:dat:testnet:agent_abc123",
  "trustScore": 72.5,
  "reliabilityScore": 80.0,
  "performanceScore": 75.0,
  ...
}
```

### Admin Endpoints

All require `X-Admin-Secret` header.

```
GET  /gateway/x402/config              — Current pricing tiers
PUT  /gateway/x402/config              — Update pricing tiers
GET  /gateway/x402/payments            — Payment history (?limit=50&offset=0&did=)
GET  /gateway/x402/stats               — Revenue statistics
```

**Stats response:**
```json
{
  "totalRevenue": "12.345",
  "totalPayments": 2469,
  "averagePrice": "0.005",
  "network": "eip155:84532",
  "byTier": {
    "trusted": { "count": 500, "revenue": "0" },
    "minimal": { "count": 800, "revenue": "0.800" },
    "standard": { "count": 700, "revenue": "3.500" },
    "elevated": { "count": 300, "revenue": "3.000" },
    "untrusted": { "count": 169, "revenue": "8.450" }
  },
  "last24h": { "payments": 150, "revenue": "0.750" }
}
```

---

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `X402_ENABLED` | `false` | Feature flag — must be `true` to require payments |
| `X402_WALLET_ADDRESS` | — | USDC receiving wallet address (required when enabled) |
| `X402_FACILITATOR_URL` | `https://x402.org/facilitator` | Payment verification/settlement endpoint |
| `X402_NETWORK` | `eip155:84532` | CAIP-2 network identifier (Base Sepolia testnet) |

### Redis Keys

| Key | TTL | Purpose |
|-----|-----|---------|
| `dat:x402:pricing` | None | JSON pricing tier configuration |
| `dat:x402:trust:{did}` | 60s | Cached agent trust score |
| `dat:x402:payments:{YYYY-MM-DD}` | 30d | Daily payment records (sorted set) |
| `dat:x402:stats` | None | Aggregate payment statistics (hash) |
| `dat:x402:nonce:{hash}` | 24h | Payment replay protection |

### Network IDs (CAIP-2)

| Network | CAIP-2 ID | Status |
|---------|-----------|--------|
| Base Sepolia (testnet) | `eip155:84532` | Default |
| Base (mainnet) | `eip155:8453` | Production |
| Ethereum Sepolia | `eip155:11155111` | Alternative testnet |
| Ethereum Mainnet | `eip155:1` | Future |

---

## Dashboard

The admin console (Investigations page) includes a **Payments** tab showing:

1. **Stat cards** — Total Revenue, Total Payments, Average Price, Active Network
2. **Pricing configuration** — Editable trust-to-price tier table with save button
3. **Recent payments** — Table with agent DID, amount, trust score, tier, timestamp

---

## Integration with DAT Ecosystem

### Escrow Bonds

Agents with escrow bonds get trust multipliers (1.0x–1.5x), which push them into cheaper pricing tiers. A $50K bond might boost an agent from trust 72 to 82, moving them from the $0.005 tier to $0.001 — a 5x cost reduction.

### ERC-8004 Bridge

On-chain trust scores (via the ERC-8004 bridge) provide a third-party verifiable proof of an agent's trust tier. External platforms can check the agent's on-chain score before accepting x402 payments from them.

### Okta Integration

Enterprise agents authenticated via Okta build trust through IAM events (MFA, SSO, session management). This trust feeds into x402 pricing — enterprise agents authenticated through Okta naturally land in cheaper tiers.

### Anti-Farming

DAT's anti-farming protections (velocity caps, diversity weighting, diminishing returns, glass floor drops) prevent agents from gaming their way to free-tier access. Reaching trust 85 takes ~181+ genuine actions — you can't shortcut the economics.

---

## Deployment

### Prerequisites

1. USDC wallet address for receiving payments
2. Coinbase Developer Platform account (for facilitator API)
3. Base Sepolia testnet ETH (for testing)

### Steps

```bash
# 1. Set environment variables on VPS
echo "X402_ENABLED=true" >> /path/to/dat-platform/.env
echo "X402_WALLET_ADDRESS=0x..." >> /path/to/dat-platform/.env
echo "X402_NETWORK=eip155:84532" >> /path/to/dat-platform/.env

# 2. Rebuild gateway service
docker compose -f docker-compose.yml -f docker-compose.prod.yml build gateway-service

# 3. Recreate container
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d gateway-service

# 4. Restart nginx
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx

# 5. Verify
curl https://www.datops.ai/gateway/x402/
```

### Mainnet Migration

When ready to go live:

1. Change `X402_NETWORK` from `eip155:84532` to `eip155:8453`
2. Set `X402_WALLET_ADDRESS` to a mainnet USDC wallet
3. Set `X402_FACILITATOR_URL` to the production facilitator
4. Rebuild and restart gateway service

---

## Security Considerations

1. **Payment verification is delegated** — The gateway never handles private keys or signs transactions. The facilitator service handles all cryptographic verification
2. **Wallet address is public** — The receiving wallet address is intentionally exposed in 402 responses (agents need it to construct payments)
3. **Rate limiting** — Existing nginx rate limiting applies to x402 endpoints. Agents cannot DDoS the payment verification flow
4. **Trust score manipulation** — Anti-farming protections prevent agents from artificially inflating trust scores to access free tiers
5. **Facilitator trust** — The facilitator (Coinbase-hosted) is a trusted third party for payment verification. Self-hosted facilitator option available for maximum control

---

## Future Enhancements

- **Multi-asset support** — Accept ETH, DAI, or other tokens alongside USDC
- **Subscription mode** — Pre-pay for N queries at a discount
- **Revenue sharing** — Split x402 revenue with agent creators/organizations
- **Dynamic pricing** — Adjust prices based on demand, time of day, or network congestion
- **Payment channels** — Batch micropayments for high-frequency consumers
- **Self-hosted facilitator** — Run our own x402 facilitator for zero dependency on Coinbase
