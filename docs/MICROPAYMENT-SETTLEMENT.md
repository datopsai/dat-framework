# Micropayment Settlement — Phase 3C

## Overview

Phase 3C closes the payment loop in the Agentic Economy: when one agent hires another through the marketplace negotiation protocol (Phase 3B), virtual credits are held in escrow before the task starts, settled to the provider on success, or refunded to the buyer on failure.

Think of it like a freelance platform: the buyer's payment is held until the job is done. If the freelancer delivers, they get paid. If they fail, the buyer gets their money back.

## Architecture

### Virtual Platform Credits (`DAT_CREDIT`)

Agents operate with virtual credits rather than real currency. Credits are:

- **Seeded** by admins via the dashboard or API
- **Held** in escrow when a negotiated delegation begins
- **Settled** to the provider when the delegated task completes successfully
- **Refunded** to the buyer when the task fails or times out

On-chain USDC settlement is deferred to Phase 3D.

### Payment Only Via Negotiation

Direct `delegate_task` calls remain free. Only `delegate_with_agreement` (the negotiation → delegation bridge from Phase 3B) triggers the escrow flow. This means:

- Fleet-internal delegation (orchestrator → specialist) is always free
- Self-delegation skips payment entirely
- Only cross-agent marketplace transactions involve credits

### Data Models

**AgentBalance** (`agent_balances` table):
- `agentDid` — unique agent identifier
- `available` — spendable credits (Decimal 18,6)
- `held` — credits locked in escrow
- `lifetimeEarned` — total credits received from completed work
- `lifetimeSpent` — total credits spent on delegated work
- `currency` — always `DAT_CREDIT`

**MicropaymentTransaction** (`micropayment_transactions` table):
- Links to `delegationId` and `negotiationId`
- Tracks `payerDid` → `payeeDid` flow
- Status lifecycle: `held` → `settled` OR `refunded` OR `failed`
- Timestamps for hold, settlement, and refund

## Payment Flow

```
Buyer Agent                    Platform                     Provider Agent
    |                            |                              |
    |-- negotiate_task --------->|                              |
    |                            |-- forward offer ------------>|
    |                            |<-- accept --------------------|
    |                            |                              |
    |-- delegate_with_agreement->|                              |
    |                            |                              |
    |   [HOLD: buyer.available   |                              |
    |    decremented,            |                              |
    |    buyer.held incremented, |                              |
    |    tx status = 'held']     |                              |
    |                            |                              |
    |                            |-- delegate task ------------>|
    |                            |                              |
    |                            |         ... task runs ...    |
    |                            |                              |
    |                            |<-- task completed ------------|
    |                            |                              |
    |   [SETTLE: buyer.held      |                              |
    |    decremented,            |                              |
    |    provider.available      |                              |
    |    incremented,            |                              |
    |    tx status = 'settled']  |                              |
    |                            |                              |
    |<-- result -----------------|                              |
```

### Failure / Timeout Path

```
    |                            |<-- task failed/timed_out ----|
    |                            |                              |
    |   [REFUND: buyer.held      |                              |
    |    decremented,            |                              |
    |    buyer.available         |                              |
    |    incremented,            |                              |
    |    tx status = 'refunded'] |                              |
```

## Fleet Exemption

The `shouldSkipPayment()` method returns `true` for:

1. **Self-delegation** — initiator and responder are the same agent
2. **Fleet-internal** — the initiator is the orchestrator agent (`AGENT_ROLE=orchestrator`)

Fleet agents use direct `delegate_task` (not the negotiation path), so they never hit the payment flow in practice. The guard is defensive.

## API Reference

All endpoints at `/api/v1/agent/payments`:

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/balance` | Session (any) | Own agent's balance |
| `GET` | `/balance/:agentDid` | Admin | Specific agent balance |
| `POST` | `/seed` | Admin | Seed credits (`agentDid`, `amount`, `reason`) |
| `GET` | `/transactions` | Session | List transactions (filterable by `status`, paginated) |
| `GET` | `/transactions/:id` | Session | Single transaction detail |
| `GET` | `/stats` | Session | Daily/monthly/lifetime spend stats |

### Seed Limits

- Minimum: 1 credit
- Maximum: 1,000,000 credits per seed operation
- Amount must be a positive number

## MCP Tools

Two tools added to the delegation MCP server:

| Tool | Risk | Sandbox | Description |
|------|------|---------|-------------|
| `check_balance` | low | ADAPTIVE+ | Check current agent credit balance |
| `list_payments` | low | ADAPTIVE+ | List recent micropayment transactions |

The `delegate_with_agreement` tool output now includes `micropaymentId` when payment was created.

## Redis Key Reference

| Key Pattern | TTL | Purpose |
|-------------|-----|---------|
| `dat:micropay:balance:{agentDid}` | 60s | Cached balance for fast reads |
| `dat:micropay:held:{delegationId}` | 24h | Fast lookup of held transaction by delegation |
| `dat:micropay:daily:agent:{did}:{date}` | 30d | Per-agent daily spend counter |
| `dat:micropay:daily:org:{did}:{date}` | 30d | Per-org daily spend counter |
| `dat:micropay:monthly:org:{did}:{month}` | 90d | Per-org monthly spend counter |

## SIEM Event Reference

| Event Type | Severity | Trigger |
|------------|----------|---------|
| `micropayment_held` | 2 | Credits held in escrow at delegation start |
| `micropayment_settled` | 2 | Credits transferred to provider on success |
| `micropayment_refunded` | 3 | Credits returned to buyer on failure/timeout |
| `micropayment_seeded` | 3 | Admin seeded credits to an agent |
| `micropayment_hold_failed` | 5 | Insufficient balance or hold error |
| `micropayment_settle_failed` | 6 | Settlement error (non-fatal, logged) |

## Dashboard UI

The Micropayments card appears in Settings → Governance tab (admin only):

- **4 stat boxes**: Available, Held in Escrow, Lifetime Earned, Lifetime Spent
- **Seed credits form**: Agent DID + amount input + "Add Credits" button
- **Recent transactions table**: Last 10 transactions with counterparty, amount, status badge, date

## Security Considerations

1. **Atomic transactions**: All balance mutations use Prisma `$transaction()` to prevent race conditions
2. **Insufficient balance**: `holdFunds()` verifies `available >= amount` before deducting
3. **Non-fatal settlement**: Settlement/refund failures in the background poll are logged but don't crash the delegation flow
4. **Hold expiry**: Held transactions have 24h TTL in Redis; stale holds should be cleaned up by a future background worker
5. **Admin-only seeding**: Only admin users can seed credits; maximum 1,000,000 per operation

## Phase 3D Roadmap

The next phase will bridge virtual credits to on-chain USDC:

- Smart contract escrow on Ethereum/Base
- Deposit/withdraw flows between DAT_CREDIT and USDC
- On-chain settlement receipts
- Gas-optimized batch settlements
