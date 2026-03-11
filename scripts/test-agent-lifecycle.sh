 	#!/bin/bash

# ============================================================================
# DAT Platform - Agent Lifecycle Test Script
# ============================================================================
# This script simulates a complete agent lifecycle including:
# - Agent registration
# - Reputation initialization
# - Multiple interactions (success/failure)
# - Trust signals
# - Reputation history
# ============================================================================

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

# Configuration
BASE_URL="${DAT_BASE_URL:-http://localhost:8080}"
ORG_DID="${DAT_ORG_DID:-did:dat:testnet:org_test_org_2_ca04e9f2}"

# Generated values
AGENT_NAME="Test-Agent-$(date +%s)"
AGENT_DID=""
API_KEY=""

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
    echo -e "${BLUE}► $1${NC}"
}

print_success() {
    echo -e "${GREEN}✓ $1${NC}"
}

print_error() {
    echo -e "${RED}✗ $1${NC}"
}

print_info() {
    echo -e "${YELLOW}ℹ $1${NC}"
}

api_call() {
    local method=$1
    local endpoint=$2
    local data=$3

    if [ -n "$data" ]; then
        curl -s -X "$method" "${BASE_URL}${endpoint}" \
            -H "Content-Type: application/json" \
            -d "$data"
    else
        curl -s -X "$method" "${BASE_URL}${endpoint}"
    fi
}

sleep_with_message() {
    local seconds=$1
    local message=$2
    echo -e "${YELLOW}  ⏳ $message (${seconds}s)${NC}"
    sleep "$seconds"
}

# ============================================================================
# Test Functions
# ============================================================================

test_register_agent() {
    print_header "STEP 1: Register New Agent"

    print_step "Creating agent: $AGENT_NAME"

    local response=$(api_call POST "/api/v1/agents" "{
        \"name\": \"$AGENT_NAME\",
        \"description\": \"Automated test agent for lifecycle testing\",
        \"version\": \"1.0.0\",
        \"providerOrgDid\": \"$ORG_DID\",
        \"capabilities\": {
            \"protocols\": [\"mcp-1.0\", \"http-rest\", \"a2a-1.0\"],
            \"actions\": [
                {\"name\": \"search\", \"riskLevel\": \"low\"},
                {\"name\": \"process_data\", \"riskLevel\": \"medium\"},
                {\"name\": \"send_notification\", \"riskLevel\": \"low\"}
            ],
            \"dataAccess\": [
                {\"name\": \"user_profile\", \"sensitivityLevel\": \"medium\"},
                {\"name\": \"analytics_data\", \"sensitivityLevel\": \"low\"}
            ],
            \"externalServices\": [\"api.example.com\"]
        },
        \"endpoints\": {
            \"primary\": \"http://localhost:3000/agent\",
            \"healthCheck\": \"http://localhost:3000/health\"
        },
        \"compliance\": {
            \"gdpr\": true,
            \"ccpa\": true
        }
    }")

    # Extract agent DID and API key
    AGENT_DID=$(echo "$response" | jq -r '.data.agentDid // empty')
    API_KEY=$(echo "$response" | jq -r '.data.apiKey // empty')

    if [ -n "$AGENT_DID" ]; then
        print_success "Agent registered successfully!"
        echo ""
        echo -e "  ${GREEN}Agent DID:${NC} $AGENT_DID"
        echo -e "  ${GREEN}API Key:${NC} ${API_KEY:0:20}..."
        echo ""
    else
        print_error "Failed to register agent"
        echo "$response" | jq '.'
        exit 1
    fi
}

test_initialize_reputation() {
    print_header "STEP 2: Initialize Reputation"

    print_step "Initializing reputation for agent..."

    local response=$(api_call POST "/api/v1/reputation/$AGENT_DID/initialize")

    local trust_score=$(echo "$response" | jq -r '.trustScore // empty')

    if [ -n "$trust_score" ]; then
        print_success "Reputation initialized!"
        echo ""
        echo -e "  ${GREEN}Initial Trust Score:${NC} $trust_score"
        echo -e "  ${GREEN}Reliability Score:${NC} $(echo "$response" | jq -r '.reliabilityScore')"
        echo -e "  ${GREEN}Performance Score:${NC} $(echo "$response" | jq -r '.performanceScore')"
        echo ""
    else
        print_error "Failed to initialize reputation"
        echo "$response" | jq '.'
    fi
}

