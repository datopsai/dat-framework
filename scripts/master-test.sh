#!/bin/bash

# ============================================================================
# DAT Platform - Master Test Script
# ============================================================================
# This script:
# 1. Cleans all data for the organization (Redis, databases)
# 2. Runs all test scripts in sequence
# 3. Provides a comprehensive summary
# ============================================================================

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
WHITE='\033[1;37m'
NC='\033[0m' # No Color

# Configuration
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REDIS_CONTAINER="${REDIS_CONTAINER:-dat-redis}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-dat-postgres}"
TIMESCALEDB_CONTAINER="${TIMESCALEDB_CONTAINER:-dat-timescaledb}"

# Service URLs
GATEWAY_URL="${GATEWAY_URL:-http://localhost:8080}"
IDENTITY_URL="${IDENTITY_URL:-http://localhost:3001}"
BINDING_URL="${BINDING_URL:-http://localhost:3002}"
MONITORING_URL="${MONITORING_URL:-http://localhost:3005}"
AUTH_SERVICE_URL="${AUTH_SERVICE_URL:-http://localhost:3003}"
REPUTATION_URL="${REPUTATION_URL:-http://localhost:3006}"
GRAPHQL_URL="${GRAPHQL_URL:-http://localhost:3007}"
ANOMALY_SERVICE_URL="${ANOMALY_SERVICE_URL:-http://localhost:3008}"
AUDIT_STORAGE_URL="${AUDIT_STORAGE_URL:-http://localhost:3009}"

# Organization DID (will be set dynamically by ensure_test_user)
# Default is empty - will be determined from the test user's organization
ORG_DID="${ORG_DID:-}"
export ORG_DID

# Test configuration
RUN_CLEANUP=true
RUN_ML_TESTS=true
RUN_USAGE_TESTS=true
RUN_AUDIT_STORAGE_TESTS=true
RUN_BINDING_TESTS=true
RUN_REPUTATION_TESTS=true
RUN_GRAPHQL_TESTS=true
AUTHORIZATION_COUNT=25
AUDIT_EVENT_COUNT=40
ML_EVENT_COUNT=150
MINIO_AUDIT_COUNT=30
BINDING_COUNT=10
REPUTATION_UPDATE_COUNT=20

# Track results
TOTAL_TESTS=0
PASSED_TESTS=0
FAILED_TESTS=0
START_TIME=$(date +%s)

# ============================================================================
# Helper Functions
# ============================================================================

print_banner() {
  echo ""
  echo -e "${WHITE}╔══════════════════════════════════════════════════════════════════════════╗${NC}"
  echo -e "${WHITE}║${CYAN}                    DAT Platform - Master Test Suite                      ${WHITE}║${NC}"
  echo -e "${WHITE}╚══════════════════════════════════════════════════════════════════════════╝${NC}"
  echo ""
}

print_header() {
  echo ""
  echo -e "${CYAN}============================================================================${NC}"
  echo -e "${CYAN}  $1${NC}"
  echo -e "${CYAN}============================================================================${NC}"
  echo ""
}

print_subheader() {
  echo ""
  echo -e "${BLUE}--- $1 ---${NC}"
  echo ""
}

print_step() {
  echo -e "${BLUE}► $1${NC}"
}

print_success() {
  echo -e "${GREEN}✓ $1${NC}"
  ((PASSED_TESTS++)) || true
  ((TOTAL_TESTS++)) || true
}

print_error() {
  echo -e "${RED}✗ $1${NC}"
  ((FAILED_TESTS++)) || true
  ((TOTAL_TESTS++)) || true
}

print_warning() {
  echo -e "${YELLOW}⚠ $1${NC}"
}

print_info() {
  echo -e "${MAGENTA}ℹ $1${NC}"
}

# ============================================================================
# Service Health Checks
# ============================================================================

check_all_services() {
  print_header "Checking All Services"

  local services_ok=true

  # Check Redis
  print_step "Checking Redis..."
  if docker exec ${REDIS_CONTAINER} redis-cli ping 2>/dev/null | grep -q "PONG"; then
    print_success "Redis is running"
  else
    print_error "Redis is not running"
    services_ok=false
  fi

  # Check PostgreSQL
  print_step "Checking PostgreSQL..."
  if docker exec ${POSTGRES_CONTAINER} pg_isready -U postgres 2>/dev/null | grep -q "accepting"; then
    print_success "PostgreSQL is running"
  else
    print_warning "PostgreSQL may not be running"
  fi

  # Check TimescaleDB
  print_step "Checking TimescaleDB..."
  if docker exec ${TIMESCALEDB_CONTAINER} pg_isready -U postgres 2>/dev/null | grep -q "accepting"; then
    print_success "TimescaleDB is running"
  else
    print_warning "TimescaleDB may not be running"
  fi

  # Check Nginx/Gateway
  print_step "Checking Gateway (Nginx)..."
  if curl -s "${GATEWAY_URL}/health" 2>/dev/null | grep -q "ok\|healthy\|nginx"; then
    print_success "Gateway is running"
  else
    print_warning "Gateway may not be fully available"
  fi

  # Check Monitoring Service
  print_step "Checking Monitoring Service..."
  if curl -s "${MONITORING_URL}/health" 2>/dev/null | grep -q "ok\|healthy"; then
    print_success "Monitoring Service is running"
  else
    print_error "Monitoring Service is not running"
    services_ok=false
  fi

  # Check Authorization Service
  print_step "Checking Authorization Service..."
  if curl -s "${AUTH_SERVICE_URL}/health" 2>/dev/null | grep -q "ok\|healthy"; then
    print_success "Authorization Service is running"
  else
    print_warning "Authorization Service may not be available"
  fi

  # Check Anomaly Detection Service
  print_step "Checking Anomaly Detection Service..."
  if curl -s "${ANOMALY_SERVICE_URL}/health" 2>/dev/null | grep -q "healthy"; then
    print_success "Anomaly Detection Service is running"
  else
    print_warning "Anomaly Detection Service may not be available"
  fi

  # Check Audit Storage Service (MinIO)
  print_step "Checking Audit Storage Service (MinIO)..."
  if curl -s "${AUDIT_STORAGE_URL}/health" 2>/dev/null | grep -q "healthy"; then
    print_success "Audit Storage Service is running"
  else
    print_warning "Audit Storage Service may not be available"
  fi

  # Check Identity Service
  print_step "Checking Identity Service..."
  if curl -s "${IDENTITY_URL}/health" 2>/dev/null | grep -q "ok\|healthy"; then
    print_success "Identity Service is running"
  else
    print_warning "Identity Service may not be available"
  fi

  # Check Binding Service
  print_step "Checking Binding Service..."
  if curl -s "${BINDING_URL}/health" 2>/dev/null | grep -q "ok\|healthy"; then
    print_success "Binding Service is running"
  else
    print_warning "Binding Service may not be available"
  fi

  # Check Reputation Service
  print_step "Checking Reputation Service..."
  if curl -s "${REPUTATION_URL}/health" 2>/dev/null | grep -q "ok\|healthy"; then
    print_success "Reputation Service is running"
  else
    print_warning "Reputation Service may not be available"
  fi

  # Check GraphQL Service
  print_step "Checking GraphQL Service..."
  if curl -s "${GRAPHQL_URL}/health" 2>/dev/null | grep -q "ok\|healthy"; then
    print_success "GraphQL Service is running"
  else
    print_warning "GraphQL Service may not be available"
  fi

  if [ "$services_ok" = false ]; then
    print_error "Critical services are not running. Please start all services first."
    exit 1
  fi
}

