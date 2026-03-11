#!/bin/bash
# ============================================================================
# DAT Platform - Agent Verification Test Script
# Tests the complete agent lifecycle: registration, verification, and operations
# ============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

# Configuration
BASE_URL="${DAT_BASE_URL:-http://localhost:8080}"
REPORT_DIR="${REPORT_DIR:-./reports}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
REPORT_FILE="${REPORT_DIR}/agent_verification_${TIMESTAMP}.md"

# Test data
TEST_ORG_NAME="Test Organization ${TIMESTAMP}"
TEST_AGENT_NAME="Test Agent ${TIMESTAMP}"
TEST_EMAIL="test_${TIMESTAMP}@example.com"
TEST_PASSWORD="SecurePass123!"

# Store credentials
ORG_API_KEY=""
ORG_DID=""
AGENT_DID=""
AGENT_API_KEY=""

# Counters
PASSED=0
FAILED=0

# ============================================================================
# Helper Functions
# ============================================================================

log_header() {
    echo -e "\n${BLUE}========================================${NC}"
    echo -e "${BLUE}$1${NC}"
    echo -e "${BLUE}========================================${NC}"
}

log_step() {
    echo -e "\n${CYAN}→ $1${NC}"
}

log_pass() {
    echo -e "${GREEN}✓ PASS:${NC} $1"
    ((PASSED++))
}

log_fail() {
    echo -e "${RED}✗ FAIL:${NC} $1"
    ((FAILED++))
}

log_info() {
    echo -e "  ${NC}$1"
}

init_report() {
    mkdir -p "$REPORT_DIR"
    cat > "$REPORT_FILE" << EOF
# DAT Platform - Agent Verification Report

**Generated:** $(date)
**Base URL:** $BASE_URL

---

## Test Results

EOF
}

add_to_report() {
    echo "$1" >> "$REPORT_FILE"
}

# ============================================================================
# Test 1: Organization Registration
# ============================================================================

test_org_registration() {
    log_header "Test 1: Organization Registration"
    add_to_report "### 1. Organization Registration"
    add_to_report ""

    log_step "Creating new organization: $TEST_ORG_NAME"

    response=$(curl -s -X POST "${BASE_URL}/api/v1/auth/signup" \
        -H "Content-Type: application/json" \
        -d "{
            \"email\": \"${TEST_EMAIL}\",
            \"password\": \"${TEST_PASSWORD}\",
            \"firstName\": \"Test\",
            \"lastName\": \"User\",
            \"organizationName\": \"${TEST_ORG_NAME}\"
        }" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        ORG_API_KEY=$(echo "$response" | jq -r '.data.apiKey')
        ORG_DID=$(echo "$response" | jq -r '.data.organization.did')

        log_pass "Organization created successfully"
        log_info "Organization DID: $ORG_DID"
        log_info "API Key: ${ORG_API_KEY:0:20}..."

        add_to_report "- ✅ Organization created: \`$ORG_DID\`"
        add_to_report "- API Key generated successfully"
        add_to_report ""
    else
        error=$(echo "$response" | jq -r '.error.message // .error // "Unknown error"')
        log_fail "Organization creation failed: $error"
        add_to_report "- ❌ Failed: $error"
        add_to_report ""
        return 1
    fi
}

# ============================================================================
# Test 2: Agent Registration
# ============================================================================

test_agent_registration() {
    log_header "Test 2: Agent Registration"
    add_to_report "### 2. Agent Registration"
    add_to_report ""

    if [ -z "$ORG_API_KEY" ] || [ -z "$ORG_DID" ]; then
        log_fail "Cannot test agent registration - no organization credentials"
        add_to_report "- ❌ Skipped: No organization credentials"
        return 1
    fi

    log_step "Registering new agent: $TEST_AGENT_NAME"

    response=$(curl -s -X POST "${BASE_URL}/api/v1/agents" \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer ${ORG_API_KEY}" \
        -d "{
            \"name\": \"${TEST_AGENT_NAME}\",
            \"description\": \"Test agent for verification\",
            \"version\": \"1.0.0\",
            \"providerOrgDid\": \"${ORG_DID}\",
            \"capabilities\": {
                \"protocols\": [\"mcp\", \"a2a\"],
                \"actions\": [
                    {\"name\": \"query\", \"riskLevel\": \"low\"},
                    {\"name\": \"process\", \"riskLevel\": \"medium\"}
                ],
                \"dataAccess\": [\"read\"],
                \"externalServices\": []
            },
            \"endpoints\": {
                \"primary\": \"https://example.com/agent\",
                \"healthCheck\": \"https://example.com/health\"
            }
        }" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        AGENT_DID=$(echo "$response" | jq -r '.data.agentDid')
        AGENT_API_KEY=$(echo "$response" | jq -r '.data.apiKey')

        log_pass "Agent registered successfully"
        log_info "Agent DID: $AGENT_DID"
        log_info "Agent API Key: ${AGENT_API_KEY:0:20}..."

        add_to_report "- ✅ Agent created: \`$AGENT_DID\`"
        add_to_report "- Agent API Key generated"
        add_to_report ""
    else
        error=$(echo "$response" | jq -r '.error.message // .error // "Unknown error"')
        log_fail "Agent registration failed: $error"
        add_to_report "- ❌ Failed: $error"
        add_to_report ""
        return 1
    fi
}

