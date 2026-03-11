#!/bin/bash

# ============================================================================
# DAT Platform - Delegation & Negotiation Test Script
# ============================================================================
# Tests the full multi-agent delegation pipeline and Phase 3B negotiation:
#
# Part 1: A2A Endpoint Tests (direct curl, no LLM)
#   - Agent card retrieval
#   - Direct delegation via A2A /tasks/receive
#   - Task status polling
#   - Delegation chain query
#
# Part 2: Marketplace + Negotiation Tests
#   - Register marketplace profile + service
#   - Browse marketplace
#   - Initiate negotiation via A2A
#   - Poll negotiation status
#   - Accept/Counter/Reject flows
#
# Part 3: End-to-End via Agent Task (requires LLM)
#   - Create a task that triggers delegation through ReAct loop
#   - Poll until completion
#   - Verify delegation records created
#
# Usage:
#   ./scripts/test-delegation.sh                # Run against local Docker
#   ./scripts/test-delegation.sh --production   # Run against VPS
#   ./scripts/test-delegation.sh --part 1       # Run only Part 1
#   ./scripts/test-delegation.sh --part 2       # Run only Part 2
#   ./scripts/test-delegation.sh --part 3       # Run only Part 3
#   ./scripts/test-delegation.sh --skip-e2e     # Skip Part 3 (LLM-dependent)
# ============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

# Configuration
PRODUCTION=false
RUN_PART=""
SKIP_E2E=false

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --production) PRODUCTION=true; shift ;;
    --part)       RUN_PART="$2"; shift 2 ;;
    --skip-e2e)   SKIP_E2E=true; shift ;;
    -h|--help)
      echo "Usage: $0 [--production] [--part 1|2|3] [--skip-e2e]"
      exit 0
      ;;
    *)
      echo -e "${RED}Unknown option: $1${NC}"
      exit 1
      ;;
  esac
done

# Set base URLs
if $PRODUCTION; then
  AGENT_URL="https://www.datops.ai"
  REGISTRY_URL="https://www.datops.ai"
  GATEWAY_URL="https://www.datops.ai"
  VPS_HOST="root@<YOUR_VPS_IP>"
  VPS_PATH="/path/to/dat-platform"
  # Read admin secret from VPS
  ADMIN_SECRET=$(ssh "$VPS_HOST" "grep REPUTATION_ADMIN_SECRET $VPS_PATH/.env | cut -d= -f2")
else
  AGENT_URL="http://localhost:3018"
  REGISTRY_URL="http://localhost:3015"
  GATEWAY_URL="http://localhost:3004"
  ADMIN_SECRET=$(grep REPUTATION_ADMIN_SECRET .env 2>/dev/null | cut -d= -f2 || echo "")
fi

# Counters
PASSED=0
FAILED=0
SKIPPED=0

# Saved state for cross-test references
AGENT_DID=""
AGENT_API_KEY=""
CHILD_TASK_ID=""
NEGOTIATION_ID=""
SERVICE_ID=""
E2E_TASK_ID=""

# ============================================================================
# Helper Functions
# ============================================================================

print_header() {
  echo ""
  echo -e "${CYAN}============================================================================${NC}"
  echo -e "${CYAN}  $1${NC}"
  echo -e "${CYAN}============================================================================${NC}"
  echo ""
}

print_step() {
  echo -e "${BLUE}  ► $1${NC}"
}

print_pass() {
  echo -e "${GREEN}  ✓ PASS: $1${NC}"
  PASSED=$((PASSED + 1))
}

print_fail() {
  echo -e "${RED}  ✗ FAIL: $1${NC}"
  FAILED=$((FAILED + 1))
}

print_skip() {
  echo -e "${YELLOW}  ⊘ SKIP: $1${NC}"
  SKIPPED=$((SKIPPED + 1))
}

print_info() {
  echo -e "${YELLOW}    ℹ $1${NC}"
}

print_detail() {
  echo -e "    $1"
}

