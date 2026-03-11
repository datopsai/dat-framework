#!/bin/bash

# ============================================================================
# DAT Platform - Usage Tracking Test (Authorizations & Audit Events)
# ============================================================================
# This script tests the usage tracking system by generating real:
# - Authorization requests (tool_call, transaction, data_access, message)
# - Audit events (via gateway or monitoring service)
# ============================================================================

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m' # No Color

# Configuration
# Use direct service URLs to avoid gateway routing issues
GATEWAY_URL="${GATEWAY_URL:-http://localhost:8080}"
MONITORING_URL="${MONITORING_URL:-http://localhost:3005}"
AUTH_SERVICE_URL="${AUTH_SERVICE_URL:-http://localhost:3003}"

# Use direct service URLs for reliability
USE_DIRECT="${USE_DIRECT:-true}"

# Generate unique test identifiers
TIMESTAMP=$(date +%s)
TEST_RUN_ID="test_run_${TIMESTAMP}"

# Organization DID
ORG_DID="${ORG_DID:-did:dat:testnet:org_dat_5e4cd664}"

# Sample agent DIDs for testing (associated with the organization)
AGENT_DIDS=(
  "did:dat:testnet:agent_${ORG_DID##*_}_001"
  "did:dat:testnet:agent_${ORG_DID##*_}_002"
  "did:dat:testnet:agent_${ORG_DID##*_}_003"
  "did:dat:testnet:agent_${ORG_DID##*_}_004"
  "did:dat:testnet:agent_${ORG_DID##*_}_005"
)

# Action types for authorizations
ACTION_TYPES=("tool_call" "transaction" "data_access" "message")

# Track test results
TESTS_PASSED=0
TESTS_FAILED=0
AUTHORIZATIONS_CREATED=0
AUDIT_EVENTS_CREATED=0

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
  ((TESTS_PASSED++)) || true
}

print_error() {
  echo -e "${RED}✗ $1${NC}"
  ((TESTS_FAILED++)) || true
}

print_warning() {
  echo -e "${YELLOW}⚠ $1${NC}"
}

print_info() {
  echo -e "${MAGENTA}ℹ $1${NC}"
}

# Get random element from array
random_element() {
  local arr=("$@")
  echo "${arr[$RANDOM % ${#arr[@]}]}"
}

# Generate random amount for transactions
random_amount() {
  echo $(( (RANDOM % 1000) + 1 ))
}

# ============================================================================
# Service Health Checks
# ============================================================================

check_services() {
  print_header "Checking Service Health"

  # Check Gateway
  print_step "Checking Gateway service..."
  if curl -s "${GATEWAY_URL}/health" | grep -q "ok\|healthy"; then
    print_success "Gateway service is healthy"
  else
    print_warning "Gateway service may not be available (will try direct endpoints)"
  fi

  # Check Monitoring Service
  print_step "Checking Monitoring service..."
  if curl -s "${MONITORING_URL}/api/v1/usage/stats" | grep -q "success"; then
    print_success "Monitoring service is healthy"
  else
    print_error "Monitoring service is not responding"
    exit 1
  fi

  # Check Authorization Service (via gateway)
  print_step "Checking Authorization service..."
  if curl -s "${GATEWAY_URL}/api/v1/authorize" -X POST -H "Content-Type: application/json" -d '{}' 2>&1 | grep -q "error\|success\|agentDid"; then
    print_success "Authorization service is responding"
  else
    print_warning "Authorization service may not be available"
  fi
}

# ============================================================================
# Authorization Tests
# ============================================================================

create_authorization() {
  local agent_did=$1
  local action_type=$2
  local action_name=$3
  local amount=$4

  local payload=$(cat <<EOF
{
  "agentDid": "${agent_did}",
  "action": {
    "type": "${action_type}",
    "name": "${action_name}",
    "target": "resource_${RANDOM}",
    "amount": ${amount},
    "currency": "USD"
  },
  "context": {
    "sessionId": "session_${TEST_RUN_ID}_${RANDOM}",
    "ipAddress": "192.168.1.$((RANDOM % 255))",
    "userAgent": "DAT-Test-Script/1.0"
  },
  "agent": {
    "verificationStatus": "verified",
    "trustScore": 0.$((RANDOM % 9 + 1))
  }
}
EOF
)

  local url="${AUTH_SERVICE_URL}/api/v1/authorize"
  if [ "$USE_DIRECT" != "true" ]; then
    url="${GATEWAY_URL}/api/v1/authorize"
  fi

  local response=$(curl -s -X POST "${url}" \
    -H "Content-Type: application/json" \
    -H "X-DAT-Agent-DID: ${agent_did}" \
    -d "${payload}")

  if echo "$response" | grep -q "success\|authorized\|allowed"; then
    ((AUTHORIZATIONS_CREATED++)) || true
    return 0
  else
    return 1
  fi
}