test_successful_interactions() {
    print_header "STEP 3: Simulate Successful Interactions"

    local success_count=10

    print_step "Recording $success_count successful interactions..."
    echo ""

    for i in $(seq 1 $success_count); do
        local response_time=$((50 + RANDOM % 200))

        local response=$(api_call POST "/api/v1/reputation/$AGENT_DID/update" "{
            \"event\": \"action_success\",
            \"responseTime\": $response_time,
            \"details\": {\"action\": \"search\", \"iteration\": $i}
        }")

        local score=$(echo "$response" | jq -r '.trustScore // "error"')
        echo -e "  ${GREEN}✓${NC} Interaction $i: Response time ${response_time}ms, Trust score: $score"

        sleep 0.2
    done

    echo ""
    print_success "Completed $success_count successful interactions"
}

test_failed_interactions() {
    print_header "STEP 4: Simulate Failed Interactions"

    local failure_count=3

    print_step "Recording $failure_count failed interactions..."
    echo ""

    for i in $(seq 1 $failure_count); do
        local response_time=$((2000 + RANDOM % 3000))

        local response=$(api_call POST "/api/v1/reputation/$AGENT_DID/update" "{
            \"event\": \"action_failure\",
            \"responseTime\": $response_time,
            \"details\": {\"error\": \"timeout\", \"iteration\": $i}
        }")

        local score=$(echo "$response" | jq -r '.trustScore // "error"')
        echo -e "  ${RED}✗${NC} Failure $i: Response time ${response_time}ms, Trust score: $score"

        sleep 0.2
    done

    echo ""
    print_success "Completed $failure_count failed interactions"
}

test_verification_event() {
    print_header "STEP 5: Record Verification Event"

    print_step "Recording successful verification..."

    local response=$(api_call POST "/api/v1/reputation/$AGENT_DID/update" "{
        \"event\": \"verification\",
        \"details\": {\"type\": \"identity\", \"method\": \"attestation\"}
    }")

    local score=$(echo "$response" | jq -r '.trustScore // "error"')
    print_success "Verification recorded! Trust score: $score"
}

test_add_trust_signals() {
    print_header "STEP 6: Add Trust Signals"

    print_step "Adding positive trust signals..."
    echo ""

    # Signal 1: Identity Verified
    local response=$(api_call POST "/api/v1/signals" "{
        \"agentDid\": \"$AGENT_DID\",
        \"type\": \"positive\",
        \"category\": \"verification\",
        \"source\": \"system\",
        \"signal\": \"identity_verified\",
        \"description\": \"Agent identity verified through attestation\",
        \"weight\": 0.8
    }")
    echo -e "  ${GREEN}✓${NC} Added signal: identity_verified (weight: 0.8)"

    # Signal 2: Compliance Check
    response=$(api_call POST "/api/v1/signals" "{
        \"agentDid\": \"$AGENT_DID\",
        \"type\": \"positive\",
        \"category\": \"compliance\",
        \"source\": \"third_party\",
        \"signal\": \"gdpr_compliant\",
        \"description\": \"GDPR compliance verified by third party\",
        \"weight\": 0.6
    }")
    echo -e "  ${GREEN}✓${NC} Added signal: gdpr_compliant (weight: 0.6)"

    # Signal 3: Performance Badge
    response=$(api_call POST "/api/v1/signals" "{
        \"agentDid\": \"$AGENT_DID\",
        \"type\": \"positive\",
        \"category\": \"performance\",
        \"source\": \"automated\",
        \"signal\": \"fast_response\",
        \"description\": \"Consistently fast response times\",
        \"weight\": 0.5
    }")
    echo -e "  ${GREEN}✓${NC} Added signal: fast_response (weight: 0.5)"

    # Signal 4: Minor Security Warning
    response=$(api_call POST "/api/v1/signals" "{
        \"agentDid\": \"$AGENT_DID\",
        \"type\": \"negative\",
        \"category\": \"security\",
        \"source\": \"automated\",
        \"signal\": \"outdated_tls\",
        \"description\": \"TLS version should be updated\",
        \"weight\": -0.2
    }")
    echo -e "  ${YELLOW}!${NC} Added signal: outdated_tls (weight: -0.2)"

    echo ""
    print_success "Added 4 trust signals"
}

test_get_signals() {
    print_header "STEP 7: Retrieve Trust Signals"

    print_step "Fetching all trust signals..."
    echo ""

    local response=$(api_call GET "/api/v1/signals/$AGENT_DID")

    echo "$response" | jq -r '.signals[] | "  [\(.type)] \(.signal) - \(.category) (weight: \(.weight))"'

    echo ""
    print_success "Retrieved $(echo "$response" | jq '.signals | length') signals"
}