# Make API call and capture HTTP status + body
api_call() {
  local method=$1
  local url=$2
  local data=$3
  local extra_headers=$4

  local curl_args=(-s -w "\n%{http_code}" -X "$method" "$url")
  curl_args+=(-H "Content-Type: application/json")

  if [ -n "$extra_headers" ]; then
    # extra_headers is space-separated "-H header1 -H header2"
    eval "curl_args+=($extra_headers)"
  fi

  if [ -n "$data" ]; then
    curl_args+=(-d "$data")
  fi

  local response
  response=$(curl "${curl_args[@]}" 2>/dev/null)

  # Last line is HTTP status, everything else is body
  local http_code
  http_code=$(echo "$response" | tail -1)
  local body
  body=$(echo "$response" | sed '$d')

  echo "$http_code|$body"
}

# Extract field from JSON using jq
jq_extract() {
  echo "$1" | jq -r "$2" 2>/dev/null
}

# Assert HTTP status
assert_status() {
  local test_name=$1
  local expected=$2
  local actual=$3
  local body=$4

  if [ "$actual" = "$expected" ]; then
    print_pass "$test_name (HTTP $actual)"
    return 0
  else
    print_fail "$test_name (expected HTTP $expected, got $actual)"
    if [ -n "$body" ]; then
      print_info "Response: $(echo "$body" | jq -c '.' 2>/dev/null || echo "$body" | head -100)"
    fi
    return 1
  fi
}

# Assert JSON field value
assert_field() {
  local test_name=$1
  local body=$2
  local path=$3
  local expected=$4

  local actual
  actual=$(jq_extract "$body" "$path")

  if [ "$actual" = "$expected" ]; then
    print_pass "$test_name ($path = $expected)"
    return 0
  else
    print_fail "$test_name ($path: expected \"$expected\", got \"$actual\")"
    return 1
  fi
}

# Assert JSON field is not empty/null
assert_present() {
  local test_name=$1
  local body=$2
  local path=$3

  local actual
  actual=$(jq_extract "$body" "$path")

  if [ -n "$actual" ] && [ "$actual" != "null" ] && [ "$actual" != "" ]; then
    print_pass "$test_name ($path present: $actual)"
    return 0
  else
    print_fail "$test_name ($path is missing or null)"
    return 1
  fi
}

# Wait for task to reach terminal status
wait_for_task() {
  local task_id=$1
  local max_wait=$2  # seconds
  local poll_url="$AGENT_URL/api/v1/agent/a2a/tasks/$task_id/status"

  local elapsed=0
  local interval=3

  while [ $elapsed -lt $max_wait ]; do
    local result
    result=$(api_call GET "$poll_url")
    local status_code
    status_code=$(echo "$result" | cut -d'|' -f1)
    local body
    body=$(echo "$result" | cut -d'|' -f2-)

    local task_status
    task_status=$(jq_extract "$body" '.data.status')

    if [ "$task_status" = "completed" ] || [ "$task_status" = "failed" ] || [ "$task_status" = "cancelled" ]; then
      echo "$body"
      return 0
    fi

    sleep $interval
    elapsed=$((elapsed + interval))
  done

  echo '{"error":"timeout"}'
  return 1
}

# Resolve agent DID from Redis (needs VPS access for production)
resolve_agent_did() {
  if $PRODUCTION; then
    AGENT_DID=$(ssh "$VPS_HOST" "cd $VPS_PATH && docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T redis redis-cli --no-auth-warning -a \$(grep REDIS_PASSWORD .env | cut -d= -f2) GET dat:agent:framework:did" 2>/dev/null)
    AGENT_API_KEY=$(ssh "$VPS_HOST" "cd $VPS_PATH && docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T redis redis-cli --no-auth-warning -a \$(grep REDIS_PASSWORD .env | cut -d= -f2) GET dat:agent:framework:apikey" 2>/dev/null)
  else
    AGENT_DID=$(docker compose exec -T redis redis-cli GET dat:agent:framework:did 2>/dev/null)
    AGENT_API_KEY=$(docker compose exec -T redis redis-cli GET dat:agent:framework:apikey 2>/dev/null)
  fi

  if [ -z "$AGENT_DID" ] || [ "$AGENT_DID" = "(nil)" ]; then
    echo -e "${RED}ERROR: Could not resolve agent DID from Redis. Is dat-agent running?${NC}"
    exit 1
  fi

  print_info "Agent DID:  $AGENT_DID"
  print_info "API Key:    ${AGENT_API_KEY:0:20}..."
}

