#!/bin/bash

# ============================================================================
# DAT Platform - ML Anomaly Detection & Auto-Training Test
# ============================================================================
# This script tests the ML anomaly detection system including:
# - Service health checks
# - Event generation and buffering
# - Auto-training trigger and monitoring
# - Anomaly detection with various scenarios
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
BASE_URL="${ANOMALY_SERVICE_URL:-http://localhost:3008}"
ORG_DID="${ORG_DID:-did:dat:testnet:org_dat_5e4cd664}"
AGENT_DID="did:dat:testnet:agent_${ORG_DID##*_}_ml_$(date +%s | tail -c 5)"
EVENT_COUNT=120  # More than AUTO_TRAIN_MIN_EVENTS (100)

# Track test results
TESTS_PASSED=0
TESTS_FAILED=0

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
  echo -e "${YELLOW}! $1${NC}"
}

print_info() {
  echo -e "  $1"
}

# ============================================================================
# STEP 1: Check Service Health
# ============================================================================

check_service_health() {
  print_header "STEP 1: Check Anomaly Detection Service Health"

  print_step "Checking service at $BASE_URL/health..."

  HEALTH_RESPONSE=$(curl -s "$BASE_URL/health" 2>/dev/null || echo '{"error": "connection failed"}')

  if echo "$HEALTH_RESPONSE" | jq -e '.status == "healthy"' > /dev/null 2>&1; then
    print_success "Service is healthy"

    # Extract training status
    TRAINED=$(echo "$HEALTH_RESPONSE" | jq -r '.modelTrained // false')
    LAST_TRAINED=$(echo "$HEALTH_RESPONSE" | jq -r '.lastTrainedAt // "never"')
    BUFFERED=$(echo "$HEALTH_RESPONSE" | jq -r '.autoTraining.bufferedEvents // 0')

    print_info "Model trained: $TRAINED"
    print_info "Last trained: $LAST_TRAINED"
    print_info "Events buffered: $BUFFERED"
  else
    print_error "Service is not healthy or not reachable"
    echo "$HEALTH_RESPONSE" | jq . 2>/dev/null || echo "$HEALTH_RESPONSE"
    exit 1
  fi
}

# ============================================================================
# STEP 2: Check Current Model Status
# ============================================================================

check_model_status() {
  print_header "STEP 2: Check Current Model Status"

  print_step "Fetching pipeline status..."

  STATUS_RESPONSE=$(curl -s "$BASE_URL/api/v1/status" 2>/dev/null)

  TRAINED=$(echo "$STATUS_RESPONSE" | jq -r '.modelTrained // false')
  BUFFERED=$(echo "$STATUS_RESPONSE" | jq -r '.autoTraining.bufferedEvents // 0')

  print_success "Retrieved model status"
  print_info "Models trained: $TRAINED"
  print_info "Events in buffer: $BUFFERED"

  echo ""
  echo "$STATUS_RESPONSE" | jq '.' 2>/dev/null
}

# ============================================================================
# STEP 3: Generate Sample Events
# ============================================================================

generate_sample_events() {
  print_header "STEP 3: Generate Sample Events for Training"

  print_step "Generating $EVENT_COUNT sample events..."

  GENERATE_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/generate-sample-events" \
    -H "Content-Type: application/json" \
    -d "{\"count\": $EVENT_COUNT, \"agentDids\": [\"$AGENT_DID\"]}" 2>/dev/null)

  if echo "$GENERATE_RESPONSE" | jq -e '.status == "success"' > /dev/null 2>&1; then
    GENERATED_COUNT=$(echo "$GENERATE_RESPONSE" | jq -r '.generated // 0')
    TOTAL_BUFFERED=$(echo "$GENERATE_RESPONSE" | jq -r '.totalBuffered // 0')
    print_success "Generated $GENERATED_COUNT sample events"
    print_info "Total buffered: $TOTAL_BUFFERED"
  else
    print_warning "Could not generate events via API (may be disabled in production)"
    echo "$GENERATE_RESPONSE" | jq . 2>/dev/null || echo "$GENERATE_RESPONSE"
  fi
}

# ============================================================================
# STEP 4: Trigger Auto-Training
# ============================================================================

trigger_auto_training() {
  print_header "STEP 4: Trigger Auto-Training"

  print_step "Triggering auto-training check..."

  TRAIN_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/train/auto" \
    -H "Content-Type: application/json" 2>/dev/null)

  echo "$TRAIN_RESPONSE" | jq '.' 2>/dev/null

  if echo "$TRAIN_RESPONSE" | jq -e '.trained == true or .alreadyTrained == true' > /dev/null 2>&1; then
    print_success "Models are trained!"
  elif echo "$TRAIN_RESPONSE" | jq -e '.training == true' > /dev/null 2>&1; then
    print_success "Training in progress..."
    sleep 5
  else
    print_info "Auto-training response received"
  fi
}