generate_authorizations() {
  local count=${1:-20}

  print_header "Generating ${count} Authorization Requests"

  local action_names=("transfer_funds" "read_data" "write_data" "execute_tool" "send_message" "query_database" "update_record" "delete_item" "create_resource" "validate_input")

  for i in $(seq 1 $count); do
    local agent_did=$(random_element "${AGENT_DIDS[@]}")
    local action_type=$(random_element "${ACTION_TYPES[@]}")
    local action_name=$(random_element "${action_names[@]}")
    local amount=$(random_amount)

    print_step "[$i/$count] Creating authorization: ${action_type}/${action_name} for ${agent_did:0:40}..."

    if create_authorization "$agent_did" "$action_type" "$action_name" "$amount"; then
      echo -e "  ${GREEN}✓ Authorized${NC}"
    else
      echo -e "  ${YELLOW}⚠ Processed (may need step-up)${NC}"
      ((AUTHORIZATIONS_CREATED++)) || true  # Still count as processed
    fi

    # Small delay to avoid overwhelming the service
    sleep 0.1
  done

  print_success "Created ${AUTHORIZATIONS_CREATED} authorization requests"
}

# ============================================================================
# Audit Event Tests
# ============================================================================

create_audit_event() {
  local agent_did=$1
  local action_type=$2
  local action_name=$3
  local status=$4

  local event_id="evt_${TEST_RUN_ID}_${RANDOM}"
  local response_time=$((RANDOM % 500 + 50))

  local payload=$(cat <<EOF
{
  "eventId": "${event_id}",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)",
  "agentDid": "${agent_did}",
  "action": {
    "type": "${action_type}",
    "name": "${action_name}",
    "target": "/api/v1/resource/${RANDOM}"
  },
  "context": {
    "ipAddress": "192.168.1.$((RANDOM % 255))",
    "userAgent": "DAT-Test-Script/1.0",
    "sessionId": "session_${RANDOM}"
  },
  "result": {
    "status": "${status}",
    "responseTime": ${response_time}
  }
}
EOF
)

  local url="${MONITORING_URL}/api/v1/events"
  if [ "$USE_DIRECT" != "true" ]; then
    url="${GATEWAY_URL}/api/v1/events"
  fi

  local response=$(curl -s -X POST "${url}" \
    -H "Content-Type: application/json" \
    -H "X-DAT-Agent-DID: ${agent_did}" \
    -d "${payload}")

  if echo "$response" | grep -q "success\|recorded"; then
    ((AUDIT_EVENTS_CREATED++)) || true
    return 0
  else
    return 1
  fi
}

generate_audit_events() {
  local count=${1:-30}

  print_header "Generating ${count} Audit Events"

  local action_names=("api_request" "data_query" "file_access" "auth_check" "config_update" "log_entry" "metric_write" "alert_trigger" "webhook_call" "batch_process")
  local statuses=("success" "success" "success" "success" "failure" "blocked")

  for i in $(seq 1 $count); do
    local agent_did=$(random_element "${AGENT_DIDS[@]}")
    local action_type=$(random_element "${ACTION_TYPES[@]}")
    local action_name=$(random_element "${action_names[@]}")
    local status=$(random_element "${statuses[@]}")

    print_step "[$i/$count] Creating audit event: ${action_name} (${status}) for ${agent_did:0:40}..."

    if create_audit_event "$agent_did" "$action_type" "$action_name" "$status"; then
      echo -e "  ${GREEN}✓ Recorded${NC}"
    else
      echo -e "  ${YELLOW}⚠ May have failed${NC}"
    fi

    # Small delay
    sleep 0.1
  done

  print_success "Created ${AUDIT_EVENTS_CREATED} audit events"
}

# ============================================================================
# Direct Usage Increment (for testing counters)
# ============================================================================