test_get_final_reputation() {
    print_header "STEP 8: Final Reputation Summary"

    print_step "Fetching final reputation score..."
    echo ""

    local response=$(api_call GET "/api/v1/reputation/$AGENT_DID")

    echo -e "  ┌─────────────────────────────────────────┐"
    echo -e "  │         ${CYAN}AGENT REPUTATION SUMMARY${NC}        │"
    echo -e "  ├─────────────────────────────────────────┤"
    echo -e "  │  Trust Score:       ${GREEN}$(printf '%6.2f' $(echo "$response" | jq -r '.trustScore'))${NC}             │"
    echo -e "  │  Reliability:       $(printf '%6.2f' $(echo "$response" | jq -r '.reliabilityScore'))             │"
    echo -e "  │  Performance:       $(printf '%6.2f' $(echo "$response" | jq -r '.performanceScore'))             │"
    echo -e "  │  Compliance:        $(printf '%6.2f' $(echo "$response" | jq -r '.complianceScore'))             │"
    echo -e "  │  Security:          $(printf '%6.2f' $(echo "$response" | jq -r '.securityScore'))             │"
    echo -e "  ├─────────────────────────────────────────┤"
    echo -e "  │  Total Interactions: $(printf '%5d' $(echo "$response" | jq -r '.totalInteractions'))              │"
    echo -e "  │  Success Rate:      $(printf '%6.2f' $(echo "$response" | jq -r '.successRate'))%            │"
    echo -e "  │  Avg Response Time: $(printf '%5d' $(echo "$response" | jq -r '.avgResponseTime // 0'))ms            │"
    echo -e "  │  Fraud Incidents:   $(printf '%5d' $(echo "$response" | jq -r '.fraudIncidents'))              │"
    echo -e "  └─────────────────────────────────────────┘"
    echo ""
}

test_compare_agents() {
    print_header "STEP 9: Compare with Other Agents"

    print_step "Fetching all agents for comparison..."

    local agents_response=$(api_call GET "/api/v1/agents?orgDid=$ORG_DID")
    local agent_dids=$(echo "$agents_response" | jq -r '.data.agents[].did' | head -3 | tr '\n' ',' | sed 's/,$//')

    if [ -n "$agent_dids" ]; then
        print_step "Comparing agents: $agent_dids"
        local compare_response=$(api_call GET "/api/v1/reputation/compare?agents=$agent_dids")

        echo ""
        echo "$compare_response" | jq -r '.comparison[] | select(.score != null) | "  \(.agentDid | split("_")[-1]): Trust Score \(.score.trustScore)"'
        echo ""
    else
        print_info "No other agents found for comparison"
    fi
}

test_cleanup_info() {
    print_header "TEST COMPLETE"

    echo -e "  ${GREEN}Agent Details:${NC}"
    echo -e "  ─────────────────────────────────────────"
    echo -e "  Name:     $AGENT_NAME"
    echo -e "  DID:      $AGENT_DID"
    echo -e "  API Key:  ${API_KEY:0:30}..."
    echo ""
    echo -e "  ${YELLOW}To continue testing with this agent:${NC}"
    echo ""
    echo -e "  export AGENT_DID=\"$AGENT_DID\""
    echo ""
    echo -e "  ${CYAN}Useful commands:${NC}"
    echo -e "  # Get reputation"
    echo -e "  curl \"$BASE_URL/api/v1/reputation/\$AGENT_DID\""
    echo ""
    echo -e "  # Record interaction"
    echo -e "  curl -X POST \"$BASE_URL/api/v1/reputation/\$AGENT_DID/update\" \\"
    echo -e "    -H \"Content-Type: application/json\" \\"
    echo -e "    -d '{\"event\":\"action_success\",\"responseTime\":100}'"
    echo ""
    echo -e "  ${CYAN}View results on dashboard:${NC}"
    echo -e "  ─────────────────────────────────────────"
    echo -e "  Main Dashboard:   $BASE_URL/pages/dashboard.html"
    echo -e "  Agents Page:      $BASE_URL/pages/dashboard-agents.html"
    echo ""
    echo -e "  ${YELLOW}Refresh the dashboard page to see updated stats${NC}"
    echo ""
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
    print_header "DAT Platform - Agent Lifecycle Test"

    echo -e "  ${CYAN}Configuration:${NC}"
    echo -e "  Base URL: $BASE_URL"
    echo -e "  Org DID:  $ORG_DID"
    echo ""

    # Run all tests
    test_register_agent
    sleep 1

    test_initialize_reputation
    sleep 1

    test_successful_interactions
    sleep 1

    test_failed_interactions
    sleep 1

    test_verification_event
    sleep 1

    test_add_trust_signals
    sleep 1

    test_get_signals
    sleep 1

    test_get_final_reputation

    test_compare_agents

    test_cleanup_info
}

# Run main function
main "$@"