# ============================================================================
# STEP 5: Wait for Training Completion
# ============================================================================

wait_for_training() {
  print_header "STEP 5: Verify Training Status"

  print_step "Checking if models are trained..."

  STATUS_RESPONSE=$(curl -s "$BASE_URL/api/v1/status" 2>/dev/null)
  TRAINED=$(echo "$STATUS_RESPONSE" | jq -r '.modelTrained // false')

  if [ "$TRAINED" == "true" ]; then
    print_success "Models are trained and ready!"
  else
    print_warning "Models not yet trained - may need more events or manual training"

    # Try manual training
    print_step "Attempting manual training..."
    MANUAL_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/train/auto" -H "Content-Type: application/json" 2>/dev/null)
    echo "$MANUAL_RESPONSE" | jq '.' 2>/dev/null
  fi
}

# ============================================================================
# STEP 6: Test Anomaly Detection - Normal Behavior
# ============================================================================

test_normal_behavior() {
  print_header "STEP 6: Test Anomaly Detection - Normal Behavior"

  print_step "Sending normal behavior events for detection..."

  DETECT_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/detect" \
    -H "Content-Type: application/json" \
    -d "{
      \"agentDid\": \"$AGENT_DID\",
      \"events\": [
        {
          \"eventId\": \"evt_normal_1\",
          \"agentDid\": \"$AGENT_DID\",
          \"timestamp\": \"$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")\",
          \"actionType\": \"api_call\",
          \"actionName\": \"get_user_profile\",
          \"target\": \"user_123\",
          \"responseTime\": 120,
          \"status\": \"success\",
          \"amount\": 0,
          \"ipAddress\": \"192.168.1.100\",
          \"geolocation\": {\"latitude\": 37.7749, \"longitude\": -122.4194, \"country\": \"US\"}
        },
        {
          \"eventId\": \"evt_normal_2\",
          \"agentDid\": \"$AGENT_DID\",
          \"timestamp\": \"$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")\",
          \"actionType\": \"data_access\",
          \"actionName\": \"read_document\",
          \"target\": \"doc_456\",
          \"responseTime\": 85,
          \"status\": \"success\",
          \"amount\": 0,
          \"ipAddress\": \"192.168.1.100\",
          \"geolocation\": {\"latitude\": 37.7749, \"longitude\": -122.4194, \"country\": \"US\"}
        }
      ]
    }" 2>/dev/null)

  if echo "$DETECT_RESPONSE" | jq -e '.result' > /dev/null 2>&1; then
    RISK_SCORE=$(echo "$DETECT_RESPONSE" | jq -r '.result.overallScore // 0')
    RISK_LEVEL=$(echo "$DETECT_RESPONSE" | jq -r '.result.riskLevel // "unknown"')
    RECOMMENDATION=$(echo "$DETECT_RESPONSE" | jq -r '.result.recommendation // "unknown"')

    print_success "Normal behavior detection completed"
    print_info "Risk Score: $RISK_SCORE"
    print_info "Risk Level: $RISK_LEVEL"
    print_info "Recommendation: $RECOMMENDATION"

    echo ""
    echo "  Model Scores:"
    echo "$DETECT_RESPONSE" | jq '.result.modelScores' 2>/dev/null
  else
    print_error "Normal behavior detection failed"
    echo "$DETECT_RESPONSE" | jq . 2>/dev/null || echo "$DETECT_RESPONSE"
  fi
}

# ============================================================================
# STEP 7: Test Anomaly Detection - High Velocity
# ============================================================================