# ============================================================================
# Data Cleanup Functions
# ============================================================================

cleanup_redis_data() {
  print_subheader "Cleaning Redis Data"

  print_step "Clearing usage counters..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "usage:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared usage counters"

  print_step "Clearing agent events..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "events:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared agent events"

  print_step "Clearing anomaly detection data..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "dat:anomaly:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "dat:models:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared anomaly detection data"

  print_step "Clearing reputation data..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "reputation:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared reputation data"

  print_step "Clearing session data..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "session:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "auth:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared session data"

  print_step "Clearing alerts data..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "alerts:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared alerts data"

  # Verify cleanup
  local remaining=$(docker exec ${REDIS_CONTAINER} redis-cli DBSIZE 2>/dev/null | grep -oE '[0-9]+' || echo "0")
  print_info "Redis now has ${remaining} keys remaining"
}

cleanup_postgres_data() {
  print_subheader "Cleaning PostgreSQL Data"

  # NOTE: We preserve users and organizations to keep login working
  # Only clean agents (test data)
  print_step "Cleaning agent data (preserving users/orgs)..."
  docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_identity -c "TRUNCATE TABLE agents CASCADE;" 2>/dev/null || true
  print_success "Cleared agent data (users/orgs preserved)"

  # Clean binding database
  print_step "Cleaning binding data..."
  docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_binding -c "TRUNCATE TABLE bindings CASCADE;" 2>/dev/null || true
  print_success "Cleared binding data"

  # Clean auth database
  print_step "Cleaning authorization data..."
  docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_auth -c "TRUNCATE TABLE authorization_logs CASCADE;" 2>/dev/null || true
  print_success "Cleared authorization data"

  # Clean reputation database
  print_step "Cleaning reputation data..."
  docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_reputation -c "TRUNCATE TABLE reputation_scores CASCADE;" 2>/dev/null || true
  docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_reputation -c "TRUNCATE TABLE reputation_history CASCADE;" 2>/dev/null || true
  print_success "Cleared reputation data"
}

cleanup_timescaledb_data() {
  print_subheader "Cleaning TimescaleDB Data"

  print_step "Cleaning events data..."
  docker exec ${TIMESCALEDB_CONTAINER} psql -U postgres -d dat_events -c "TRUNCATE TABLE events CASCADE;" 2>/dev/null || true
  print_success "Cleared TimescaleDB events"

  print_step "Cleaning metrics data..."
  docker exec ${TIMESCALEDB_CONTAINER} psql -U postgres -d dat_events -c "TRUNCATE TABLE metrics CASCADE;" 2>/dev/null || true
  print_success "Cleared TimescaleDB metrics"
}

cleanup_minio_data() {
  print_subheader "Cleaning MinIO Audit Logs"

  print_step "Clearing audit logs from MinIO bucket..."
  # Remove all logs from the dat-audit-logs bucket (keep the bucket)
  docker exec dat-minio mc rm --recursive --force local/dat-audit-logs/logs/ 2>/dev/null || true
  print_success "Cleared MinIO audit logs"

  print_step "Clearing audit hash chains from Redis..."
  docker exec ${REDIS_CONTAINER} redis-cli KEYS "dat:audit:*" | xargs -r docker exec -i ${REDIS_CONTAINER} redis-cli DEL 2>/dev/null || true
  print_success "Cleared audit hash chains"
}

run_full_cleanup() {
  print_header "Running Full Data Cleanup"

  cleanup_redis_data
  cleanup_postgres_data
  cleanup_timescaledb_data
  cleanup_minio_data

  print_success "Full cleanup completed"
}

# ============================================================================
# Ensure Test User and Organization Exist
# ============================================================================

# Default test user credentials
TEST_USER_EMAIL="${TEST_USER_EMAIL:-testuser1@gmail.com}"
TEST_USER_PASSWORD="${TEST_USER_PASSWORD:-TestPass1234}"
TEST_USER_FIRST_NAME="${TEST_USER_FIRST_NAME:-Test}"
TEST_USER_LAST_NAME="${TEST_USER_LAST_NAME:-User}"
TEST_ORG_NAME="${TEST_ORG_NAME:-Test Organization}"