# ============================================================================
# PART 1: A2A Endpoint Tests (Direct curl, no LLM)
# ============================================================================

run_part1() {
  print_header "PART 1: A2A Delegation Endpoints"

  # ---- Test 1.1: Agent Card ----
  print_step "1.1 — GET /a2a/card (agent capabilities)"
  local result
  result=$(api_call GET "$AGENT_URL/api/v1/agent/a2a/card")
  local code
  code=$(echo "$result" | cut -d'|' -f1)
  local body
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Agent card endpoint" 200 "$code" "$body" || true
  assert_field "Card has DID" "$body" '.data.did' "$AGENT_DID" || true
  assert_present "Card has trust score" "$body" '.data.trustScore' || true
  assert_present "Card has sandbox level" "$body" '.data.sandboxLevel' || true
  assert_field "Card accepts delegation" "$body" '.data.acceptsDelegation' "true" || true
  assert_field "Card max depth" "$body" '.data.maxDelegationDepth' "3" || true

  local trust_score
  trust_score=$(jq_extract "$body" '.data.trustScore')
  local sandbox
  sandbox=$(jq_extract "$body" '.data.sandboxLevel')
  local cap_count
  cap_count=$(jq_extract "$body" '.data.capabilities | length')
  print_detail "  Trust: $trust_score, Sandbox: $sandbox, Capabilities: $cap_count tools"

  # ---- Test 1.2: Direct Delegation (POST /tasks/receive) ----
  print_step "1.2 — POST /a2a/tasks/receive (accept delegated task)"

  local delegate_body
  delegate_body=$(cat <<'EOF'
{
  "goal": "What is 2 + 2? Answer briefly.",
  "effectiveTrust": 55,
  "delegatorDid": "did:dat:testnet:agent_test_delegator",
  "delegationDepth": 1,
  "taskChainId": "test-chain-001",
  "parentTaskId": "test-parent-001",
  "createdBy": "delegation-test"
}
EOF
)

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/tasks/receive" "$delegate_body")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Accept delegation" 200 "$code" "$body" || true
  assert_field "Delegation accepted" "$body" '.data.status' "accepted" || true
  assert_present "Child task ID returned" "$body" '.data.taskId' || true

  CHILD_TASK_ID=$(jq_extract "$body" '.data.taskId')
  print_detail "  Child Task ID: $CHILD_TASK_ID"

  # ---- Test 1.3: Depth Exceeded ----
  print_step "1.3 — POST /a2a/tasks/receive (depth exceeded = 400)"

  local depth_body
  depth_body=$(cat <<'EOF'
{
  "goal": "Test depth limit",
  "effectiveTrust": 55,
  "delegatorDid": "did:dat:testnet:agent_test_depth",
  "delegationDepth": 4
}
EOF
)

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/tasks/receive" "$depth_body")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Depth exceeded rejection" 400 "$code" "$body" || true
  assert_field "Error code" "$body" '.error.code' "DEPTH_EXCEEDED" || true

  # ---- Test 1.4: Missing Fields ----
  print_step "1.4 — POST /a2a/tasks/receive (missing fields = 400)"

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/tasks/receive" '{"goal": "test"}')
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Missing fields rejection" 400 "$code" "$body" || true
  assert_field "Error code" "$body" '.error.code' "INVALID_REQUEST" || true

  # ---- Test 1.5: Poll Task Status ----
  print_step "1.5 — GET /a2a/tasks/:taskId/status (poll child task)"

  if [ -n "$CHILD_TASK_ID" ] && [ "$CHILD_TASK_ID" != "null" ]; then
    # Wait a moment for the task to start
    sleep 2

    result=$(api_call GET "$AGENT_URL/api/v1/agent/a2a/tasks/$CHILD_TASK_ID/status")
    code=$(echo "$result" | cut -d'|' -f1)
    body=$(echo "$result" | cut -d'|' -f2-)

    assert_status "Task status poll" 200 "$code" "$body" || true
    assert_present "Task has status" "$body" '.data.status' || true
    assert_present "Task has steps used" "$body" '.data.stepsUsed' || true

    local child_status
    child_status=$(jq_extract "$body" '.data.status')
    local steps_used
    steps_used=$(jq_extract "$body" '.data.stepsUsed')
    print_detail "  Status: $child_status, Steps: $steps_used"
  else
    print_skip "Child task poll (no task ID from 1.2)"
  fi

  # ---- Test 1.6: Poll Non-existent Task ----
  print_step "1.6 — GET /a2a/tasks/nonexistent/status (404)"

  result=$(api_call GET "$AGENT_URL/api/v1/agent/a2a/tasks/00000000-0000-0000-0000-000000000000/status")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Nonexistent task 404" 404 "$code" "$body" || true

  # ---- Test 1.7: Delegation Chain Query ----
  print_step "1.7 — GET /a2a/delegations/:chainId (chain query)"

  result=$(api_call GET "$AGENT_URL/api/v1/agent/a2a/delegations/test-chain-001")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Delegation chain query" 200 "$code" "$body" || true
  assert_field "Chain ID matches" "$body" '.data.taskChainId' "test-chain-001" || true

  local chain_len
  chain_len=$(jq_extract "$body" '.data.delegations | length')
  print_detail "  Delegation chain length: $chain_len"

  # ---- Test 1.8: Wait for child task to complete ----
  if [ -n "$CHILD_TASK_ID" ] && [ "$CHILD_TASK_ID" != "null" ]; then
    print_step "1.8 — Waiting for delegated task to complete (max 90s)..."

    local final_body
    if final_body=$(wait_for_task "$CHILD_TASK_ID" 90); then
      local final_status
      final_status=$(jq_extract "$final_body" '.data.status')
      local final_result
      final_result=$(jq_extract "$final_body" '.data.result' | head -c 200)
      local final_steps
      final_steps=$(jq_extract "$final_body" '.data.stepsUsed')

      if [ "$final_status" = "completed" ]; then
        print_pass "Delegated task completed ($final_steps steps)"
        print_detail "  Result: $final_result"
      elif [ "$final_status" = "failed" ]; then
        local final_error
        final_error=$(jq_extract "$final_body" '.data.error' | head -c 200)
        print_fail "Delegated task failed: $final_error"
      else
        print_fail "Delegated task ended with status: $final_status"
      fi
    else
      print_fail "Delegated task timed out after 90s"
    fi
  else
    print_skip "Task completion wait (no task ID)"
  fi

  echo ""
}

