#!/bin/bash
# ============================================================================
# DAT Platform — SDK Auth Gateway E2E Tests
# ============================================================================
#
# Tests the SDK Auth Gateway token translation layer:
#   - Agent registration (no auth required)
#   - Trust score query (API key auth + ownership)
#   - Signal reporting (API key auth + ownership)
#   - Heartbeat (API key auth + ownership)
#   - Missing API key → 401
#   - Invalid API key → 401
#   - Ownership violation → 403
#   - Python SDK header format (Authorization: Bearer)
#
# Usage:
#   ./scripts/test-sdk-auth-gateway.sh              # Test via localhost:8080
#   ./scripts/test-sdk-auth-gateway.sh --production  # Test via datops.ai
#
# Exit codes:
#   0 = All tests passed
#   1 = One or more tests failed
#
# ============================================================================

set -euo pipefail

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
DIM='\033[2m'
NC='\033[0m'

PASS=0
FAIL=0

# Parse arguments
MODE="localhost"
case "${1:-}" in
    --production) MODE="production" ;;
    --help|-h)
        echo "Usage: $0 [--production]"
        echo "  (default)     Test via localhost:8080"
        echo "  --production  Test via https://www.datops.ai"
        exit 0
        ;;
esac

if [ "$MODE" = "production" ]; then
    BASE_URL="https://www.datops.ai"
else
    BASE_URL="http://localhost:8080"
fi

SDK_URL="${BASE_URL}/api/v1/sdk"

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║          SDK Auth Gateway — E2E Test Suite                  ║${NC}"
echo -e "${CYAN}╠══════════════════════════════════════════════════════════════╣${NC}"
echo -e "${CYAN}║ Target: ${SDK_URL}$(printf '%*s' $((37 - ${#SDK_URL})) '')║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════════════════════╝${NC}"
echo ""

# ============================================================================
# Test Functions
# ============================================================================

assert_status() {
    local test_name="$1"
    local expected_status="$2"
    local actual_status="$3"
    local response_body="$4"

    if [ "$actual_status" = "$expected_status" ]; then
        echo -e "  ${GREEN}✓${NC} ${test_name} ${DIM}(HTTP ${actual_status})${NC}"
        PASS=$((PASS + 1))
        return 0
    else
        echo -e "  ${RED}✗${NC} ${test_name} ${DIM}(expected ${expected_status}, got ${actual_status})${NC}"
        echo -e "    ${DIM}Response: ${response_body:0:200}${NC}"
        FAIL=$((FAIL + 1))
        return 1
    fi
}

assert_json_field() {
    local test_name="$1"
    local json="$2"
    local field="$3"
    local expected="$4"

    local actual
    actual=$(echo "$json" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d${field})" 2>/dev/null || echo "__MISSING__")

    if [ "$actual" = "$expected" ]; then
        echo -e "  ${GREEN}✓${NC} ${test_name} ${DIM}(${field} = ${expected})${NC}"
        PASS=$((PASS + 1))
    else
        echo -e "  ${RED}✗${NC} ${test_name} ${DIM}(${field}: expected '${expected}', got '${actual}')${NC}"
        FAIL=$((FAIL + 1))
    fi
}

# ============================================================================
# Test 0: Discovery endpoint
# ============================================================================
echo -e "${BLUE}── Test 0: Discovery Endpoint ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" "${SDK_URL}/")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Discovery endpoint returns 200" "200" "$HTTP_CODE" "$BODY"

# ============================================================================
# Test 1: Register agent (no auth required)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 1: Register Agent (no auth) ──${NC}"

AGENT_NAME="sdk-e2e-test-$(date +%s)"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X POST "${SDK_URL}/agents" \
    -H "Content-Type: application/json" \
    -d "{
        \"name\": \"${AGENT_NAME}\",
        \"description\": \"SDK gateway E2E test agent\",
        \"version\": \"1.0.0\",
        \"providerOrgDid\": \"did:dat:testnet:org_sdk_default\",
        \"capabilities\": {
            \"protocols\": [\"dat/v1\"],
            \"actions\": [{\"name\": \"tool_call\", \"description\": \"Execute tools with trust enforcement\", \"riskLevel\": \"medium\"}],
            \"dataAccess\": [\"sdk-managed\"],
            \"externalServices\": [\"llm-provider\"]
        },
        \"endpoints\": {
            \"primary\": \"https://sdk.datops.ai/local\",
            \"healthCheck\": \"https://sdk.datops.ai/health\"
        }
    }")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Agent registration returns 201" "201" "$HTTP_CODE" "$BODY"

# Extract API key and DID from response
API_KEY=$(echo "$BODY" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('data',{}).get('apiKey',''))" 2>/dev/null || echo "")
AGENT_DID=$(echo "$BODY" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('data',{}).get('agentDid','') or d.get('data',{}).get('did',''))" 2>/dev/null || echo "")

if [ -z "$API_KEY" ] || [ -z "$AGENT_DID" ]; then
    echo -e "  ${RED}✗${NC} Failed to extract API key or DID from registration response"
    echo -e "    ${DIM}Response: ${BODY:0:300}${NC}"
    FAIL=$((FAIL + 1))
    echo ""
    echo -e "${RED}Cannot continue without API key and DID. Aborting.${NC}"
    exit 1
fi

echo -e "  ${DIM}API Key: ${API_KEY:0:12}...${NC}"
echo -e "  ${DIM}DID: ${AGENT_DID}${NC}"

# ============================================================================
# Test 2: Initialize reputation (API key auth)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 2: Initialize Reputation ──${NC}"