test_velocity_anomaly() {
  print_header "STEP 7: Test Anomaly Detection - High Velocity Pattern"

  print_step "Sending 50 rapid events (simulating bot-like behavior)..."

  # Build events array
  EVENTS="["
  for i in $(seq 1 50); do
    if [ $i -gt 1 ]; then EVENTS="$EVENTS,"; fi
    EVENTS="$EVENTS{
      \"eventId\": \"evt_velocity_$i\",
      \"agentDid\": \"${AGENT_DID}_velocity\",
      \"timestamp\": \"$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")\",
      \"actionType\": \"api_call\",
      \"actionName\": \"rapid_action_$i\",
      \"target\": \"target_$i\",
      \"responseTime\": 10,
      \"status\": \"success\",
      \"amount\": 100,
      \"ipAddress\": \"192.168.1.100\",
      \"geolocation\": {\"latitude\": 37.7749, \"longitude\": -122.4194, \"country\": \"US\"}
    }"
  done
  EVENTS="$EVENTS]"

  DETECT_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/detect" \
    -H "Content-Type: application/json" \
    -d "{\"agentDid\": \"${AGENT_DID}_velocity\", \"events\": $EVENTS}" 2>/dev/null)

  if echo "$DETECT_RESPONSE" | jq -e '.result' > /dev/null 2>&1; then
    RISK_SCORE=$(echo "$DETECT_RESPONSE" | jq -r '.result.overallScore // 0')
    RISK_LEVEL=$(echo "$DETECT_RESPONSE" | jq -r '.result.riskLevel // "unknown"')
    RECOMMENDATION=$(echo "$DETECT_RESPONSE" | jq -r '.result.recommendation // "unknown"')
    ANOMALIES=$(echo "$DETECT_RESPONSE" | jq -r '.result.anomalies | length // 0')

    print_success "High velocity detection completed"
    print_info "Risk Score: $RISK_SCORE"
    print_info "Risk Level: $RISK_LEVEL"
    print_info "Recommendation: $RECOMMENDATION"
    print_info "Anomalies detected: $ANOMALIES"

    echo ""
    echo "  Model Scores:"
    echo "$DETECT_RESPONSE" | jq '.result.modelScores' 2>/dev/null

    if [ "$ANOMALIES" -gt 0 ]; then
      echo ""
      echo "  Anomalies:"
      echo "$DETECT_RESPONSE" | jq '.result.anomalies[]' 2>/dev/null
    fi
  else
    print_error "Velocity anomaly detection failed"
    echo "$DETECT_RESPONSE" | jq . 2>/dev/null || echo "$DETECT_RESPONSE"
  fi
}

# ============================================================================
# STEP 8: Test Anomaly Detection - Geo Anomaly
# ============================================================================

test_geo_anomaly() {
  print_header "STEP 8: Test Anomaly Detection - Impossible Travel"

  print_step "Sending events with impossible travel pattern (US to UK in 1 minute)..."

  DETECT_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/detect" \
    -H "Content-Type: application/json" \
    -d "{
      \"agentDid\": \"${AGENT_DID}_geo\",
      \"events\": [
        {
          \"eventId\": \"evt_geo_1\",
          \"agentDid\": \"${AGENT_DID}_geo\",
          \"timestamp\": \"2026-02-03T00:00:00.000Z\",
          \"actionType\": \"authentication\",
          \"actionName\": \"login\",
          \"target\": \"system\",
          \"responseTime\": 100,
          \"status\": \"success\",
          \"amount\": 0,
          \"ipAddress\": \"192.168.1.1\",
          \"geolocation\": {\"latitude\": 37.7749, \"longitude\": -122.4194, \"country\": \"US\"}
        },
        {
          \"eventId\": \"evt_geo_2\",
          \"agentDid\": \"${AGENT_DID}_geo\",
          \"timestamp\": \"2026-02-03T00:01:00.000Z\",
          \"actionType\": \"authentication\",
          \"actionName\": \"login\",
          \"target\": \"system\",
          \"responseTime\": 100,
          \"status\": \"success\",
          \"amount\": 0,
          \"ipAddress\": \"10.0.0.1\",
          \"geolocation\": {\"latitude\": 51.5074, \"longitude\": -0.1278, \"country\": \"UK\"}
        }
      ]
    }" 2>/dev/null)

  if echo "$DETECT_RESPONSE" | jq -e '.result' > /dev/null 2>&1; then
    RISK_SCORE=$(echo "$DETECT_RESPONSE" | jq -r '.result.overallScore // 0')
    RISK_LEVEL=$(echo "$DETECT_RESPONSE" | jq -r '.result.riskLevel // "unknown"')
    RECOMMENDATION=$(echo "$DETECT_RESPONSE" | jq -r '.result.recommendation // "unknown"')
    ANOMALIES=$(echo "$DETECT_RESPONSE" | jq -r '.result.anomalies | length // 0')

    print_success "Geo anomaly detection completed"
    print_info "Risk Score: $RISK_SCORE"
    print_info "Risk Level: $RISK_LEVEL"
    print_info "Recommendation: $RECOMMENDATION"
    print_info "Anomalies detected: $ANOMALIES"

    echo ""
    echo "  Model Scores:"
    echo "$DETECT_RESPONSE" | jq '.result.modelScores' 2>/dev/null

    if [ "$ANOMALIES" -gt 0 ]; then
      echo ""
      echo "  Anomalies:"
      echo "$DETECT_RESPONSE" | jq '.result.anomalies[]' 2>/dev/null
    fi
  else
    print_error "Geo anomaly detection failed"
    echo "$DETECT_RESPONSE" | jq . 2>/dev/null || echo "$DETECT_RESPONSE"
  fi
}