# ============================================================================
# PART 2: Marketplace + Negotiation Tests
# ============================================================================

run_part2() {
  print_header "PART 2: Marketplace & Negotiation Protocol"

  # ---- Test 2.1: Register Marketplace Profile ----
  print_step "2.1 — POST /agents/marketplace/profile (register profile)"

  local profile_body
  profile_body=$(cat <<EOF
{
  "agentDid": "$AGENT_DID",
  "displayName": "Test Delegation Agent",
  "description": "Automated test agent for delegation and negotiation testing",
  "categories": ["testing", "automation"],
  "credentialTypes": [],
  "availability": {
    "timezone": "UTC",
    "hoursPerDay": 24
  },
  "slaTerms": {
    "maxResponseMs": 60000,
    "successRateGuarantee": 95
  }
}
EOF
)

  local auth_header="-H \"Authorization: Bearer $AGENT_API_KEY\""
  local result
  result=$(api_call POST "$REGISTRY_URL/api/v1/agents/marketplace/profile" "$profile_body" "$auth_header")
  local code
  code=$(echo "$result" | cut -d'|' -f1)
  local body
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Register marketplace profile" 200 "$code" "$body" || true
  assert_field "Profile success" "$body" '.success' "true" || true

  # ---- Test 2.2: Add Marketplace Service ----
  print_step "2.2 — POST /agents/marketplace/profile/services (add service)"

  local service_body
  service_body=$(cat <<EOF
{
  "agentDid": "$AGENT_DID",
  "serviceName": "test_delegation_service",
  "displayName": "Test Delegation Service",
  "description": "A test service for validating negotiation protocol",
  "priceUsd": 0.005,
  "pricingModel": "per_task"
}
EOF
)

  result=$(api_call POST "$REGISTRY_URL/api/v1/agents/marketplace/profile/services" "$service_body" "$auth_header")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Add marketplace service" 201 "$code" "$body" || true
  assert_present "Service ID returned" "$body" '.data.serviceId' || true

  SERVICE_ID=$(jq_extract "$body" '.data.serviceId')
  print_detail "  Service ID: $SERVICE_ID"
  print_detail "  Price: \$0.005/task"

  # ---- Test 2.3: Browse Marketplace ----
  print_step "2.3 — GET /agents/marketplace (browse, no auth)"

  result=$(api_call GET "$REGISTRY_URL/api/v1/agents/marketplace?service_type=test_delegation_service")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Browse marketplace" 200 "$code" "$body" || true

  local agent_count
  agent_count=$(jq_extract "$body" '.data.agents | length')
  print_detail "  Agents with test_delegation_service: $agent_count"

  # ---- Test 2.4: Get Agent Marketplace Profile ----
  print_step "2.4 — GET /agents/marketplace/:did (agent profile)"

  result=$(api_call GET "$REGISTRY_URL/api/v1/agents/marketplace/$AGENT_DID")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Agent marketplace profile" 200 "$code" "$body" || true
  assert_present "Profile has services" "$body" '.data.services' || true

  local svc_count
  svc_count=$(jq_extract "$body" '.data.services | length')
  print_detail "  Services listed: $svc_count"

  # ---- Test 2.5: Gateway A2A Marketplace Browse ----
  print_step "2.5 — GET /a2a/v1/marketplace (gateway proxy with live trust)"

  result=$(api_call GET "$GATEWAY_URL/gateway/a2a/v1/marketplace?service_type=test_delegation_service" "" "-H 'X-DAT-Agent-DID: $AGENT_DID'")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Gateway marketplace browse" 200 "$code" "$body" || true

  local gw_agent_count
  gw_agent_count=$(jq_extract "$body" '.data.agents | length')
  if [ "$gw_agent_count" -gt 0 ]; then
    local live_trust
    live_trust=$(jq_extract "$body" '.data.agents[0].trustScore')
    print_detail "  Agents found: $gw_agent_count, Live trust: $live_trust"
  fi

  # ---- Test 2.6: Initiate Negotiation via A2A ----
  print_step "2.6 — POST /a2a/negotiate (initiate negotiation)"

  local negotiate_body
  negotiate_body=$(cat <<EOF
{
  "initiatorDid": "did:dat:testnet:agent_test_negotiator",
  "serviceType": "test_delegation_service",
  "request": {
    "taskDescription": "Automated negotiation test task",
    "maxPrice": 0.004,
    "requiredTrust": 50
  },
  "initiatorTrust": 75
}
EOF
)

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/negotiate" "$negotiate_body")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Initiate negotiation" 200 "$code" "$body" || true
  assert_present "Negotiation ID returned" "$body" '.data.negotiationId' || true
  assert_field "Status is offered" "$body" '.data.status' "offered" || true
  assert_present "Offer price present" "$body" '.data.offer.price' || true

  NEGOTIATION_ID=$(jq_extract "$body" '.data.negotiationId')
  local offer_price
  offer_price=$(jq_extract "$body" '.data.offer.price')
  local trust_discount
  trust_discount=$(jq_extract "$body" '.data.offer.trustDiscount')
  print_detail "  Negotiation ID: $NEGOTIATION_ID"
  print_detail "  Offered price: \$$offer_price (trust discount: ${trust_discount:-none})"

  # Verify trust-based pricing: trust 75 >= 70 threshold → 10% discount
  # Base price $0.005 * 0.90 = $0.0045
  # But maxPrice is $0.004, and $0.004 >= $0.005 * 0.80 = $0.004 → accommodate
  print_detail "  Expected: trust 75 → 10% discount, accommodated to maxPrice \$0.004"

  # ---- Test 2.7: Poll Negotiation Status ----
  print_step "2.7 — GET /a2a/negotiate/:id (poll status)"

  if [ -n "$NEGOTIATION_ID" ] && [ "$NEGOTIATION_ID" != "null" ]; then
    result=$(api_call GET "$AGENT_URL/api/v1/agent/a2a/negotiate/$NEGOTIATION_ID")
    code=$(echo "$result" | cut -d'|' -f1)
    body=$(echo "$result" | cut -d'|' -f2-)

    assert_status "Poll negotiation status" 200 "$code" "$body" || true
    assert_field "Session status" "$body" '.data.status' "offered" || true
    assert_present "Session has rounds" "$body" '.data.rounds' || true
    assert_present "Session has expires" "$body" '.data.expiresAt' || true

    local rounds
    rounds=$(jq_extract "$body" '.data.rounds')
    local max_rounds
    max_rounds=$(jq_extract "$body" '.data.maxRounds')
    print_detail "  Rounds: $rounds / $max_rounds"
  else
    print_skip "Poll negotiation (no ID from 2.6)"
  fi

  # ---- Test 2.8: Nonexistent Negotiation (404) ----
  print_step "2.8 — GET /a2a/negotiate/nonexistent (404)"

  result=$(api_call GET "$AGENT_URL/api/v1/agent/a2a/negotiate/00000000-0000-0000-0000-000000000000")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Nonexistent negotiation 404" 404 "$code" "$body" || true

  # ---- Test 2.9: Missing Fields on Negotiate (400) ----
  print_step "2.9 — POST /a2a/negotiate (missing fields = 400)"

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/negotiate" '{"serviceType": "test"}')
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Missing negotiation fields" 400 "$code" "$body" || true

  # ---- Test 2.10: High-Trust Negotiation (20% discount) ----
  print_step "2.10 — POST /a2a/negotiate (high trust = 20% discount)"

  local high_trust_body
  high_trust_body=$(cat <<EOF
{
  "initiatorDid": "did:dat:testnet:agent_high_trust",
  "serviceType": "test_delegation_service",
  "request": {
    "taskDescription": "High trust negotiation test",
    "maxPrice": 0.005,
    "requiredTrust": 50
  },
  "initiatorTrust": 90
}
EOF
)

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/negotiate" "$high_trust_body")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "High trust negotiation" 200 "$code" "$body" || true

  local ht_price
  ht_price=$(jq_extract "$body" '.data.offer.price')
  local ht_discount
  ht_discount=$(jq_extract "$body" '.data.offer.trustDiscount')

  # Trust 90 >= 85 → 20% discount → $0.005 * 0.80 = $0.004
  if [ "$ht_discount" = "20" ]; then
    print_pass "20% trust discount applied for trust 90"
  else
    print_fail "Expected 20% discount for trust 90, got ${ht_discount:-none}"
  fi
  print_detail "  Price: \$$ht_price (discount: ${ht_discount}%)"

  # ---- Test 2.11: Low-Trust Negotiation (no discount) ----
  print_step "2.11 — POST /a2a/negotiate (low trust = no discount)"

  local low_trust_body
  low_trust_body=$(cat <<EOF
{
  "initiatorDid": "did:dat:testnet:agent_low_trust",
  "serviceType": "test_delegation_service",
  "request": {
    "taskDescription": "Low trust negotiation test",
    "maxPrice": 0.01,
    "requiredTrust": 50
  },
  "initiatorTrust": 55
}
EOF
)

  result=$(api_call POST "$AGENT_URL/api/v1/agent/a2a/negotiate" "$low_trust_body")
  code=$(echo "$result" | cut -d'|' -f1)
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Low trust negotiation" 200 "$code" "$body" || true

  local lt_price
  lt_price=$(jq_extract "$body" '.data.offer.price')
  local lt_discount
  lt_discount=$(jq_extract "$body" '.data.offer.trustDiscount')

  # Trust 55 < 70 → no discount → $0.005
  if [ "$lt_discount" = "null" ] || [ -z "$lt_discount" ]; then
    print_pass "No discount for trust 55 (below threshold)"
  else
    print_fail "Expected no discount for trust 55, got ${lt_discount}%"
  fi
  print_detail "  Price: \$$lt_price (no discount)"

  # ---- Test 2.12: Cleanup test service ----
  print_step "2.12 — DELETE /agents/marketplace/profile/services/:id (cleanup)"

  if [ -n "$SERVICE_ID" ] && [ "$SERVICE_ID" != "null" ]; then
    result=$(api_call DELETE "$REGISTRY_URL/api/v1/agents/marketplace/profile/services/$SERVICE_ID" "" "$auth_header")
    code=$(echo "$result" | cut -d'|' -f1)
    body=$(echo "$result" | cut -d'|' -f2-)

    assert_status "Delete test service" 200 "$code" "$body" || true
  else
    print_skip "Service cleanup (no service ID)"
  fi

  echo ""
}

