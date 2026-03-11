# ERC-8004 Bridge — Setup & Operations Guide

Complete guide for deploying and operating the DAT-to-Ethereum ERC-8004 bridge service. This document covers architecture, smart contract deployment, VPS configuration, sync behavior, gas management, dashboard usage, and troubleshooting.

**Last updated**: 15 February 2026 (Sepolia testnet live)

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [How It Works (Non-Technical)](#2-how-it-works-non-technical)
3. [Smart Contract](#3-smart-contract)
4. [Prerequisites](#4-prerequisites)
5. [Step 1: Generate a Bridge Wallet](#5-step-1-generate-a-bridge-wallet)
6. [Step 2: Get Testnet ETH](#6-step-2-get-testnet-eth)
7. [Step 3: Deploy the Smart Contract](#7-step-3-deploy-the-smart-contract)
8. [Step 4: Configure the VPS](#8-step-4-configure-the-vps)
9. [Step 5: Verify the Deployment](#9-step-5-verify-the-deployment)
10. [Step 6: Create Your First Bridge Mapping](#10-step-6-create-your-first-bridge-mapping)
11. [Step 7: Sync an Agent On-Chain](#11-step-7-sync-an-agent-on-chain)
12. [API Reference](#12-api-reference)
13. [Sync Worker Behavior](#13-sync-worker-behavior)
14. [Gas Management](#14-gas-management)
15. [Dashboard](#15-dashboard)
16. [Database Schema](#16-database-schema)
17. [Environment Variables Reference](#17-environment-variables-reference)
18. [Monitoring & Logs](#18-monitoring--logs)
19. [Troubleshooting](#19-troubleshooting)
20. [Mainnet Migration](#20-mainnet-migration)
21. [Key Files Reference](#21-key-files-reference)
22. [Current Deployment](#22-current-deployment)

---

## 1. Architecture Overview

The ERC-8004 bridge is a standalone microservice (`erc8004-bridge-service`, port 3017) that reads trust scores from the DAT reputation service and writes them to an Ethereum smart contract.

```
                                  ┌─────────────────────┐
                                  │   Sepolia Etherscan  │
                                  │  (block explorer)    │
                                  └─────────┬───────────┘
                                            │ verify
                                            │
┌──────────────┐   HTTP/admin   ┌───────────┴───────────┐   ethers.js v6   ┌──────────────────────┐
│  Reputation  │◄──────────────►│   ERC-8004 Bridge     │◄────────────────►│  DATReputationRegistry│
│  Service     │  fetch scores  │   Service (:3017)     │   sign + send    │  (Solidity contract)  │
│  (:3006)     │                │                       │                  │  on Sepolia           │
└──────────────┘                │  ┌─────────────────┐  │                  └──────────────────────┘
                                │  │ Sync Worker      │  │
                                │  │ (every 5 min)    │  │
                                │  └─────────────────┘  │
                                │                       │
                                │  ┌─────────────────┐  │
                                │  │ Gas Estimator    │  │
                                │  │ (Redis cache)    │  │
                                │  └─────────────────┘  │
                                └───────────┬───────────┘
                                            │
                              ┌─────────────┼─────────────┐
                              │             │             │
                        ┌─────┴─────┐ ┌─────┴─────┐ ┌────┴─────┐
                        │ PostgreSQL│ │   Redis   │ │  nginx   │
                        │ dat_erc8004│ │  (locks)  │ │ (proxy)  │
                        │ (PgBouncer)│ │           │ │          │
                        └───────────┘ └───────────┘ └──────────┘
```

### Data Flow

1. **Background sync worker** runs every 5 minutes
2. Finds agents with stale mappings (not synced recently, or score changed by 5+ points)
3. Fetches current trust score from reputation service (`GET /api/v1/reputation/:agentDid`)
4. **First sync**: Calls `registerAgent()` on the smart contract (creates an NFT token)
5. **Subsequent syncs**: Calls `updateScore()` to update the on-chain score
6. Records the Ethereum transaction hash in the `bridge_transactions` table

### Score Conversion

| DAT Score | On-Chain Value | Example |
|-----------|---------------|---------|
| Float (0-100) | uint256 (0-10000) | 78.50 becomes 7850 |

**DID to Agent ID**: `keccak256(UTF8("did:dat:testnet:agent_abc"))` produces a `bytes32` hash used as the on-chain identifier.

---

## 2. How It Works (Non-Technical)

Think of the bridge as a notary that periodically checks agent trust scores in the DAT system and stamps them onto the Ethereum blockchain.

**Why put trust scores on-chain?**

- **Permanence** — Once on Ethereum, the score is tamper-proof and publicly verifiable
- **Interoperability** — Any DeFi protocol, marketplace, or AI agent framework can read the score
- **ERC-8004 Standard** — Aligns with the emerging Ethereum standard for AI agent reputation
- **Credibility** — On-chain presence signals maturity to investors and partners

**What happens in practice?**

1. You register agents in DAT. They earn trust scores through real behavior (API calls, verification, compliance)
2. You "map" an agent to the bridge (linking their DAT DID to the Ethereum contract)
3. The bridge automatically pushes their trust score to Ethereum every 5 minutes (if it changed)
4. Anyone can look up the agent's score on Etherscan or query the contract directly

**Cost**: Each sync costs a small amount of ETH for gas. On Sepolia testnet, this is free (test ETH). On mainnet, expect ~$0.05-$0.50 per transaction depending on network congestion.

---

## 3. Smart Contract

### DATReputationRegistry.sol

A custom Solidity contract deployed on Sepolia that matches the bridge service's ABI exactly.

**Location**: `contracts/dat-reputation-registry/contracts/DATReputationRegistry.sol`

| Function | Description | Access |
|----------|-------------|--------|
| `registerAgent(bytes32 agentId, uint256 trustScore)` | Register a new agent, returns NFT token ID | Owner only |
| `updateScore(bytes32 agentId, uint256 trustScore, uint256[4] pillarScores)` | Update trust score | Owner only |
| `batchUpdateScores(bytes32[] agentIds, uint256[] scores)` | Batch update multiple agents | Owner only |
| `getScore(bytes32 agentId)` | Read trust score + last updated timestamp | Public |
| `getAgent(bytes32 agentId)` | Read full agent details (tokenId, score, registered, lastUpdated) | Public |
| `transferOwnership(address newOwner)` | Transfer contract ownership | Owner only |

**Events**:
- `AgentRegistered(bytes32 indexed agentId, uint256 tokenId, uint256 trustScore)`
- `ScoreUpdated(bytes32 indexed agentId, uint256 trustScore, uint256 timestamp)`
- `BatchUpdated(bytes32 indexed batchId, uint256 count, uint256 timestamp)`

**Design choices**:
- `onlyOwner` on write functions — only the bridge wallet can modify scores
- `pillarScores` are accepted in `updateScore()` for ABI compatibility but not stored on-chain (saves gas)
- Token IDs auto-increment starting at 1
- Trust scores capped at 10000 (representing 100.00)

### Why a Custom Contract (Not Official ERC-8004)?

The official ERC-8004 standard uses a fundamentally different data model:

| Feature | DAT Bridge | Official ERC-8004 |
|---------|-----------|-------------------|
| Agent ID | `bytes32` (keccak256 of DID) | `uint256` (NFT token ID) |
| Score source | Pre-computed trust scores | Raw feedback signals via `giveFeedback()` |
| Architecture | Single contract | Separate Identity + Reputation registries |

**Strategy**: Deploy our own matching contract first (Phase 1, current). Migrate to official ERC-8004 in Phase 2 when the standard matures and we've validated the bridge works end-to-end.

---

## 4. Prerequisites

Before starting, you need:

| Requirement | Purpose | How to Get |
|-------------|---------|------------|
| **Infura or Alchemy account** | Ethereum RPC access | https://infura.io or https://www.alchemy.com (free tier) |
| **Node.js 20+** | Run Hardhat locally | Already on VPS |
| **Sepolia test ETH** | Pay gas for contract deployment + sync | Faucets (see Step 2) |
| **VPS access** | Configure bridge service | SSH to `root@<YOUR_VPS_IP>` |

**Time estimate**: 15-20 minutes for the complete setup.

---

## 5. Step 1: Generate a Bridge Wallet

The bridge wallet is a dedicated Ethereum account that:
- Deploys the smart contract (becomes the contract owner)
- Signs all `registerAgent()` and `updateScore()` transactions
- Pays gas fees

**Important**: Use a dedicated wallet for the bridge. Do NOT use a personal wallet. The private key will be stored in `.env` on the VPS.

```bash
cd contracts/dat-reputation-registry
npm install   # if not already done

# Generate a fresh wallet
node -e "const { ethers } = require('ethers'); const w = ethers.Wallet.createRandom(); console.log('Address:', w.address); console.log('Private Key:', w.privateKey);"
```

**Output** (example — yours will be different):
```
Address: 0xYOUR_WALLET_ADDRESS
Private Key: 0xYOUR_PRIVATE_KEY_HERE
```

Save both values securely. You will need:
- The **address** to receive test ETH from faucets
- The **private key** for `.env` configuration (Hardhat deploy + VPS bridge service)

---

## 6. Step 2: Get Testnet ETH

Send Sepolia test ETH to your wallet address. You need approximately **0.05-0.1 ETH** for:
- Contract deployment (~0.003 ETH)
- Initial agent registrations (~0.0002 ETH each)
- Ongoing score updates (~0.0005 ETH each)

### Faucets

| Faucet | URL | Requirements |
|--------|-----|-------------|
| **Google Cloud** (recommended) | https://cloud.google.com/application/web3/faucet/ethereum/sepolia | Google account |
| **Alchemy** | https://sepoliafaucet.com | Alchemy account |
| **Infura** | https://www.infura.io/faucet/sepolia | Infura account |

### Verify Balance

```bash
cd contracts/dat-reputation-registry
node -e "
const { ethers } = require('ethers');
const provider = new ethers.JsonRpcProvider('YOUR_SEPOLIA_RPC_URL');
provider.getBalance('YOUR_WALLET_ADDRESS').then(b => console.log('Balance:', ethers.formatEther(b), 'ETH'));
"
```

Wait for the balance to show > 0 before proceeding.

---

## 7. Step 3: Deploy the Smart Contract

### 7a. Configure Hardhat

```bash
cd contracts/dat-reputation-registry
cp .env.example .env
```

Edit `.env`:
```
SEPOLIA_RPC_URL=https://sepolia.infura.io/v3/YOUR_PROJECT_ID
DEPLOYER_PRIVATE_KEY=YOUR_PRIVATE_KEY_WITHOUT_0x_PREFIX
ETHERSCAN_API_KEY=                # optional, for contract verification
```

### 7b. Compile and Test

```bash
npx hardhat compile
npx hardhat test
```

**Expected output**: 15 passing tests:
```
  DATReputationRegistry
    registerAgent
      ✔ should register an agent and emit AgentRegistered event
      ✔ should auto-increment token IDs
      ✔ should revert on duplicate registration
      ✔ should revert if score exceeds 10000
    updateScore
      ✔ should update score and emit ScoreUpdated event
      ✔ should revert on unregistered agent
    batchUpdateScores
      ✔ should batch update and emit BatchUpdated event
      ✔ should skip unregistered agents in batch
      ✔ should revert on length mismatch
    getScore and getAgent
      ✔ should return zeros for unregistered agent
    authorization
      ✔ should prevent non-owner from calling registerAgent
      ✔ should prevent non-owner from calling updateScore
      ✔ should prevent non-owner from calling batchUpdateScores
    transferOwnership
      ✔ should transfer ownership
      ✔ should revert transfer to zero address

  15 passing
```

### 7c. Deploy to Sepolia

```bash
npx hardhat run scripts/deploy.ts --network sepolia
```

**Expected output**:
```
Deploying DATReputationRegistry with account: 0xYOUR_WALLET_ADDRESS
Account balance: 0.05 ETH

============================================================
DATReputationRegistry deployed successfully!
============================================================
Contract address: 0xYOUR_CONTRACT_ADDRESS
Owner (bridge wallet): 0xYOUR_WALLET_ADDRESS
Network: sepolia
Chain ID: 11155111
```

**Save the contract address** — you need it for VPS configuration.

### 7d. Verify on Etherscan (Optional)

**Get an Etherscan API key** (free):
1. Register at https://etherscan.io/register
2. After login, go to https://etherscan.io/myapikey → click "Add" to create a key
3. Add the key to `contracts/dat-reputation-registry/.env`:
   ```
   ETHERSCAN_API_KEY=YOUR_API_KEY_HERE
   ```

**Run verification:**
```bash
npx hardhat verify --network sepolia YOUR_CONTRACT_ADDRESS
```

This publishes the Solidity source code on Etherscan, making the contract "verified" (green checkmark). The Read Contract tab will then show named functions (`getScore`, `registerAgent`, etc.) instead of raw hex selectors.

---

## 8. Step 4: Configure the VPS

### 8a. Add Environment Variables

```bash
ssh root@<YOUR_VPS_IP>
cd /path/to/dat-platform
```

Add 3 environment variables to `.env`:

```bash
cat >> .env << 'EOF'

# ERC-8004 Bridge — Sepolia Testnet
ETHEREUM_RPC_URL=https://sepolia.infura.io/v3/YOUR_PROJECT_ID
ETHEREUM_PRIVATE_KEY=0xYOUR_PRIVATE_KEY
ERC8004_REGISTRY_ADDRESS=0xYOUR_CONTRACT_ADDRESS
EOF
```

Verify they were added:
```bash
grep 'ETHEREUM\|ERC8004' .env
```

### 8b. Recreate the Bridge Service Container

**Important**: `docker compose restart` does NOT re-read `.env` — it reuses env vars from when the container was first created. You must use `up -d` to recreate the container:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d erc8004-bridge-service
```

You should see `Recreated` in the output (not just `Started`).

### 8c. Restart nginx

Nginx caches upstream container IPs at startup. After recreating any service container, always restart nginx:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### 8d. Check Logs

```bash
docker logs dat-erc8004-bridge-service --tail 10
```

**What to look for**:
```
[Bridge] Redis connected
info: Connected to database
info: Ethereum configured: network=sepolia (11155111), registry=0x2A8d...05b5
info: DAT ERC-8004 Bridge Service running on port 3017
info: [SyncWorker] Starting with 300s interval (60s delay)
```

If you see `Ethereum not configured. Bridge will run in read-only mode.` — the env vars didn't take effect. Run `docker compose up -d erc8004-bridge-service` again (not `restart`).

---

## 9. Step 5: Verify the Deployment

### Bridge Status

```bash
curl -s https://www.datops.ai/api/v1/bridge/status | python3 -m json.tool
```

**Expected response**:
```json
{
    "success": true,
    "data": {
        "ethereum": {
            "configured": true,
            "network": "sepolia (11155111)",
            "registryAddress": "0xYOUR_CONTRACT_ADDRESS",
            "walletAddress": "0xYOUR_WALLET_ADDRESS",
            "walletBalance": "0.046479511428176709 ETH"
        },
        "mappings": {
            "total": 0,
            "synced": 0,
            "failed": 0,
            "pending": 0
        },
        "lastSyncedAt": null,
        "recentTransactions": []
    }
}
```

Key checks:
- `configured: true` — Ethereum connection is active
- `network: "sepolia (11155111)"` — Connected to correct network
- `walletBalance` > 0 — Wallet has ETH for gas

### Gas Estimates

```bash
curl -s https://www.datops.ai/api/v1/bridge/gas | python3 -m json.tool
```

Returns live Sepolia gas prices and estimated costs per operation.

---

## 10. Step 6: Create Your First Bridge Mapping

A "mapping" links a DAT agent DID to the Ethereum contract. Only mapped agents are synced on-chain.

### Find an Agent DID

```bash
# List agents on the leaderboard
curl -s https://www.datops.ai/api/v1/leaderboard?limit=5 | python3 -m json.tool
```

### Create the Mapping

```bash
curl -s -X POST https://www.datops.ai/api/v1/bridge/mappings \
  -H "Content-Type: application/json" \
  -H "X-Admin-Secret: YOUR_REPUTATION_ADMIN_SECRET" \
  -d '{
    "agentDid": "did:dat:testnet:agent_22279c0070644a69",
    "chainId": 11155111,
    "registryAddress": "0xYOUR_CONTRACT_ADDRESS"
  }' | python3 -m json.tool
```

**Response**:
```json
{
    "success": true,
    "data": {
        "id": "80306bad-960f-4ef2-b285-043eb3b48555",
        "agentDid": "did:dat:testnet:agent_22279c0070644a69",
        "nftTokenId": null,
        "syncStatus": "pending",
        ...
    }
}
```

The mapping starts in `pending` status with no `nftTokenId` (not yet registered on-chain).

---

## 11. Step 7: Sync an Agent On-Chain

### Manual Sync (Immediate)

```bash
curl -s -X POST https://www.datops.ai/api/v1/bridge/sync/did:dat:testnet:agent_22279c0070644a69 \
  -H "X-Admin-Secret: YOUR_REPUTATION_ADMIN_SECRET" | python3 -m json.tool
```

**Response**:
```json
{
    "success": true,
    "data": {
        "agentDid": "did:dat:testnet:agent_22279c0070644a69",
        "success": true,
        "txHash": "0x10b46f3237f79ea3fb6a8fd610c7c67931e2d6ee7846da394044cda239f456f7"
    }
}
```

### Verify On-Chain

**Etherscan**: Visit `https://sepolia.etherscan.io/tx/YOUR_TX_HASH` to see the transaction.

**Direct contract query**:
```bash
node -e "
const { ethers } = require('ethers');
const provider = new ethers.JsonRpcProvider('YOUR_SEPOLIA_RPC_URL');
const abi = ['function getAgent(bytes32 agentId) view returns (uint256, uint256, bool, uint256)'];
const contract = new ethers.Contract('YOUR_CONTRACT_ADDRESS', abi, provider);
const agentId = ethers.keccak256(ethers.toUtf8Bytes('did:dat:testnet:agent_22279c0070644a69'));
contract.getAgent(agentId).then(([tokenId, score, registered, lastUpdated]) => {
  console.log('Token ID:', tokenId.toString());
  console.log('Trust Score:', (Number(score) / 100).toFixed(2));
  console.log('Registered:', registered);
  console.log('Last Updated:', new Date(Number(lastUpdated) * 1000).toISOString());
});
"
```

### Check Updated Mapping

```bash
curl -s https://www.datops.ai/api/v1/bridge/mappings \
  -H "X-Admin-Secret: YOUR_REPUTATION_ADMIN_SECRET" | python3 -m json.tool
```

After sync, the mapping shows:
- `syncStatus: "synced"`
- `nftTokenId: "1"` (auto-assigned token ID)
- `lastSyncedScore: 50.31`
- `lastSyncedAt: "2026-02-15T06:26:52.121Z"`

---

## 12. API Reference

### Public Endpoints (No Auth Required)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/bridge/status` | Bridge health, Ethereum connection, mapping counts, wallet balance |
| `GET` | `/api/v1/bridge/gas` | Current gas prices, estimated costs per operation type |

### Admin Endpoints (Require `X-Admin-Secret` Header)

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/bridge/mappings` | Create a DID-to-contract mapping |
| `GET` | `/api/v1/bridge/mappings` | List all mappings (paginated) |
| `GET` | `/api/v1/bridge/mappings/:agentDid` | Get mapping for specific agent |
| `DELETE` | `/api/v1/bridge/mappings/:agentDid` | Remove a mapping |
| `POST` | `/api/v1/bridge/sync/:agentDid` | Trigger immediate sync for one agent |
| `POST` | `/api/v1/bridge/sync/batch` | Trigger a full sync cycle |
| `GET` | `/api/v1/bridge/transactions` | List transaction history (paginated) |

### Create Mapping — Request Body

```json
{
  "agentDid": "did:dat:testnet:agent_abc123",     // Required: DAT agent DID
  "chainId": 11155111,                             // Required: Ethereum chain ID
  "registryAddress": "0x2A8d...05b5"               // Required: Contract address
}
```

### Pagination

List endpoints support `?page=1&limit=20` query parameters.

---

## 13. Sync Worker Behavior

The background sync worker is the engine that keeps on-chain scores up to date.

### Lifecycle

```
Service starts → 60s delay → First sync cycle → Repeat every 5 minutes
```

### Each Sync Cycle

1. **Check configuration**: Skip if Ethereum not configured (graceful degradation)
2. **Acquire Redis lock**: `dat:bridge:sync:lock` (NX, 5-min expiry) — prevents concurrent runs
3. **Find stale mappings**: Agents with `lastSyncedAt` older than 5 minutes, or never synced
4. **For each mapping**:
   - Fetch current trust score from reputation service
   - Check if score changed by >= 5 points (configurable via `BRIDGE_SCORE_THRESHOLD`)
   - If first sync: call `registerAgent()` on-chain
   - If update: call `updateScore()` on-chain
5. **Log summary**: `synced=X, skipped=Y, failed=Z`
6. **Release lock**

### Exponential Backoff

When a sync fails, the mapping's `syncErrorCount` increments. The worker waits before retrying:

| Error Count | Wait Time | Total Elapsed |
|-------------|-----------|---------------|
| 1 | 2 minutes | 2 min |
| 2 | 4 minutes | 6 min |
| 3 | 8 minutes | 14 min |
| 4 | 16 minutes | 30 min |
| 5 | 32 minutes | 62 min |
| 6+ | 60 minutes (capped) | 2+ hours |

Formula: `min(2^errorCount * 60, 3600)` seconds

The error count resets to 0 on a successful sync.

### Score Threshold

Only score changes of 5+ points trigger a sync. This prevents:
- Unnecessary gas spending on tiny fluctuations
- Blockchain spam from frequent minor updates

Configure with `BRIDGE_SCORE_THRESHOLD` env var (default: 5).

---

## 14. Gas Management

### Estimated Gas Costs (Sepolia)

| Operation | Estimated Gas | Cost at 5 gwei |
|-----------|--------------|-----------------|
| `registerAgent()` | ~150,000 | ~0.00075 ETH |
| `updateScore()` | ~80,000 | ~0.0004 ETH |
| `batchUpdateScores()` (10 agents) | ~530,000 | ~0.00265 ETH |
| `batchUpdateScores()` (50 agents) | ~2,530,000 | ~0.01265 ETH |

### Gas Price Cache

The gas estimator caches prices in Redis (`dat:bridge:gas`, 30-second TTL) to avoid excessive RPC calls.

### Monitoring Wallet Balance

Check via API:
```bash
curl -s https://www.datops.ai/api/v1/bridge/status | python3 -c "
import json,sys
d=json.load(sys.stdin)
print('Balance:', d['data']['ethereum']['walletBalance'])
"
```

Or via the dashboard bridge page.

### Refilling the Wallet

When the balance gets low:
1. Get the wallet address from bridge status
2. Send more Sepolia ETH from a faucet to that address
3. No service restart needed — the bridge automatically uses the updated balance

---

## 15. Dashboard

The bridge management dashboard is available at:
```
https://www.datops.ai/pages/dashboard-bridge.html
```

### Features

| Section | What It Shows |
|---------|--------------|
| **Status Cards** | Ethereum network, connection status, wallet balance, mapping counts |
| **Gas Estimates** | Current gas prices, cost per operation (register, update, batch) |
| **Mappings Table** | Agent DIDs, sync status (synced/pending/failed), last synced score, errors |
| **Transaction History** | TX hashes (clickable Etherscan links), type (register/update), status, timestamps |

### Etherscan Links

The dashboard automatically generates correct Etherscan URLs based on the chain ID:

| Chain | Explorer |
|-------|----------|
| Sepolia (11155111) | `https://sepolia.etherscan.io` |
| Mainnet (1) | `https://etherscan.io` |
| Base Sepolia (84532) | `https://sepolia.basescan.org` |

### Auto-Refresh

The dashboard refreshes data every 30 seconds.

---

## 16. Database Schema

The bridge uses its own PostgreSQL database: `dat_erc8004` (routed through PgBouncer, pool size 3).

### Tables

#### `bridge_mappings`

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID (PK) | Mapping record ID |
| `agent_did` | String (unique) | DAT agent DID |
| `nft_token_id` | String? | On-chain token ID (null until first sync) |
| `eth_address` | String? | Optional Ethereum address |
| `registry_address` | String | Contract address |
| `chain_id` | Int | 11155111 (Sepolia), 1 (Mainnet) |
| `last_synced_score` | Float? | Last trust score synced to chain |
| `last_synced_at` | DateTime? | Timestamp of last successful sync |
| `sync_status` | String | `pending` / `synced` / `failed` / `paused` |
| `sync_error_count` | Int | Error counter for exponential backoff |
| `last_error` | String? | Last error message (500 char max) |

#### `bridge_transactions`

| Column | Type | Description |
|--------|------|-------------|
| `id` | UUID (PK) | Transaction record ID |
| `mapping_id` | UUID (FK) | References bridge_mappings |
| `tx_hash` | String? (unique) | Ethereum transaction hash |
| `tx_type` | String | `register` / `update_score` / `batch_update` |
| `status` | String | `pending` / `submitted` / `confirmed` / `failed` |
| `trust_score` | Float | Score at time of sync |
| `pillar_scores` | JSON? | `{ reliability, performance, compliance, security }` |
| `gas_price` | String? | Gas price used |
| `gas_used` | String? | Actual gas consumed |
| `gas_cost_wei` | String? | Total cost in wei |
| `block_number` | Int? | Ethereum block number |
| `confirmed_at` | DateTime? | When transaction was confirmed |

#### `bridge_config`

| Column | Type | Description |
|--------|------|-------------|
| `key` | String (PK) | Configuration key |
| `value` | JSON | Configuration value |

### Useful Queries

```sql
-- Mapping status summary
SELECT sync_status, COUNT(*) FROM bridge_mappings GROUP BY sync_status;

-- Recent failed syncs
SELECT agent_did, last_error, sync_error_count
FROM bridge_mappings WHERE sync_status = 'failed'
ORDER BY updated_at DESC LIMIT 10;

-- Gas costs per operation type
SELECT tx_type, COUNT(*),
  SUM(CAST(gas_cost_wei AS NUMERIC)) / 1e18 AS total_eth
FROM bridge_transactions WHERE status = 'confirmed'
GROUP BY tx_type;

-- Recent transactions
SELECT tx_hash, tx_type, status, trust_score, confirmed_at
FROM bridge_transactions ORDER BY created_at DESC LIMIT 20;
```

---

## 17. Environment Variables Reference

### Bridge Service (in VPS `.env`)

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ETHEREUM_RPC_URL` | For sync | — | Infura/Alchemy RPC endpoint |
| `ETHEREUM_PRIVATE_KEY` | For sync | — | Bridge wallet private key (0x-prefixed) |
| `ERC8004_REGISTRY_ADDRESS` | For sync | — | Deployed contract address |
| `REPUTATION_ADMIN_SECRET` | Yes | — | Shared admin secret (same as reputation service) |
| `BRIDGE_SYNC_INTERVAL` | No | `300000` | Sync interval in milliseconds (5 min) |
| `BRIDGE_BATCH_SIZE` | No | `50` | Max agents per batch sync |
| `BRIDGE_SCORE_THRESHOLD` | No | `5` | Min score change to trigger sync |

If `ETHEREUM_RPC_URL`, `ETHEREUM_PRIVATE_KEY`, or `ERC8004_REGISTRY_ADDRESS` are missing, the service runs in **graceful degradation mode** — all API endpoints work, but no on-chain operations are performed.

### Hardhat Deployment (in `contracts/dat-reputation-registry/.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `SEPOLIA_RPC_URL` | Yes | Sepolia RPC URL |
| `DEPLOYER_PRIVATE_KEY` | Yes | Private key (without 0x prefix) |
| `ETHERSCAN_API_KEY` | No | For contract source verification |

---

## 18. Monitoring & Logs

### View Logs

```bash
# Live logs
ssh root@<YOUR_VPS_IP> "docker logs dat-erc8004-bridge-service -f --tail=50"

# Last 100 lines
ssh root@<YOUR_VPS_IP> "docker logs dat-erc8004-bridge-service --tail=100"
```

### Key Log Messages

| Message | Meaning |
|---------|---------|
| `Ethereum configured: network=sepolia (11155111)` | Successfully connected to Ethereum |
| `Ethereum not configured. Bridge will run in read-only mode.` | Missing env vars |
| `[SyncWorker] Starting with 300s interval (60s delay)` | Background worker started |
| `[SyncWorker] Background sync worker started` | First sync cycle began (after 60s delay) |
| `[SyncWorker] Sync cycle: synced=1, skipped=2, failed=0` | Sync cycle completed |
| `Failed to fetch trust score for ...` | Reputation service unreachable |
| `Failed to load ERC-8004 contract ABI` | ABI JSON file missing in container |

### Health Check

```bash
curl -s https://www.datops.ai/api/v1/bridge/status | python3 -m json.tool
```

Check `configured: true` and `walletBalance > 0`.

---

## 19. Troubleshooting

### "Ethereum not configured" After Adding Env Vars

**Cause**: `docker compose restart` does not re-read `.env`. It reuses the environment from when the container was originally created.

**Fix**:
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d erc8004-bridge-service
# Must show "Recreated", not just "Started"
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### "Failed to load ERC-8004 contract ABI"

**Cause**: The ABI JSON file (`erc8004-abi.json`) isn't at the expected path inside the Docker container. The Dockerfile must copy `src/contracts/` to `dist/contracts/` in the runner stage.

**Fix**: Ensure this line exists in the Dockerfile:
```dockerfile
COPY --from=builder --chown=dat:nodejs /app/src/services/erc8004-bridge/src/contracts ./src/services/erc8004-bridge/dist/contracts
```
Then rebuild: `docker compose up -d --build erc8004-bridge-service`

### "SYNC_FAILED" on Manual Sync

**Possible causes**:
1. **Wallet has 0 ETH** — Check `walletBalance` in status endpoint. Refill from faucet.
2. **Reputation service unreachable** — The bridge fetches scores via internal HTTP. Check if reputation service is running: `docker ps | grep reputation`
3. **Contract not deployed** — Verify `ERC8004_REGISTRY_ADDRESS` is correct. Try reading from the contract directly via ethers.js.
4. **Wrong private key** — The wallet address in status must match the contract owner.

### Transaction Stuck as "pending"

Ethereum transactions can get stuck if gas price is too low. On Sepolia, this is rare. If it happens:
1. Wait — Sepolia blocks are fast (~12 seconds)
2. Check the tx on Etherscan
3. If stuck for > 5 minutes, the service will retry on the next sync cycle

### 502 Bad Gateway

**Cause**: nginx cached the old container IP. Always restart nginx after recreating any service container.

**Fix**:
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx
```

### Database Connection Errors

The bridge connects through PgBouncer (transaction-level pooling). If you see connection errors:
1. Check PgBouncer is running: `docker ps | grep pgbouncer`
2. Check the database exists: `docker exec dat-postgres psql -U postgres -c '\l' | grep erc8004`
3. Restart PgBouncer: `docker compose restart pgbouncer`

---

## 20. Mainnet Migration

When ready to move from Sepolia testnet to Ethereum mainnet:

### What Changes

| Item | Sepolia | Mainnet |
|------|---------|---------|
| RPC URL | `https://sepolia.infura.io/v3/...` | `https://mainnet.infura.io/v3/...` |
| Chain ID | 11155111 | 1 |
| ETH | Free test ETH | Real ETH (~$0.05-$0.50 per sync) |
| Etherscan | sepolia.etherscan.io | etherscan.io |
| Contract | Redeploy on mainnet | New address |

### Steps

1. **Deploy contract to mainnet**:
   - Add `mainnet` network to `hardhat.config.ts` (use `mainnet` RPC URL, chain ID 1)
   - Fund wallet with real ETH (~0.01 ETH for deployment)
   - Run: `npx hardhat run scripts/deploy.ts --network mainnet`

2. **Update VPS `.env`**:
   ```
   ETHEREUM_RPC_URL=https://mainnet.infura.io/v3/YOUR_PROJECT_ID
   ERC8004_REGISTRY_ADDRESS=0xNEW_MAINNET_ADDRESS
   # ETHEREUM_PRIVATE_KEY stays the same (same wallet)
   ```

3. **Recreate bridge service**: `docker compose up -d erc8004-bridge-service`

4. **Re-create mappings** with `chainId: 1` (mainnet mappings are separate from Sepolia)

### Cost Considerations

| Metric | Estimate |
|--------|----------|
| Contract deployment | ~$5-15 (one-time) |
| Register agent | ~$0.05-$0.20 each |
| Update score | ~$0.03-$0.10 each |
| 10 agents, daily updates | ~$10-$30/month |
| 100 agents, daily updates | ~$100-$300/month |

Costs vary significantly with Ethereum gas prices. The bridge's score threshold (5-point minimum change) reduces unnecessary transactions.

---

## 21. Key Files Reference

| File | Purpose |
|------|---------|
| **Smart Contract** | |
| `contracts/dat-reputation-registry/contracts/DATReputationRegistry.sol` | Solidity contract source |
| `contracts/dat-reputation-registry/test/DATReputationRegistry.test.ts` | 15 contract tests |
| `contracts/dat-reputation-registry/scripts/deploy.ts` | Deployment script |
| `contracts/dat-reputation-registry/hardhat.config.ts` | Network configuration (Sepolia) |
| `contracts/dat-reputation-registry/.env.example` | Env var template |
| **Bridge Service** | |
| `src/services/erc8004-bridge/src/index.ts` | Express app entry point |
| `src/services/erc8004-bridge/src/lib/ethereum.ts` | ethers.js client, wallet, contract instances |
| `src/services/erc8004-bridge/src/services/bridgeService.ts` | Core logic (register, update, fetch scores) |
| `src/services/erc8004-bridge/src/services/syncWorker.ts` | Background sync (5-min interval) |
| `src/services/erc8004-bridge/src/services/gasEstimator.ts` | Gas estimation + Redis cache |
| `src/services/erc8004-bridge/src/routes/bridge.ts` | Status, gas, sync endpoints |
| `src/services/erc8004-bridge/src/routes/mappings.ts` | Mapping CRUD endpoints |
| `src/services/erc8004-bridge/src/routes/transactions.ts` | Transaction history endpoint |
| `src/services/erc8004-bridge/src/contracts/erc8004-abi.json` | Contract ABI (loaded at runtime) |
| `src/services/erc8004-bridge/prisma/schema.prisma` | Database models |
| `src/services/erc8004-bridge/Dockerfile` | Multi-stage Docker build |
| **Infrastructure** | |
| `infrastructure/nginx/nginx.conf` | `/api/v1/bridge` routing to port 3017 |
| `infrastructure/pgbouncer/pgbouncer.ini` | `dat_erc8004` pool (size=3) |
| `infrastructure/postgres/init.sql` | `dat_erc8004` database creation |
| `docker-compose.prod.yml` | Production env vars + resource limits (256M/0.5CPU) |
| **Dashboard** | |
| `website/pages/dashboard-bridge.html` | Bridge management page |
| `website/js/dashboard-bridge.js` | Dashboard logic, auto-refresh, Etherscan links |
| `website/js/api.js` | `api.bridge` namespace (getStatus, getGas, etc.) |
| **SDKs** | |
| `sdks/javascript/src/resources/bridge.ts` | JS SDK bridge resource |
| `sdks/python/dat/client.py` | Python SDK `BridgeResource` |

---

## 22. Current Deployment

| Item | Value |
|------|-------|
| **Contract Address** | `0xYOUR_CONTRACT_ADDRESS` |
| **Network** | Sepolia testnet (chain ID 11155111) |
| **Bridge Wallet** | `0xYOUR_WALLET_ADDRESS` |
| **Etherscan** | https://sepolia.etherscan.io/address/0xYOUR_CONTRACT_ADDRESS |
| **Bridge Status** | https://www.datops.ai/api/v1/bridge/status |
| **Dashboard** | https://www.datops.ai/pages/dashboard-bridge.html |
| **First Agent Synced** | `did:dat:testnet:agent_22279c0070644a69` (Token #1, score 50.31) |
| **Deployed** | 15 February 2026 |