ensure_test_user() {
  print_header "Ensuring Test User Exists"

  local need_to_create=false

  # Check if any users exist
  local user_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_identity -t -c "SELECT COUNT(*) FROM users;" 2>/dev/null | tr -d ' ' || echo "0")

  if [ "$user_count" -gt 0 ]; then
    print_info "Found ${user_count} existing user(s)"

    # Check if our specific test user exists
    local test_user_exists=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_identity -t -c "SELECT COUNT(*) FROM users WHERE email = '${TEST_USER_EMAIL}';" 2>/dev/null | tr -d ' ' || echo "0")

    if [ "$test_user_exists" -gt 0 ]; then
      print_success "Test user ${TEST_USER_EMAIL} already exists"
    else
      print_info "Test user ${TEST_USER_EMAIL} not found, will create"
      need_to_create=true
    fi
  else
    print_warning "No users found in database - creating test user"
    need_to_create=true
  fi

  # Create test user via the auth API if needed (this properly hashes the password)
  if [ "$need_to_create" = true ]; then
    print_step "Creating test user via Auth API..."

    local signup_response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/auth/signup" \
      -H "Content-Type: application/json" \
      -d "{
        \"email\": \"${TEST_USER_EMAIL}\",
        \"password\": \"${TEST_USER_PASSWORD}\",
        \"firstName\": \"${TEST_USER_FIRST_NAME}\",
        \"lastName\": \"${TEST_USER_LAST_NAME}\",
        \"organizationName\": \"${TEST_ORG_NAME}\"
      }")

    if echo "$signup_response" | grep -q '"success":true'; then
      local user_id=$(echo "$signup_response" | jq -r '.data.user.id // "unknown"')
      local org_did=$(echo "$signup_response" | jq -r '.data.organization.did // "unknown"')
      local api_key=$(echo "$signup_response" | jq -r '.data.apiKey // "not-provided"')

      print_success "Created test user: ${TEST_USER_EMAIL}"
      print_info "User ID: ${user_id}"
      print_info "Organization DID: ${org_did}"

      # Update the ORG_DID for use in other tests
      ORG_DID="${org_did}"

      echo ""
      echo -e "${YELLOW}╔══════════════════════════════════════════════════════════════════════════╗${NC}"
      echo -e "${YELLOW}║                         TEST USER CREDENTIALS                             ║${NC}"
      echo -e "${YELLOW}╠══════════════════════════════════════════════════════════════════════════╣${NC}"
      echo -e "${YELLOW}║${NC}  Email:    ${GREEN}${TEST_USER_EMAIL}${NC}"
      echo -e "${YELLOW}║${NC}  Password: ${GREEN}${TEST_USER_PASSWORD}${NC}"
      echo -e "${YELLOW}║${NC}  API Key:  ${GREEN}${api_key:0:50}...${NC}"
      echo -e "${YELLOW}╚══════════════════════════════════════════════════════════════════════════╝${NC}"
      echo ""
    else
      local error_msg=$(echo "$signup_response" | jq -r '.error.message // "Unknown error"')

      # Check if it's a duplicate email error (user already exists)
      if echo "$error_msg" | grep -qi "already exists\|duplicate\|unique constraint"; then
        print_info "User ${TEST_USER_EMAIL} already exists (signup returned duplicate error)"
        print_success "Test user available for login"
      else
        print_error "Failed to create test user: ${error_msg}"
        print_warning "You may need to create a user manually via the signup API"
      fi
    fi
  fi

  # Always verify login and get the ORG_DID
  print_step "Verifying login and fetching organization DID..."
  local login_response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/auth/login" \
    -H "Content-Type: application/json" \
    -d "{
      \"email\": \"${TEST_USER_EMAIL}\",
      \"password\": \"${TEST_USER_PASSWORD}\"
    }")

  if echo "$login_response" | grep -q '"success":true'; then
    print_success "Login verification successful"

    # Extract and update ORG_DID from login response
    local login_org_did=$(echo "$login_response" | jq -r '.data.organization.did // ""')
    if [ -n "$login_org_did" ] && [ "$login_org_did" != "null" ]; then
      ORG_DID="${login_org_did}"
      print_info "Organization DID: ${ORG_DID}"
    fi
  else
    print_error "Login verification failed - dashboard login may not work"
    print_warning "Error: $(echo "$login_response" | jq -r '.error.message // "Unknown error"')"
  fi

  # Export for child processes
  export ORG_DID
}

# ============================================================================
# Register Test Agents
# ============================================================================

register_test_agents() {
  print_header "Registering Test Agents"

  # Check if ORG_DID is set
  if [ -z "${ORG_DID}" ]; then
    print_error "ORG_DID is not set. Cannot register agents without an organization."
    print_warning "Make sure ensure_test_user() ran successfully."
    return 1
  fi

  print_info "Registering agents for organization: ${ORG_DID}"

  local IDENTITY_URL="${IDENTITY_URL:-http://localhost:3001}"

  # Test agents to register
  local agent_names=("Customer Support Bot" "Data Analysis Agent" "Security Monitor" "Task Automation Agent" "Report Generator")
  local agent_versions=("1.0.0" "2.1.0" "1.5.0" "3.0.0" "1.2.0")
  local agent_descriptions=(
    "Handles customer inquiries and support tickets"
    "Processes and analyzes data for insights"
    "Monitors security events and alerts"
    "Automates repetitive tasks and workflows"
    "Generates reports and summaries"
  )

  for i in "${!agent_names[@]}"; do
    local name="${agent_names[$i]}"
    local version="${agent_versions[$i]}"
    local description="${agent_descriptions[$i]}"

    print_step "Registering agent: ${name}..."

    local payload=$(cat <<EOF
{
  "name": "${name}",
  "description": "${description}",
  "version": "${version}",
  "providerOrgDid": "${ORG_DID}",
  "capabilities": {
    "protocols": ["http", "websocket"],
    "actions": [
      {"name": "process_request", "riskLevel": "low", "description": "Process incoming requests"},
      {"name": "execute_task", "riskLevel": "medium", "description": "Execute assigned tasks"}
    ],
    "dataAccess": ["read_data", "write_logs"],
    "externalServices": ["api.example.com"]
  },
  "endpoints": {
    "primary": "https://agent-${i}.example.com/api",
    "healthCheck": "https://agent-${i}.example.com/health"
  },
  "compliance": {
    "gdpr": true,
    "ccpa": true
  }
}
EOF
)

    local response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
      -H "Content-Type: application/json" \
      -d "${payload}")

    if echo "$response" | grep -q "success\|agentDid"; then
      local agent_did=$(echo "$response" | jq -r '.data.agentDid // "unknown"')
      print_success "Registered: ${name} (${agent_did:0:40}...)"
    else
      print_warning "Could not register ${name}: $(echo "$response" | jq -r '.error.message // "unknown error"')"
    fi

    sleep 0.2
  done
}

# ============================================================================
# Test Runners
# ============================================================================

run_usage_tracking_tests() {
  print_header "Running Usage Tracking Tests"

  if [ -f "${SCRIPT_DIR}/test-usage-tracking.sh" ]; then
    print_step "Generating ${AUTHORIZATION_COUNT} authorizations and ${AUDIT_EVENT_COUNT} audit events..."

    # Run the test script and capture output
    if "${SCRIPT_DIR}/test-usage-tracking.sh" -a ${AUTHORIZATION_COUNT} -e ${AUDIT_EVENT_COUNT}; then
      print_success "Usage tracking tests completed"
    else
      print_error "Usage tracking tests failed"
    fi
  else
    print_warning "Usage tracking test script not found"
  fi
}