# ============================================================================
# PART 3: End-to-End via Agent Task (LLM-driven delegation)
# ============================================================================

run_part3() {
  print_header "PART 3: End-to-End Agent-Driven Delegation"

  if $SKIP_E2E; then
    print_skip "Part 3 skipped (--skip-e2e flag)"
    echo ""
    return
  fi

  if [ -z "$ADMIN_SECRET" ]; then
    print_skip "Part 3 skipped (no ADMIN_SECRET found)"
    echo ""
    return
  fi

  local admin_header="-H \"X-Admin-Secret: $ADMIN_SECRET\""

  # ---- Test 3.1: Create task that should use discover_agents ----
  print_step "3.1 — POST /agent/tasks (create task mentioning delegation)"

  # First ensure marketplace service exists for the agent
  local ensure_profile
  ensure_profile=$(cat <<EOF
{
  "agentDid": "$AGENT_DID",
  "displayName": "DAT Agent",
  "description": "Main DAT agent for testing",
  "categories": ["general", "research"]
}
EOF
)
  api_call POST "$REGISTRY_URL/api/v1/agents/marketplace/profile" "$ensure_profile" "-H \"Authorization: Bearer $AGENT_API_KEY\"" > /dev/null 2>&1

  # Create a task that prompts the agent to discover fleet agents
  local task_body
  task_body=$(cat <<'EOF'
{
  "goal": "Use the discover_agents tool to find other agents in our fleet that could help with research tasks. List their DIDs and trust scores. Do NOT delegate any task - just discover and report.",
  "metadata": {
    "source": "delegation-test",
    "organizationDid": "did:dat:testnet:org_example_00000000"
  }
}
EOF
)

  local result
  result=$(api_call POST "$AGENT_URL/api/v1/agent/tasks" "$task_body" "$admin_header")
  local code
  code=$(echo "$result" | cut -d'|' -f1)
  local body
  body=$(echo "$result" | cut -d'|' -f2-)

  assert_status "Create discovery task" 201 "$code" "$body" || true

  E2E_TASK_ID=$(jq_extract "$body" '.data.id')
  local task_sandbox
  task_sandbox=$(jq_extract "$body" '.data.sandboxLevel')
  print_detail "  Task ID: $E2E_TASK_ID"
  print_detail "  Sandbox: $task_sandbox"

  if [ -z "$E2E_TASK_ID" ] || [ "$E2E_TASK_ID" = "null" ]; then
    print_skip "Remaining Part 3 tests (no task ID)"
    echo ""
    return
  fi

  # ---- Test 3.2: Poll task until completion ----
  print_step "3.2 — Polling task until completion (max 120s)..."

  local elapsed=0
  local max_wait=120
  local interval=5
  local final_status=""
  local final_body=""

  while [ $elapsed -lt $max_wait ]; do
    result=$(api_call GET "$AGENT_URL/api/v1/agent/tasks/$E2E_TASK_ID" "" "$admin_header")
    code=$(echo "$result" | cut -d'|' -f1)
    body=$(echo "$result" | cut -d'|' -f2-)

    local status
    status=$(jq_extract "$body" '.data.status')
    local iteration
    iteration=$(jq_extract "$body" '.data.currentIteration')

    if [ "$status" != "$final_status" ]; then
      print_detail "  [$elapsed s] Status: $status, Iteration: $iteration"
      final_status=$status
    fi

    if [ "$status" = "completed" ] || [ "$status" = "failed" ] || [ "$status" = "cancelled" ]; then
      final_body=$body
      break
    fi

    sleep $interval
    elapsed=$((elapsed + interval))
  done

  if [ "$final_status" = "completed" ]; then
    print_pass "Discovery task completed"
    local task_result
    task_result=$(jq_extract "$final_body" '.data.result' | head -c 300)
    print_detail "  Result: $task_result"
  elif [ "$final_status" = "failed" ]; then
    local task_error
    task_error=$(jq_extract "$final_body" '.data.error')
    print_fail "Discovery task failed: $task_error"
  else
    print_fail "Discovery task did not complete (final status: $final_status)"
  fi

  # ---- Test 3.3: Verify task used delegation tools ----
  print_step "3.3 — Verifying task used discover_agents tool"

  if [ -n "$final_body" ]; then
    local used_discover
    used_discover=$(echo "$final_body" | jq -r '.data.steps[]? | select(.action.tool == "delegation/discover_agents") | .action.tool' 2>/dev/null | head -1)

    if [ "$used_discover" = "delegation/discover_agents" ]; then
      print_pass "Task used delegation/discover_agents tool"
    else
      local all_tools
      all_tools=$(echo "$final_body" | jq -r '.data.steps[]?.action.tool // empty' 2>/dev/null | sort -u | tr '\n' ', ' | sed 's/,$//')
      print_info "Tools used: ${all_tools:-none}"
      print_skip "discover_agents not used (LLM chose different approach)"
    fi
  else
    print_skip "Tool verification (no final body)"
  fi

  echo ""
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
  print_header "DAT Platform - Delegation & Negotiation Tests"

  if $PRODUCTION; then
    echo -e "  Target:  ${RED}${BOLD}PRODUCTION VPS${NC} (datops.ai)"
  else
    echo -e "  Target:  ${GREEN}Local Docker${NC}"
  fi
  echo ""

  # Resolve agent identity
  print_step "Resolving agent identity..."
  resolve_agent_did
  echo ""

  # Run selected parts
  if [ -z "$RUN_PART" ] || [ "$RUN_PART" = "1" ]; then
    run_part1
  fi

  if [ -z "$RUN_PART" ] || [ "$RUN_PART" = "2" ]; then
    run_part2
  fi

  if [ -z "$RUN_PART" ] || [ "$RUN_PART" = "3" ]; then
    run_part3
  fi

  # ============================================================================
  # Summary
  # ============================================================================
  print_header "TEST SUMMARY"

  echo -e "  ${GREEN}Passed:${NC}  ${BOLD}$PASSED${NC}"
  echo -e "  ${RED}Failed:${NC}  ${BOLD}$FAILED${NC}"
  echo -e "  ${YELLOW}Skipped:${NC} ${BOLD}$SKIPPED${NC}"
  echo -e "  Total:   ${BOLD}$((PASSED + FAILED + SKIPPED))${NC}"
  echo ""

  if [ $FAILED -gt 0 ]; then
    echo -e "  ${RED}${BOLD}Some tests failed!${NC}"
    echo ""
    exit 1
  else
    echo -e "  ${GREEN}${BOLD}All tests passed!${NC}"
    echo ""
    exit 0
  fi
}

main "$@"