# ============================================================================
# STEP 9: Test Risk Evaluation
# ============================================================================

test_risk_evaluation() {
  print_header "STEP 9: Test Quick Risk Evaluation"

  print_step "Evaluating risk for a high-value transaction..."

  EVAL_RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/evaluate" \
    -H "Content-Type: application/json" \
    -d "{
      \"agentDid\": \"$AGENT_DID\",
      \"actionType\": \"transfer\",
      \"actionName\": \"transfer_funds\",
      \"amount\": 50000
    }" 2>/dev/null)

  echo "$EVAL_RESPONSE" | jq '.' 2>/dev/null

  if echo "$EVAL_RESPONSE" | jq -e '.riskScore or .result' > /dev/null 2>&1; then
    print_success "Risk evaluation completed"
  else
    print_warning "Risk evaluation endpoint may have different structure"
  fi
}

# ============================================================================
# STEP 10: Display Final Summary
# ============================================================================

display_final_status() {
  print_header "STEP 10: Final Status Summary"

  STATUS_RESPONSE=$(curl -s "$BASE_URL/api/v1/status" 2>/dev/null)
  HEALTH_RESPONSE=$(curl -s "$BASE_URL/health" 2>/dev/null)

  TRAINED=$(echo "$HEALTH_RESPONSE" | jq -r '.modelTrained // false')
  BUFFERED=$(echo "$HEALTH_RESPONSE" | jq -r '.autoTraining.bufferedEvents // 0')
  LAST_TRAINED=$(echo "$HEALTH_RESPONSE" | jq -r '.lastTrainedAt // "never"')

  echo -e "  ┌─────────────────────────────────────────────────────────┐"
  echo -e "  │         ${CYAN}ML ANOMALY DETECTION STATUS${NC}                     │"
  echo -e "  ├─────────────────────────────────────────────────────────┤"
  echo -e "  │  Models Trained:      $([ "$TRAINED" == "true" ] && echo "${GREEN}YES${NC}" || echo "${RED}NO${NC}")                             │"
  echo -e "  │  Events Buffered:     $BUFFERED                                   │"
  echo -e "  │  Last Trained:        ${LAST_TRAINED:0:19}              │"
  echo -e "  └─────────────────────────────────────────────────────────┘"

  echo ""
  echo -e "  ┌─────────────────────────────────────────────────────────┐"
  echo -e "  │         ${CYAN}TEST RESULTS SUMMARY${NC}                            │"
  echo -e "  ├─────────────────────────────────────────────────────────┤"
  echo -e "  │  Tests Passed:        ${GREEN}$TESTS_PASSED${NC}                                 │"
  echo -e "  │  Tests Failed:        ${RED}$TESTS_FAILED${NC}                                 │"
  echo -e "  └─────────────────────────────────────────────────────────┘"

  echo ""
  echo -e "  ${CYAN}Configuration:${NC}"
  echo "$STATUS_RESPONSE" | jq '.config' 2>/dev/null

  echo ""
  echo -e "  ${CYAN}Auto-Training Settings:${NC}"
  echo "$STATUS_RESPONSE" | jq '.autoTraining' 2>/dev/null
}

# ============================================================================
# MAIN EXECUTION
# ============================================================================

main() {
  echo ""
  echo -e "${CYAN}╔════════════════════════════════════════════════════════════════════════╗${NC}"
  echo -e "${CYAN}║       DAT Platform - ML Anomaly Detection & Auto-Training Test        ║${NC}"
  echo -e "${CYAN}╚════════════════════════════════════════════════════════════════════════╝${NC}"
  echo ""
  echo -e "  ${BLUE}Service URL:${NC} $BASE_URL"
  echo -e "  ${BLUE}Test Agent:${NC}  $AGENT_DID"
  echo -e "  ${BLUE}Event Count:${NC} $EVENT_COUNT"
  echo ""

  # Run all test steps
  check_service_health
  check_model_status
  generate_sample_events
  trigger_auto_training
  wait_for_training
  test_normal_behavior
  test_velocity_anomaly
  test_geo_anomaly
  test_risk_evaluation
  display_final_status

  echo ""
  echo -e "${CYAN}============================================================================${NC}"
  echo -e "${CYAN}  Test Complete!${NC}"
  echo -e "${CYAN}============================================================================${NC}"
  echo ""
  echo -e "  ${BLUE}Useful commands:${NC}"
  echo -e "  - Check Redis buffer: docker exec dat-redis redis-cli LLEN 'dat:anomaly:events_buffer'"
  echo -e "  - Check models: docker exec dat-redis redis-cli KEYS 'dat:models:*'"
  echo -e "  - View logs: docker logs dat-anomaly-detection-service --tail 50"
  echo ""
}

# Run main function
main "$@"