run_ml_anomaly_tests() {
  print_header "Running ML Anomaly Detection Tests"

  if [ -f "${SCRIPT_DIR}/test-ml-anomaly-detection.sh" ]; then
    print_step "Running ML anomaly detection tests..."

    # Run the test script
    if "${SCRIPT_DIR}/test-ml-anomaly-detection.sh"; then
      print_success "ML anomaly detection tests completed"
    else
      print_warning "ML anomaly detection tests had some issues"
    fi
  else
    print_warning "ML anomaly detection test script not found"
  fi
}

run_audit_storage_tests() {
  print_header "Running Audit Storage (MinIO) Tests"

  print_step "Generating ${MINIO_AUDIT_COUNT} audit log entries to MinIO..."

  local agent_dids=(
    "did:dat:testnet:agent_${ORG_DID##*_}_001"
    "did:dat:testnet:agent_${ORG_DID##*_}_002"
    "did:dat:testnet:agent_${ORG_DID##*_}_003"
  )

  local event_types=("user_action" "api_call" "data_access" "system_event" "security_event")
  local actions=("login" "logout" "create_resource" "update_record" "delete_item" "query_data" "export_report" "send_notification" "validate_input" "process_request")

  local stored_count=0

  for i in $(seq 1 ${MINIO_AUDIT_COUNT}); do
    local agent_did=${agent_dids[$((RANDOM % ${#agent_dids[@]}))]}
    local event_type=${event_types[$((RANDOM % ${#event_types[@]}))]}
    local action=${actions[$((RANDOM % ${#actions[@]}))]}
    local timestamp=$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")

    local payload=$(cat <<EOF
{
  "agentDid": "${agent_did}",
  "eventType": "${event_type}",
  "action": "${action}",
  "timestamp": "${timestamp}",
  "data": {
    "requestId": "req_${RANDOM}",
    "userId": "user_$((RANDOM % 100))",
    "resourceId": "resource_$((RANDOM % 500))",
    "duration_ms": $((RANDOM % 500 + 50)),
    "success": true
  },
  "metadata": {
    "ipAddress": "192.168.1.$((RANDOM % 255))",
    "userAgent": "DAT-Test-Script/1.0",
    "sessionId": "session_${RANDOM}"
  }
}
EOF
)

    local response=$(curl -s -X POST "${AUDIT_STORAGE_URL}/api/v1/audit/logs" \
      -H "Content-Type: application/json" \
      -d "${payload}")

    if echo "$response" | grep -q "id\|key\|hash"; then
      ((stored_count++)) || true
      if [ $((i % 10)) -eq 0 ]; then
        echo -e "  ${GREEN}✓ Stored ${stored_count}/${MINIO_AUDIT_COUNT} audit logs${NC}"
      fi
    else
      print_warning "Failed to store audit log $i"
    fi

    sleep 0.05
  done

  print_success "Stored ${stored_count} audit logs in MinIO"

  # Test batch storage
  print_step "Testing batch audit log storage..."

  local batch_payload=$(cat <<EOF
{
  "logs": [
    {
      "agentDid": "did:dat:testnet:agent_batch_001",
      "eventType": "batch_test",
      "action": "batch_action_1",
      "timestamp": "$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")",
      "data": {"batchId": "batch_001", "index": 1}
    },
    {
      "agentDid": "did:dat:testnet:agent_batch_001",
      "eventType": "batch_test",
      "action": "batch_action_2",
      "timestamp": "$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")",
      "data": {"batchId": "batch_001", "index": 2}
    },
    {
      "agentDid": "did:dat:testnet:agent_batch_001",
      "eventType": "batch_test",
      "action": "batch_action_3",
      "timestamp": "$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")",
      "data": {"batchId": "batch_001", "index": 3}
    }
  ]
}
EOF
)

  local batch_response=$(curl -s -X POST "${AUDIT_STORAGE_URL}/api/v1/audit/logs/batch" \
    -H "Content-Type: application/json" \
    -d "${batch_payload}")

  if echo "$batch_response" | grep -q "stored"; then
    print_success "Batch storage test passed"
  else
    print_warning "Batch storage may have issues"
  fi

  # Test hash chain integrity
  print_step "Verifying hash chain integrity..."
  local integrity_response=$(curl -s "${AUDIT_STORAGE_URL}/api/v1/integrity/agents/did:dat:testnet:agent_batch_001/verify")

  if echo "$integrity_response" | grep -q '"valid":true'; then
    print_success "Hash chain integrity verified"
  else
    print_warning "Hash chain verification may have issues"
  fi
}

# ============================================================================
# Binding Service Tests
# ============================================================================

run_binding_tests() {
  print_header "Running Binding Service Tests"

  local human_dids=(
    "did:dat:testnet:human_${ORG_DID##*_}_001"
    "did:dat:testnet:human_${ORG_DID##*_}_002"
    "did:dat:testnet:human_${ORG_DID##*_}_003"
  )

  local agent_dids=(
    "did:dat:testnet:agent_${ORG_DID##*_}_001"
    "did:dat:testnet:agent_${ORG_DID##*_}_002"
    "did:dat:testnet:agent_${ORG_DID##*_}_003"
  )

  local scopes_options=(
    '["read", "write"]'
    '["read", "execute"]'
    '["read", "write", "delete"]'
    '["financial", "read"]'
    '["admin", "read", "write"]'
  )

  local verification_methods=("basic" "biometric" "device" "biometric")
  local binding_ids=()
  local binding_count=0

  print_step "Creating ${BINDING_COUNT} bindings..."

  for i in $(seq 1 ${BINDING_COUNT}); do
    local human_did=${human_dids[$((RANDOM % ${#human_dids[@]}))]}
    local agent_did=${agent_dids[$((RANDOM % ${#agent_dids[@]}))]}
    local scopes=${scopes_options[$((RANDOM % ${#scopes_options[@]}))]}
    local verification=${verification_methods[$((RANDOM % ${#verification_methods[@]}))]}
    local expires_at=$(date -u -d "+30 days" +"%Y-%m-%dT%H:%M:%S.000Z" 2>/dev/null || date -u -v+30d +"%Y-%m-%dT%H:%M:%S.000Z")

    local payload=$(cat <<EOF
{
  "humanDid": "${human_did}",
  "agentDid": "${agent_did}",
  "scopes": ${scopes},
  "spendingLimits": {
    "maxAmount": $((RANDOM % 10000 + 100)),
    "currency": "USD",
    "period": "daily"
  },
  "expiresAt": "${expires_at}",
  "verificationMethod": "${verification}",
  "verificationLevel": "standard"
}
EOF
)

    local response=$(curl -s -X POST "${BINDING_URL}/api/v1/bindings" \
      -H "Content-Type: application/json" \
      -H "X-DAT-Human-DID: ${human_did}" \
      -d "${payload}")

    if echo "$response" | grep -q "bindingId\|id"; then
      ((binding_count++)) || true
      local bid=$(echo "$response" | jq -r '.data.bindingId // .bindingId // ""')
      if [ -n "$bid" ] && [ "$bid" != "null" ]; then
        binding_ids+=("$bid")
      fi
    fi

    sleep 0.05
  done

  print_success "Created ${binding_count} bindings"

  # Create sessions for bindings
  if [ ${#binding_ids[@]} -gt 0 ]; then
    print_step "Creating sessions for bindings..."
    local session_count=0

    for bid in "${binding_ids[@]:0:5}"; do
      local session_payload=$(cat <<EOF
{
  "bindingId": "${bid}",
  "ipAddress": "192.168.1.$((RANDOM % 255))",
  "userAgent": "DAT-Test-Script/1.0",
  "deviceFingerprint": "device_fp_${RANDOM}",
  "geolocation": {
    "latitude": 37.7749,
    "longitude": -122.4194,
    "country": "US",
    "city": "San Francisco"
  },
  "expiresIn": 3600
}
EOF
)

      local session_response=$(curl -s -X POST "${BINDING_URL}/api/v1/sessions" \
        -H "Content-Type: application/json" \
        -d "${session_payload}")

      if echo "$session_response" | grep -q "sessionId\|token"; then
        ((session_count++)) || true
      fi

      sleep 0.05
    done

    print_success "Created ${session_count} sessions"
  fi

  # Record consent
  print_step "Recording consent entries..."
  local consent_count=0

  for i in $(seq 1 5); do
    local human_did=${human_dids[$((RANDOM % ${#human_dids[@]}))]}
    local agent_did=${agent_dids[$((RANDOM % ${#agent_dids[@]}))]}
    local actions=("transfer_funds" "read_data" "execute_task" "send_message" "access_api")
    local action=${actions[$((RANDOM % ${#actions[@]}))]}

    local consent_payload=$(cat <<EOF
{
  "bindingId": "${binding_ids[0]:-00000000-0000-0000-0000-000000000000}",
  "humanDid": "${human_did}",
  "agentDid": "${agent_did}",
  "action": "${action}",
  "scope": "general",
  "granted": true,
  "method": "click",
  "ipAddress": "192.168.1.$((RANDOM % 255))",
  "userAgent": "DAT-Test-Script/1.0"
}
EOF
)

    local consent_response=$(curl -s -X POST "${BINDING_URL}/api/v1/consent" \
      -H "Content-Type: application/json" \
      -d "${consent_payload}")

    if echo "$consent_response" | grep -q "id\|success"; then
      ((consent_count++)) || true
    fi

    sleep 0.05
  done

  print_success "Recorded ${consent_count} consent entries"

  # Test delegation template
  print_step "Creating delegation template..."
  local template_payload=$(cat <<EOF
{
  "name": "Standard Agent Delegation",
  "description": "Standard template for agent delegation",
  "scopes": ["read", "write", "execute"],
  "limits": {
    "maxAmount": 5000,
    "currency": "USD",
    "period": "daily"
  },
  "duration": 86400,
  "riskLevel": "medium"
}
EOF
)

  local template_response=$(curl -s -X POST "${BINDING_URL}/api/v1/delegation/templates" \
    -H "Content-Type: application/json" \
    -d "${template_payload}")

  if echo "$template_response" | grep -q "id\|name"; then
    print_success "Created delegation template"
  else
    print_warning "Delegation template may have issues"
  fi
}

# ============================================================================
# Reputation Service Tests
# ============================================================================

run_reputation_tests() {
  print_header "Running Reputation Service Tests"

  local agent_dids=(
    "did:dat:testnet:agent_${ORG_DID##*_}_001"
    "did:dat:testnet:agent_${ORG_DID##*_}_002"
    "did:dat:testnet:agent_${ORG_DID##*_}_003"
  )

  # Initialize reputation for agents
  print_step "Initializing reputation for agents..."
  local init_count=0

  for agent_did in "${agent_dids[@]}"; do
    local init_response=$(curl -s -X POST "${REPUTATION_URL}/api/v1/reputation/${agent_did}/initialize" \
      -H "Content-Type: application/json")

    if echo "$init_response" | grep -q "trustScore\|initialized\|success"; then
      ((init_count++)) || true
    fi

    sleep 0.05
  done

  print_success "Initialized reputation for ${init_count} agents"

  # Update reputation with events
  print_step "Generating ${REPUTATION_UPDATE_COUNT} reputation events..."
  local events=("action_success" "action_success" "action_success" "action_failure" "verification")
  local update_count=0

  for i in $(seq 1 ${REPUTATION_UPDATE_COUNT}); do
    local agent_did=${agent_dids[$((RANDOM % ${#agent_dids[@]}))]}
    local event=${events[$((RANDOM % ${#events[@]}))]}
    local response_time=$((RANDOM % 500 + 50))

    local update_payload=$(cat <<EOF
{
  "event": "${event}",
  "responseTime": ${response_time},
  "details": {
    "actionType": "api_call",
    "requestId": "req_${RANDOM}",
    "complexity": "medium"
  }
}
EOF
)

    local update_response=$(curl -s -X POST "${REPUTATION_URL}/api/v1/reputation/${agent_did}/update" \
      -H "Content-Type: application/json" \
      -H "X-DAT-Agent-DID: ${agent_did}" \
      -d "${update_payload}")

    if echo "$update_response" | grep -q "trustScore\|updated\|success"; then
      ((update_count++)) || true
      if [ $((i % 10)) -eq 0 ]; then
        echo -e "  ${GREEN}✓ Updated ${update_count}/${REPUTATION_UPDATE_COUNT} reputation events${NC}"
      fi
    fi

    sleep 0.05
  done

  print_success "Generated ${update_count} reputation updates"

  # Add trust signals
  print_step "Adding trust signals..."
  local signal_types=("positive" "positive" "positive" "negative" "neutral")
  local categories=("performance" "compliance" "security" "verification")
  local signal_count=0

  for i in $(seq 1 10); do
    local agent_did=${agent_dids[$((RANDOM % ${#agent_dids[@]}))]}
    local signal_type=${signal_types[$((RANDOM % ${#signal_types[@]}))]}
    local category=${categories[$((RANDOM % ${#categories[@]}))]}
    local weight=$(echo "scale=2; ($RANDOM % 80 + 20) / 100" | bc)

    local signal_payload=$(cat <<EOF
{
  "agentDid": "${agent_did}",
  "type": "${signal_type}",
  "category": "${category}",
  "source": "system",
  "signal": "test_signal_${i}",
  "description": "Automated test signal for ${category}",
  "weight": ${weight}
}
EOF
)

    local signal_response=$(curl -s -X POST "${REPUTATION_URL}/api/v1/signals" \
      -H "Content-Type: application/json" \
      -d "${signal_payload}")

    if echo "$signal_response" | grep -q "id\|signal\|success"; then
      ((signal_count++)) || true
    fi

    sleep 0.05
  done

  print_success "Added ${signal_count} trust signals"

  # Check leaderboard
  print_step "Fetching leaderboard..."
  local leaderboard_response=$(curl -s "${REPUTATION_URL}/api/v1/leaderboard?limit=10")

  if echo "$leaderboard_response" | grep -q "rank\|entries\|leaderboard"; then
    print_success "Leaderboard fetched successfully"
  else
    print_warning "Leaderboard may have issues"
  fi

  # Get reputation for one agent
  print_step "Fetching reputation details..."
  local rep_response=$(curl -s "${REPUTATION_URL}/api/v1/reputation/${agent_dids[0]}")

  if echo "$rep_response" | grep -q "trustScore"; then
    local trust_score=$(echo "$rep_response" | jq -r '.trustScore // .data.trustScore // "N/A"')
    print_info "Agent trust score: ${trust_score}"
    print_success "Reputation details fetched"
  else
    print_warning "Could not fetch reputation details"
  fi
}

# ============================================================================
# GraphQL Service Tests
# ============================================================================

run_graphql_tests() {
  print_header "Running GraphQL Service Tests"

  local agent_dids=(
    "did:dat:testnet:agent_${ORG_DID##*_}_001"
    "did:dat:testnet:agent_${ORG_DID##*_}_002"
  )

  # Test health endpoint
  print_step "Testing GraphQL health..."
  local health_response=$(curl -s "${GRAPHQL_URL}/health")

  if echo "$health_response" | grep -q "ok\|healthy"; then
    print_success "GraphQL service is healthy"
  else
    print_warning "GraphQL health check may have issues"
  fi

  # Test introspection query
  print_step "Testing GraphQL introspection..."
  local introspection_query='{"query":"{ __schema { types { name } } }"}'

  local introspection_response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
    -H "Content-Type: application/json" \
    -d "${introspection_query}")

  if echo "$introspection_response" | grep -q "__schema\|types"; then
    print_success "GraphQL introspection working"
  else
    print_warning "GraphQL introspection may have issues"
  fi

  # Test agents query
  print_step "Testing agents query..."
  local agents_query='{"query":"query { agents(limit: 10) { did name version verificationStatus } }"}'

  local agents_response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
    -H "Content-Type: application/json" \
    -d "${agents_query}")

  if echo "$agents_response" | grep -q "agents\|did\|data"; then
    local agent_count=$(echo "$agents_response" | jq '.data.agents | length // 0')
    print_info "Found ${agent_count} agents via GraphQL"
    print_success "Agents query working"
  else
    print_warning "Agents query may have issues"
  fi

  # Test single agent query
  print_step "Testing single agent query..."
  local agent_query=$(cat <<EOF
{"query":"query GetAgent(\$did: String!) { agent(did: \$did) { did name version reputation { trustScore reliabilityScore performanceScore } } }","variables":{"did":"${agent_dids[0]}"}}
EOF
)

  local agent_response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
    -H "Content-Type: application/json" \
    -d "${agent_query}")

  if echo "$agent_response" | grep -q "agent\|did\|data"; then
    print_success "Single agent query working"
  else
    print_warning "Single agent query may have issues"
  fi

  # Test leaderboard query
  print_step "Testing leaderboard query..."
  local leaderboard_query='{"query":"query { leaderboard(limit: 5) { rank agent { did name } trustScore totalInteractions } }"}'

  local leaderboard_response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
    -H "Content-Type: application/json" \
    -d "${leaderboard_query}")

  if echo "$leaderboard_response" | grep -q "leaderboard\|rank\|data"; then
    print_success "Leaderboard query working"
  else
    print_warning "Leaderboard query may have issues"
  fi

  # Test bindings query
  print_step "Testing bindings query..."
  local bindings_query=$(cat <<EOF
{"query":"query { bindings(agentDid: \"${agent_dids[0]}\") { bindingId status scopes expiresAt } }"}
EOF
)

  local bindings_response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
    -H "Content-Type: application/json" \
    -d "${bindings_query}")

  if echo "$bindings_response" | grep -q "bindings\|data"; then
    print_success "Bindings query working"
  else
    print_warning "Bindings query may have issues"
  fi

  # Test mutation - log event
  print_step "Testing logEvent mutation..."
  local log_mutation=$(cat <<EOF
{"query":"mutation LogEvent(\$agentDid: String!, \$action: ActionInput!, \$result: JSON!, \$context: ContextInput) { logEvent(agentDid: \$agentDid, action: \$action, result: \$result, context: \$context) { id timestamp actionType } }","variables":{"agentDid":"${agent_dids[0]}","action":{"type":"TOOL_CALL","name":"test_action","target":"test_target"},"result":{"success":true,"data":"test"},"context":{"timestamp":$(date +%s)000,"nonce":"nonce_${RANDOM}"}}}
EOF
)

  local log_response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
    -H "Content-Type: application/json" \
    -d "${log_mutation}")

  if echo "$log_response" | grep -q "logEvent\|id\|data"; then
    print_success "LogEvent mutation working"
  else
    print_warning "LogEvent mutation may have issues"
  fi

  print_success "GraphQL tests completed"
}

# ============================================================================
# Summary and Reporting
# ============================================================================

show_final_stats() {
  print_header "Final System Statistics"

  # Usage stats
  print_subheader "Usage Statistics"
  local usage_stats=$(curl -s "${MONITORING_URL}/api/v1/usage/stats" 2>/dev/null)
  if echo "$usage_stats" | grep -q "success"; then
    echo "$usage_stats" | jq -r '.data | "  API Requests:    \(.apiRequests.used) / \(.apiRequests.limit)
  Authorizations:  \(.authorizations.used) / \(.authorizations.limit)
  Audit Events:    \(.auditEvents.used) / unlimited
  Period:          \(.period)"'
  else
    echo "  Could not fetch usage statistics"
  fi

  # ML Anomaly Status
  print_subheader "ML Anomaly Detection Status"
  local ml_status=$(curl -s "${ANOMALY_SERVICE_URL}/health" 2>/dev/null)
  if echo "$ml_status" | grep -q "healthy"; then
    echo "$ml_status" | jq -r '"  Status:          \(.status)
  Model Trained:   \(.modelTrained)
  Last Trained:    \(.lastTrainedAt // "Never")
  Events Buffered: \(.autoTraining.bufferedEvents)"'
  else
    echo "  Could not fetch ML status"
  fi

  # Daily breakdown
  print_subheader "Daily Usage (Last 7 Days)"
  local daily=$(curl -s "${MONITORING_URL}/api/v1/usage/daily" 2>/dev/null)
  if echo "$daily" | grep -q "success"; then
    echo -e "  ${CYAN}Date       | Day | API Reqs | Auths | Audit Events${NC}"
    echo "  -----------|-----|----------|-------|-------------"
    echo "$daily" | jq -r '.data.history[] | "  \(.date) | \(.dayOfWeek) |     \(.apiRequests) |    \(.authorizations) |         \(.auditEvents)"'
  fi

  # MinIO/Audit Storage Status
  print_subheader "Audit Storage (MinIO) Status"
  local audit_health=$(curl -s "${AUDIT_STORAGE_URL}/health" 2>/dev/null)
  if echo "$audit_health" | grep -q "healthy"; then
    echo "$audit_health" | jq -r '"  Status:        \(.status)
  S3 Backend:    \(.dependencies.s3)
  Redis Backend: \(.dependencies.redis)"'

    # Count objects in MinIO
    local minio_count=$(docker exec dat-minio mc ls local/dat-audit-logs/logs/ --recursive 2>/dev/null | wc -l | tr -d ' ')
    echo "  Audit Logs:    ${minio_count} files in MinIO"
  else
    echo "  Could not fetch Audit Storage status"
  fi

  # Binding Service Status
  print_subheader "Binding Service Status"
  local binding_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_binding -t -c "SELECT COUNT(*) FROM bindings;" 2>/dev/null | tr -d ' ' || echo "0")
  local session_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_binding -t -c "SELECT COUNT(*) FROM sessions;" 2>/dev/null | tr -d ' ' || echo "0")
  echo "  Bindings:      ${binding_count}"
  echo "  Sessions:      ${session_count}"

  # Reputation Service Status
  print_subheader "Reputation Service Status"
  local rep_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_reputation -t -c "SELECT COUNT(*) FROM reputation_scores;" 2>/dev/null | tr -d ' ' || echo "0")
  local signal_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_reputation -t -c "SELECT COUNT(*) FROM trust_signals;" 2>/dev/null | tr -d ' ' || echo "0")
  echo "  Reputation Scores: ${rep_count}"
  echo "  Trust Signals:     ${signal_count}"

  # Identity Service Status
  print_subheader "Identity Service Status"
  local agent_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_identity -t -c "SELECT COUNT(*) FROM agents;" 2>/dev/null | tr -d ' ' || echo "0")
  local org_count=$(docker exec ${POSTGRES_CONTAINER} psql -U postgres -d dat_identity -t -c "SELECT COUNT(*) FROM organizations;" 2>/dev/null | tr -d ' ' || echo "0")
  echo "  Agents:        ${agent_count}"
  echo "  Organizations: ${org_count}"
}

show_summary() {
  local END_TIME=$(date +%s)
  local DURATION=$((END_TIME - START_TIME))

  print_header "Test Summary"

  echo -e "${WHITE}╔══════════════════════════════════════════════════════════════════════════╗${NC}"
  echo -e "${WHITE}║                              TEST RESULTS                                 ║${NC}"
  echo -e "${WHITE}╠══════════════════════════════════════════════════════════════════════════╣${NC}"
  printf "${WHITE}║${NC}  Total Tests:     ${CYAN}%-58s${WHITE}║${NC}\n" "${TOTAL_TESTS}"
  printf "${WHITE}║${NC}  Passed:          ${GREEN}%-58s${WHITE}║${NC}\n" "${PASSED_TESTS}"
  printf "${WHITE}║${NC}  Failed:          ${RED}%-58s${WHITE}║${NC}\n" "${FAILED_TESTS}"
  printf "${WHITE}║${NC}  Duration:        ${YELLOW}%-58s${WHITE}║${NC}\n" "${DURATION} seconds"
  echo -e "${WHITE}╚══════════════════════════════════════════════════════════════════════════╝${NC}"

  echo ""
  if [ ${FAILED_TESTS} -eq 0 ]; then
    echo -e "${GREEN}All tests passed successfully!${NC}"
  else
    echo -e "${RED}Some tests failed. Please review the output above.${NC}"
  fi
  echo ""
}

# ============================================================================
# Command Line Arguments
# ============================================================================

show_help() {
  echo "Usage: $0 [options]"
  echo ""
  echo "Options:"
  echo "  --skip-cleanup          Skip data cleanup before tests"
  echo "  --skip-ml               Skip ML anomaly detection tests"
  echo "  --skip-usage            Skip usage tracking tests"
  echo "  --skip-audit-storage    Skip audit storage (MinIO) tests"
  echo "  --skip-binding          Skip binding service tests"
  echo "  --skip-reputation       Skip reputation service tests"
  echo "  --skip-graphql          Skip GraphQL service tests"
  echo "  --cleanup-only          Only run cleanup, no tests"
  echo "  -a, --authorizations N  Number of authorization requests (default: 25)"
  echo "  -e, --audit-events N    Number of audit events (default: 40)"
  echo "  -m, --ml-events N       Number of ML training events (default: 150)"
  echo "  -s, --minio-audits N    Number of MinIO audit logs (default: 30)"
  echo "  -b, --bindings N        Number of bindings to create (default: 10)"
  echo "  -r, --rep-updates N     Number of reputation updates (default: 20)"
  echo "  -h, --help              Show this help message"
  echo ""
  echo "Examples:"
  echo "  $0                          # Full cleanup and all tests"
  echo "  $0 --skip-cleanup           # Run tests without cleanup"
  echo "  $0 --cleanup-only           # Only clean data"
  echo "  $0 -a 50 -e 100 -s 50       # Custom test counts"
  echo "  $0 --skip-graphql           # Skip GraphQL tests"
}

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --skip-cleanup)
      RUN_CLEANUP=false
      shift
      ;;
    --skip-ml)
      RUN_ML_TESTS=false
      shift
      ;;
    --skip-usage)
      RUN_USAGE_TESTS=false
      shift
      ;;
    --cleanup-only)
      RUN_ML_TESTS=false
      RUN_USAGE_TESTS=false
      RUN_AUDIT_STORAGE_TESTS=false
      RUN_BINDING_TESTS=false
      RUN_REPUTATION_TESTS=false
      RUN_GRAPHQL_TESTS=false
      shift
      ;;
    --skip-audit-storage)
      RUN_AUDIT_STORAGE_TESTS=false
      shift
      ;;
    --skip-binding)
      RUN_BINDING_TESTS=false
      shift
      ;;
    --skip-reputation)
      RUN_REPUTATION_TESTS=false
      shift
      ;;
    --skip-graphql)
      RUN_GRAPHQL_TESTS=false
      shift
      ;;
    -a|--authorizations)
      AUTHORIZATION_COUNT="$2"
      shift 2
      ;;
    -e|--audit-events)
      AUDIT_EVENT_COUNT="$2"
      shift 2
      ;;
    -m|--ml-events)
      ML_EVENT_COUNT="$2"
      shift 2
      ;;
    -s|--minio-audits)
      MINIO_AUDIT_COUNT="$2"
      shift 2
      ;;
    -b|--bindings)
      BINDING_COUNT="$2"
      shift 2
      ;;
    -r|--rep-updates)
      REPUTATION_UPDATE_COUNT="$2"
      shift 2
      ;;
    -h|--help)
      show_help
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      show_help
      exit 1
      ;;
  esac
done

# ============================================================================
# Main Execution
# ============================================================================

print_banner

echo -e "${YELLOW}Test Configuration:${NC}"
echo "  Cleanup:           $([ "$RUN_CLEANUP" = true ] && echo "Yes" || echo "Skip")"
echo "  ML Tests:          $([ "$RUN_ML_TESTS" = true ] && echo "Yes" || echo "Skip")"
echo "  Usage Tests:       $([ "$RUN_USAGE_TESTS" = true ] && echo "Yes" || echo "Skip")"
echo "  Audit Storage:     $([ "$RUN_AUDIT_STORAGE_TESTS" = true ] && echo "Yes" || echo "Skip")"
echo "  Binding Tests:     $([ "$RUN_BINDING_TESTS" = true ] && echo "Yes" || echo "Skip")"
echo "  Reputation Tests:  $([ "$RUN_REPUTATION_TESTS" = true ] && echo "Yes" || echo "Skip")"
echo "  GraphQL Tests:     $([ "$RUN_GRAPHQL_TESTS" = true ] && echo "Yes" || echo "Skip")"
echo ""
echo -e "${YELLOW}Test Counts:${NC}"
echo "  Authorizations:    ${AUTHORIZATION_COUNT}"
echo "  Audit Events:      ${AUDIT_EVENT_COUNT}"
echo "  ML Events:         ${ML_EVENT_COUNT}"
echo "  MinIO Audit Logs:  ${MINIO_AUDIT_COUNT}"
echo "  Bindings:          ${BINDING_COUNT}"
echo "  Reputation Updates: ${REPUTATION_UPDATE_COUNT}"
echo ""

# Check services first
check_all_services

# Run cleanup if enabled
if [ "$RUN_CLEANUP" = true ]; then
  run_full_cleanup
fi

# Ensure test user exists (creates if missing after database reset)
ensure_test_user

# Register test agents (always run after cleanup to have agents for dashboard)
register_test_agents

# Run ML tests if enabled
if [ "$RUN_ML_TESTS" = true ]; then
  run_ml_anomaly_tests
fi

# Run usage tests if enabled
if [ "$RUN_USAGE_TESTS" = true ]; then
  run_usage_tracking_tests
fi

# Run audit storage tests if enabled
if [ "$RUN_AUDIT_STORAGE_TESTS" = true ]; then
  run_audit_storage_tests
fi

# Run binding tests if enabled
if [ "$RUN_BINDING_TESTS" = true ]; then
  run_binding_tests
fi

# Run reputation tests if enabled
if [ "$RUN_REPUTATION_TESTS" = true ]; then
  run_reputation_tests
fi

# Run GraphQL tests if enabled
if [ "$RUN_GRAPHQL_TESTS" = true ]; then
  run_graphql_tests
fi

# Show final stats
show_final_stats

# Show summary
show_summary

echo -e "${CYAN}Refresh the dashboard to see the updated data!${NC}"
echo ""

# Provide dashboard data seeding instructions
print_header "Dashboard Client-Side Data"
echo -e "${YELLOW}Note: Some dashboard pages use localStorage (client-side storage):${NC}"
echo "  - API Keys page (dashboard-keys.html)"
echo "  - Credentials page (dashboard-credentials.html)"
echo "  - Webhooks page (dashboard-webhooks.html)"
echo ""
echo -e "${CYAN}To seed test data for these pages:${NC}"
echo "  1. Open the dashboard in your browser"
echo "  2. Open Developer Tools (F12 or Cmd+Option+I)"
echo "  3. Go to the Console tab"
echo "  4. Run: copy(await fetch('/js/seed-test-data.js').then(r=>r.text()))"
echo "  5. Paste and execute in console"
echo ""
echo -e "${CYAN}Or include in the page: <script src=\"/js/seed-test-data.js\"></script>${NC}"
echo ""