# ============================================================================
# Test 3: Agent Retrieval
# ============================================================================

test_agent_retrieval() {
    log_header "Test 3: Agent Retrieval"
    add_to_report "### 3. Agent Retrieval"
    add_to_report ""

    if [ -z "$AGENT_DID" ]; then
        log_fail "Cannot test agent retrieval - no agent DID"
        add_to_report "- ❌ Skipped: No agent DID"
        return 1
    fi

    # Test 3a: Get agent by DID (public endpoint)
    log_step "Retrieving agent by DID"
    response=$(curl -s "${BASE_URL}/api/v1/agents/${AGENT_DID}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        agent_name=$(echo "$response" | jq -r '.data.agent.name')
        log_pass "Agent retrieved: $agent_name"
        add_to_report "- ✅ Agent retrieved by DID"
    else
        log_fail "Failed to retrieve agent"
        add_to_report "- ❌ Agent retrieval failed"
    fi

    # Test 3b: Get agent card (A2A compatible)
    log_step "Retrieving agent card"
    response=$(curl -s "${BASE_URL}/api/v1/agents/${AGENT_DID}/card" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        log_pass "Agent card retrieved"
        add_to_report "- ✅ Agent card retrieved"
    else
        log_fail "Failed to retrieve agent card"
        add_to_report "- ❌ Agent card retrieval failed"
    fi

    # Test 3c: List agents (requires auth)
    log_step "Listing organization agents (authenticated)"
    response=$(curl -s "${BASE_URL}/api/v1/agents" \
        -H "Authorization: Bearer ${ORG_API_KEY}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        agent_count=$(echo "$response" | jq -r '.data.agents | length')
        log_pass "Agent list retrieved ($agent_count agents)"
        add_to_report "- ✅ Agent list retrieved: $agent_count agent(s)"
    else
        log_fail "Failed to list agents"
        add_to_report "- ❌ Agent list failed"
    fi

    add_to_report ""
}

# ============================================================================
# Test 4: Agent Update
# ============================================================================

test_agent_update() {
    log_header "Test 4: Agent Update"
    add_to_report "### 4. Agent Update"
    add_to_report ""

    if [ -z "$AGENT_DID" ] || [ -z "$ORG_API_KEY" ]; then
        log_fail "Cannot test agent update - missing credentials"
        add_to_report "- ❌ Skipped: Missing credentials"
        return 1
    fi

    log_step "Updating agent description"
    response=$(curl -s -X PUT "${BASE_URL}/api/v1/agents/${AGENT_DID}" \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer ${ORG_API_KEY}" \
        -d "{
            \"description\": \"Updated test agent description - $(date)\",
            \"version\": \"1.0.1\"
        }" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        new_version=$(echo "$response" | jq -r '.data.version')
        log_pass "Agent updated to version $new_version"
        add_to_report "- ✅ Agent updated to version $new_version"
    else
        error=$(echo "$response" | jq -r '.error.message // .error // "Unknown error"')
        log_fail "Agent update failed: $error"
        add_to_report "- ❌ Update failed: $error"
    fi

    add_to_report ""
}

# ============================================================================
# Test 5: Agent Enable/Disable
# ============================================================================

test_agent_enable_disable() {
    log_header "Test 5: Agent Enable/Disable"
    add_to_report "### 5. Agent Enable/Disable"
    add_to_report ""

    if [ -z "$AGENT_DID" ] || [ -z "$ORG_API_KEY" ]; then
        log_fail "Cannot test enable/disable - missing credentials"
        add_to_report "- ❌ Skipped: Missing credentials"
        return 1
    fi

    # Disable agent
    log_step "Disabling agent"
    response=$(curl -s -X POST "${BASE_URL}/api/v1/agents/${AGENT_DID}/disable" \
        -H "Authorization: Bearer ${ORG_API_KEY}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        log_pass "Agent disabled"
        add_to_report "- ✅ Agent disabled"
    else
        log_fail "Failed to disable agent"
        add_to_report "- ❌ Disable failed"
    fi

    # Re-enable agent
    log_step "Re-enabling agent"
    response=$(curl -s -X POST "${BASE_URL}/api/v1/agents/${AGENT_DID}/enable" \
        -H "Authorization: Bearer ${ORG_API_KEY}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        log_pass "Agent re-enabled"
        add_to_report "- ✅ Agent re-enabled"
    else
        log_fail "Failed to re-enable agent"
        add_to_report "- ❌ Re-enable failed"
    fi

    add_to_report ""
}

# ============================================================================
# Test 6: API Key Rotation
# ============================================================================

test_api_key_rotation() {
    log_header "Test 6: API Key Rotation"
    add_to_report "### 6. API Key Rotation"
    add_to_report ""

    if [ -z "$AGENT_DID" ] || [ -z "$ORG_API_KEY" ]; then
        log_fail "Cannot test key rotation - missing credentials"
        add_to_report "- ❌ Skipped: Missing credentials"
        return 1
    fi

    log_step "Rotating agent API key"
    response=$(curl -s -X POST "${BASE_URL}/api/v1/agents/${AGENT_DID}/rotate-key" \
        -H "Authorization: Bearer ${ORG_API_KEY}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        new_key=$(echo "$response" | jq -r '.data.apiKey')
        log_pass "API key rotated"
        log_info "New key: ${new_key:0:20}..."
        add_to_report "- ✅ API key rotated successfully"

        # Update stored key
        AGENT_API_KEY="$new_key"
    else
        error=$(echo "$response" | jq -r '.error.message // .error // "Unknown error"')
        log_fail "Key rotation failed: $error"
        add_to_report "- ❌ Rotation failed: $error"
    fi

    add_to_report ""
}

# ============================================================================
# Test 7: Verification Request
# ============================================================================

test_verification_request() {
    log_header "Test 7: Agent Verification"
    add_to_report "### 7. Agent Verification"
    add_to_report ""

    if [ -z "$AGENT_DID" ] || [ -z "$ORG_API_KEY" ]; then
        log_fail "Cannot test verification - missing credentials"
        add_to_report "- ❌ Skipped: Missing credentials"
        return 1
    fi

    log_step "Requesting agent verification"
    response=$(curl -s -X POST "${BASE_URL}/api/v1/verification/agents/${AGENT_DID}/request" \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer ${ORG_API_KEY}" \
        -d "{
            \"level\": \"basic\",
            \"evidence\": {
                \"type\": \"self_attestation\",
                \"data\": \"Test verification request\"
            }
        }" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        log_pass "Verification request submitted"
        add_to_report "- ✅ Verification request submitted"
    else
        error=$(echo "$response" | jq -r '.error.message // .error // "Unknown error"')
        # This might fail if verification already requested - that's ok
        if echo "$error" | grep -qi "already\|pending"; then
            log_pass "Verification already in progress"
            add_to_report "- ✅ Verification already pending"
        else
            log_fail "Verification request failed: $error"
            add_to_report "- ❌ Request failed: $error"
        fi
    fi

    # Check verification status
    log_step "Checking verification status"
    response=$(curl -s "${BASE_URL}/api/v1/verification/agents/${AGENT_DID}/status" \
        -H "Authorization: Bearer ${ORG_API_KEY}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        status=$(echo "$response" | jq -r '.data.status // .data.verificationStatus // "unknown"')
        log_pass "Verification status: $status"
        add_to_report "- ✅ Status: $status"
    else
        log_fail "Failed to get verification status"
        add_to_report "- ❌ Status check failed"
    fi

    add_to_report ""
}

# ============================================================================
# Test 8: Reputation Score
# ============================================================================

test_reputation() {
    log_header "Test 8: Reputation Score"
    add_to_report "### 8. Reputation Score"
    add_to_report ""

    if [ -z "$AGENT_DID" ]; then
        log_fail "Cannot test reputation - no agent DID"
        add_to_report "- ❌ Skipped: No agent DID"
        return 1
    fi

    log_step "Getting agent reputation"
    response=$(curl -s "${BASE_URL}/api/v1/reputation/${AGENT_DID}" 2>/dev/null)

    if echo "$response" | jq -e '.success == true' > /dev/null 2>&1; then
        trust_score=$(echo "$response" | jq -r '.data.trustScore // .data.score // 0')
        log_pass "Reputation retrieved: Trust score = $trust_score"
        add_to_report "- ✅ Trust score: $trust_score"
    else
        # Reputation might not exist yet for new agents
        log_info "Reputation not yet established (expected for new agents)"
        add_to_report "- ℹ️ Reputation not yet established"
    fi

    add_to_report ""
}

# ============================================================================
# Test 9: Security Tests for Agent Endpoints
# ============================================================================

test_agent_security() {
    log_header "Test 9: Agent Endpoint Security"
    add_to_report "### 9. Agent Endpoint Security"
    add_to_report ""

    # Test unauthorized access to agent list
    log_step "Testing unauthorized access to agent list"
    response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/api/v1/agents" 2>/dev/null)
    if [ "$response" = "401" ]; then
        log_pass "Agent list requires authentication (HTTP 401)"
        add_to_report "- ✅ Agent list requires auth"
    else
        log_fail "Agent list accessible without auth (HTTP $response)"
        add_to_report "- ❌ Agent list accessible without auth"
    fi

    # Test DID injection
    log_step "Testing DID format validation"
    response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/api/v1/agents/invalid-did-format" 2>/dev/null)
    if [ "$response" = "400" ] || [ "$response" = "404" ]; then
        log_pass "Invalid DID format rejected (HTTP $response)"
        add_to_report "- ✅ Invalid DID format rejected"
    else
        log_fail "Invalid DID format accepted (HTTP $response)"
        add_to_report "- ❌ Invalid DID format accepted"
    fi

    # Test SSRF protection (endpoint validation)
    log_step "Testing SSRF protection"
    response=$(curl -s -X POST "${BASE_URL}/api/v1/agents" \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer ${ORG_API_KEY}" \
        -d "{
            \"name\": \"SSRF Test Agent\",
            \"version\": \"1.0.0\",
            \"providerOrgDid\": \"${ORG_DID}\",
            \"capabilities\": {
                \"protocols\": [\"mcp\"],
                \"actions\": [],
                \"dataAccess\": [],
                \"externalServices\": []
            },
            \"endpoints\": {
                \"primary\": \"http://169.254.169.254/latest/meta-data/\"
            }
        }" 2>/dev/null)

    if echo "$response" | jq -e '.success == false' > /dev/null 2>&1; then
        log_pass "SSRF attempt blocked"
        add_to_report "- ✅ SSRF attempt blocked"
    else
        log_fail "SSRF attempt may have succeeded"
        add_to_report "- ❌ SSRF protection may be weak"
    fi

    add_to_report ""
}

# ============================================================================
# Generate Final Report
# ============================================================================

generate_report() {
    log_header "Test Summary"

    add_to_report ""
    add_to_report "---"
    add_to_report ""
    add_to_report "## Summary"
    add_to_report ""
    add_to_report "| Metric | Count |"
    add_to_report "|--------|-------|"
    add_to_report "| ✅ Passed | $PASSED |"
    add_to_report "| ❌ Failed | $FAILED |"
    add_to_report ""

    if [ -n "$ORG_DID" ]; then
        add_to_report "### Test Artifacts"
        add_to_report ""
        add_to_report "- Organization DID: \`$ORG_DID\`"
        [ -n "$AGENT_DID" ] && add_to_report "- Agent DID: \`$AGENT_DID\`"
        add_to_report ""
    fi

    add_to_report "---"
    add_to_report ""
    add_to_report "*Report generated by DAT Agent Verification Script*"

    echo ""
    echo -e "${GREEN}Passed:${NC} $PASSED"
    echo -e "${RED}Failed:${NC} $FAILED"
    echo ""
    echo -e "Report saved to: ${CYAN}$REPORT_FILE${NC}"
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
    echo -e "${BLUE}"
    echo "╔════════════════════════════════════════════════════════════╗"
    echo "║      DAT Platform - Agent Verification Test Suite          ║"
    echo "║      Complete Agent Lifecycle Testing                      ║"
    echo "╚════════════════════════════════════════════════════════════╝"
    echo -e "${NC}"

    init_report

    test_org_registration
    test_agent_registration
    test_agent_retrieval
    test_agent_update
    test_agent_enable_disable
    test_api_key_rotation
    test_verification_request
    test_reputation
    test_agent_security

    generate_report

    if [ $FAILED -gt 0 ]; then
        exit 1
    fi
    exit 0
}

main "$@"