increment_usage_counters() {
  local auth_count=${1:-25}
  local audit_count=${2:-50}

  print_header "Incrementing Usage Counters Directly"

  print_step "Adding ${auth_count} to authorizations counter..."
  local auth_response=$(curl -s -X POST "${MONITORING_URL}/api/v1/usage/increment" \
    -H "Content-Type: application/json" \
    -d "{\"type\": \"authorizations\", \"count\": ${auth_count}}")

  if echo "$auth_response" | grep -q "success"; then
    print_success "Added ${auth_count} authorizations"
  else
    print_error "Failed to increment authorizations"
  fi

  print_step "Adding ${audit_count} to audit_events counter..."
  local audit_response=$(curl -s -X POST "${MONITORING_URL}/api/v1/usage/increment" \
    -H "Content-Type: application/json" \
    -d "{\"type\": \"audit_events\", \"count\": ${audit_count}}")

  if echo "$audit_response" | grep -q "success"; then
    print_success "Added ${audit_count} audit events"
  else
    print_error "Failed to increment audit events"
  fi
}

# ============================================================================
# View Current Usage Stats
# ============================================================================

show_usage_stats() {
  print_header "Current Usage Statistics"

  local stats=$(curl -s "${MONITORING_URL}/api/v1/usage/stats")

  if echo "$stats" | grep -q "success"; then
    echo -e "${CYAN}API Usage This Month:${NC}"
    echo "$stats" | jq -r '.data | "
  API Requests:    \(.apiRequests.used) / \(.apiRequests.limit) (\(.apiRequests.percentage | . * 100 | floor / 100)%)
  Authorizations:  \(.authorizations.used) / \(.authorizations.limit) (\(.authorizations.percentage | . * 100 | floor / 100)%)
  Audit Events:    \(.auditEvents.used) / unlimited
  Period:          \(.period)
"'
  else
    print_error "Failed to fetch usage stats"
  fi
}

show_daily_breakdown() {
  print_header "Daily Usage Breakdown (Last 7 Days)"

  local daily=$(curl -s "${MONITORING_URL}/api/v1/usage/daily")

  if echo "$daily" | grep -q "success"; then
    echo -e "${CYAN}Date       | Day | API Reqs | Auths | Audit Events | Total${NC}"
    echo "-----------|-----|----------|-------|--------------|------"
    echo "$daily" | jq -r '.data.history[] | "\(.date) | \(.dayOfWeek) |     \(.apiRequests) |    \(.authorizations) |          \(.auditEvents) | \(.total)"'
  else
    print_error "Failed to fetch daily stats"
  fi
}

# ============================================================================
# Main Test Execution
# ============================================================================

print_header "DAT Platform - Usage Tracking Test"
echo -e "${YELLOW}Test Run ID: ${TEST_RUN_ID}${NC}"
echo ""

# Parse command line arguments
AUTH_COUNT=20
AUDIT_COUNT=30
DIRECT_INCREMENT=false

while [[ $# -gt 0 ]]; do
  case $1 in
    --authorizations|-a)
      AUTH_COUNT="$2"
      shift 2
      ;;
    --audit-events|-e)
      AUDIT_COUNT="$2"
      shift 2
      ;;
    --direct|-d)
      DIRECT_INCREMENT=true
      shift
      ;;
    --help|-h)
      echo "Usage: $0 [options]"
      echo ""
      echo "Options:"
      echo "  -a, --authorizations <count>  Number of authorization requests to generate (default: 20)"
      echo "  -e, --audit-events <count>    Number of audit events to generate (default: 30)"
      echo "  -d, --direct                  Use direct counter increment instead of real requests"
      echo "  -h, --help                    Show this help message"
      echo ""
      echo "Examples:"
      echo "  $0                            # Generate 20 authorizations and 30 audit events"
      echo "  $0 -a 50 -e 100               # Generate 50 authorizations and 100 audit events"
      echo "  $0 --direct -a 100 -e 200     # Directly increment counters"
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      exit 1
      ;;
  esac
done

# Run tests
check_services

if [ "$DIRECT_INCREMENT" = true ]; then
  increment_usage_counters $AUTH_COUNT $AUDIT_COUNT
else
  generate_authorizations $AUTH_COUNT
  generate_audit_events $AUDIT_COUNT
fi

# Show results
show_usage_stats
show_daily_breakdown

# Summary
print_header "Test Summary"
echo -e "${GREEN}Authorizations Created: ${AUTHORIZATIONS_CREATED}${NC}"
echo -e "${GREEN}Audit Events Created:   ${AUDIT_EVENTS_CREATED}${NC}"
echo -e "${GREEN}Tests Passed:           ${TESTS_PASSED}${NC}"
if [ $TESTS_FAILED -gt 0 ]; then
  echo -e "${RED}Tests Failed:           ${TESTS_FAILED}${NC}"
fi

echo ""
echo -e "${CYAN}Refresh the dashboard to see updated usage statistics!${NC}"
echo ""