# Small delay to let Redis cache the key from registration
sleep 1

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X POST "${SDK_URL}/reputation/${AGENT_DID}/initialize" \
    -H "X-API-Key: ${API_KEY}" \
    -H "Content-Type: application/json" \
    -d "{\"agentDid\": \"${AGENT_DID}\", \"initialScore\": 50}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

# 200 (already exists) or 201 (created) are both valid
if [ "$HTTP_CODE" = "200" ] || [ "$HTTP_CODE" = "201" ]; then
    echo -e "  ${GREEN}✓${NC} Reputation init returns ${HTTP_CODE} ${DIM}(200 or 201 both valid)${NC}"
    PASS=$((PASS + 1))
else
    echo -e "  ${RED}✗${NC} Reputation init expected 200/201, got ${HTTP_CODE}"
    echo -e "    ${DIM}Response: ${BODY:0:200}${NC}"
    FAIL=$((FAIL + 1))
fi

# ============================================================================
# Test 3: Trust score query (X-API-Key header — TypeScript SDK format)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 3: Trust Score Query (X-API-Key header) ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X GET "${SDK_URL}/reputation/${AGENT_DID}" \
    -H "X-API-Key: ${API_KEY}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Trust query returns 200" "200" "$HTTP_CODE" "$BODY"

# ============================================================================
# Test 4: Report signal (API key auth)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 4: Report Signal ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X POST "${SDK_URL}/reputation/${AGENT_DID}/update" \
    -H "X-API-Key: ${API_KEY}" \
    -H "Content-Type: application/json" \
    -d "{\"event\": \"verification\", \"action\": \"e2e_test\", \"details\": {\"source\": \"sdk_e2e_test\"}, \"responseTime\": 100}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Signal report returns 200" "200" "$HTTP_CODE" "$BODY"

# ============================================================================
# Test 5: Heartbeat (API key auth)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 5: Heartbeat ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X POST "${SDK_URL}/reputation/${AGENT_DID}/heartbeat" \
    -H "X-API-Key: ${API_KEY}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Heartbeat returns 200" "200" "$HTTP_CODE" "$BODY"

# ============================================================================
# Test 6: Missing API key → 401
# ============================================================================
echo ""
echo -e "${BLUE}── Test 6: Missing API Key → 401 ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X GET "${SDK_URL}/reputation/${AGENT_DID}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Missing key returns 401" "401" "$HTTP_CODE" "$BODY"
assert_json_field "Error code is MISSING_API_KEY" "$BODY" "['error']" "MISSING_API_KEY"

# ============================================================================
# Test 7: Invalid API key → 401
# ============================================================================
echo ""
echo -e "${BLUE}── Test 7: Invalid API Key → 401 ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X GET "${SDK_URL}/reputation/${AGENT_DID}" \
    -H "X-API-Key: dat_invalid_key_12345")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Invalid key returns 401" "401" "$HTTP_CODE" "$BODY"
assert_json_field "Error code is INVALID_API_KEY" "$BODY" "['error']" "INVALID_API_KEY"

# ============================================================================
# Test 8: Ownership violation → 403
# ============================================================================
echo ""
echo -e "${BLUE}── Test 8: Ownership Violation → 403 ──${NC}"

FAKE_DID="did:dat:testnet:agent_0000000000000000"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X GET "${SDK_URL}/reputation/${FAKE_DID}" \
    -H "X-API-Key: ${API_KEY}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Ownership violation returns 403" "403" "$HTTP_CODE" "$BODY"
assert_json_field "Error code is OWNERSHIP_VIOLATION" "$BODY" "['error']" "OWNERSHIP_VIOLATION"

# ============================================================================
# Test 9: Python SDK header format (Authorization: Bearer)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 9: Python SDK Header Format (Bearer) ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X GET "${SDK_URL}/reputation/${AGENT_DID}" \
    -H "Authorization: Bearer ${API_KEY}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

assert_status "Bearer auth returns 200" "200" "$HTTP_CODE" "$BODY"

# ============================================================================
# Test 10: Self-verify (API key auth)
# ============================================================================
echo ""
echo -e "${BLUE}── Test 10: Self-Verify ──${NC}"

RESPONSE=$(curl -s -w "\n%{http_code}" \
    -X POST "${SDK_URL}/verification/agents/${AGENT_DID}/verify-direct" \
    -H "X-API-Key: ${API_KEY}" \
    -H "Content-Type: application/json" \
    -d "{\"verificationType\": \"self\", \"orgDid\": \"did:dat:testnet:org_example_00000000\", \"level\": \"basic\", \"notes\": \"SDK E2E test verification\"}")
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')

# Self-verify may return 200 or 409 (already verified) — both are OK
if [ "$HTTP_CODE" = "200" ] || [ "$HTTP_CODE" = "409" ]; then
    echo -e "  ${GREEN}✓${NC} Self-verify returns ${HTTP_CODE} ${DIM}(200 or 409 both valid)${NC}"
    PASS=$((PASS + 1))
else
    echo -e "  ${RED}✗${NC} Self-verify expected 200 or 409, got ${HTTP_CODE}"
    echo -e "    ${DIM}Response: ${BODY:0:200}${NC}"
    FAIL=$((FAIL + 1))
fi

# ============================================================================
# Summary
# ============================================================================
echo ""
TOTAL=$((PASS + FAIL))
echo -e "${CYAN}══════════════════════════════════════════════════════════════${NC}"
if [ $FAIL -eq 0 ]; then
    echo -e "${GREEN}  All ${TOTAL} tests passed ✓${NC}"
else
    echo -e "${RED}  ${FAIL}/${TOTAL} tests failed ✗${NC}"
fi
echo -e "${CYAN}══════════════════════════════════════════════════════════════${NC}"
echo ""

exit $FAIL
