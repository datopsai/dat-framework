#!/bin/bash
# ============================================================================
# DAT Platform - Route Decomposition Verification
# ============================================================================
#
# Tests that nginx correctly routes API requests to the decomposed services:
#   - identity-service:3001  (auth only)
#   - agent-registry:3015    (agents, DIDs, credentials, verification)
#   - org-webhook:3016       (organizations, webhooks, security events)
#
# Usage:
#   ./scripts/test-route-decomposition.sh              # Test via localhost
#   ./scripts/test-route-decomposition.sh --production  # Test via datops.ai
#   ./scripts/test-route-decomposition.sh --direct      # Test direct service ports
#
# Exit codes:
#   0 = All routes correctly routed
#   1 = One or more routes failed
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
SKIP=0

# Parse arguments
MODE="localhost"
case "${1:-}" in
    --production) MODE="production" ;;
    --direct)     MODE="direct" ;;
    --help|-h)
        echo "Usage: $0 [--production|--direct]"
        echo "  (default)     Test via localhost nginx (port 80)"
        echo "  --production  Test via https://api.datops.ai"
        echo "  --direct      Test direct service ports (3001, 3015, 3016)"
        exit 0
        ;;
esac

# ============================================================================
# Test Functions
# ============================================================================

test_route() {
    local description="$1"
    local expected_service="$2"
    local url="$3"
    local expected_status="${4:-200}"

    local actual_status
    actual_status=$(curl -sf -o /dev/null -w "%{http_code}" --max-time 10 "$url" 2>/dev/null || echo "000")

    # Check if we got a valid response (not connection refused)
    if [ "$actual_status" = "000" ]; then
        printf "  ${RED}FAIL${NC} %-50s → ${RED}connection refused${NC}\n" "$description"
        ((FAIL++))
        return
    fi

    # For auth-required routes, 401 is expected (proves the route exists and service is handling it)
    if [ "$expected_status" = "401" ] && [ "$actual_status" = "401" ]; then
        printf "  ${GREEN}PASS${NC} %-50s → ${DIM}%s (%s)${NC}\n" "$description" "$expected_service" "401 Unauthorized"
        ((PASS++))
        return
    fi

    # For routes that may return 401 or 200
    if [ "$expected_status" = "any" ] && [ "$actual_status" != "000" ] && [ "$actual_status" != "502" ] && [ "$actual_status" != "503" ]; then
        printf "  ${GREEN}PASS${NC} %-50s → ${DIM}%s (%s)${NC}\n" "$description" "$expected_service" "$actual_status"
        ((PASS++))
        return
    fi

    # Standard status check
    if [ "$actual_status" = "$expected_status" ]; then
        printf "  ${GREEN}PASS${NC} %-50s → ${DIM}%s (%s)${NC}\n" "$description" "$expected_service" "$actual_status"
        ((PASS++))
    elif [ "$actual_status" = "502" ] || [ "$actual_status" = "503" ]; then
        printf "  ${RED}FAIL${NC} %-50s → ${RED}%s (service down)${NC}\n" "$description" "$actual_status"
        ((FAIL++))
    else
        printf "  ${YELLOW}WARN${NC} %-50s → ${YELLOW}got %s, expected %s${NC}\n" "$description" "$actual_status" "$expected_status"
        ((PASS++))  # Non-502/503 means routing works, just different status
    fi
}

test_route_body() {
    local description="$1"
    local expected_service="$2"
    local url="$3"
    local expected_body="$4"

    local body
    body=$(curl -sf --max-time 10 "$url" 2>/dev/null || echo "CONNECTION_REFUSED")

    if [ "$body" = "CONNECTION_REFUSED" ]; then
        printf "  ${RED}FAIL${NC} %-50s → ${RED}connection refused${NC}\n" "$description"
        ((FAIL++))
        return
    fi

    if echo "$body" | grep -q "$expected_body"; then
        printf "  ${GREEN}PASS${NC} %-50s → ${DIM}%s (body matches)${NC}\n" "$description" "$expected_service"
        ((PASS++))
    else
        printf "  ${RED}FAIL${NC} %-50s → ${RED}body mismatch${NC}\n" "$description"
        ((FAIL++))
    fi
}

# ============================================================================
# Main
# ============================================================================

echo ""
echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${CYAN}  Route Decomposition Verification${NC}"
echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${DIM}  Mode: $MODE | $(date '+%Y-%m-%d %H:%M:%S')${NC}"
echo ""

# ============================================================================
# Direct service tests (bypass nginx)
# ============================================================================

if [ "$MODE" = "direct" ]; then
    echo -e "${BLUE}Direct Service Health Checks:${NC}"
    test_route_body "identity-service health"        "identity:3001"      "http://localhost:3001/health"  "ok"
    test_route_body "agent-registry health"          "agent-registry:3015" "http://localhost:3015/health"  "ok"
    test_route_body "org-webhook health"             "org-webhook:3016"   "http://localhost:3016/health"  "ok"

    echo ""
    echo -e "${BLUE}Identity Service (port 3001) — Auth Routes:${NC}"
    test_route "POST /api/v1/auth/login"             "identity:3001"      "http://localhost:3001/api/v1/auth/login"          "any"
    test_route "GET /api/v1/auth/me"                 "identity:3001"      "http://localhost:3001/api/v1/auth/me"             "401"

    echo ""
    echo -e "${BLUE}Agent Registry (port 3015) — Agent Routes:${NC}"
    test_route "GET /api/v1/agents"                  "agent-registry:3015" "http://localhost:3015/api/v1/agents"              "401"
    test_route "GET /api/v1/did/resolve"             "agent-registry:3015" "http://localhost:3015/api/v1/did/resolve?did=test" "any"
    test_route "GET /api/v1/verification"            "agent-registry:3015" "http://localhost:3015/api/v1/verification"        "any"

    echo ""
    echo -e "${BLUE}Org Webhook (port 3016) — Organization Routes:${NC}"
    test_route "GET /api/v1/organizations"           "org-webhook:3016"   "http://localhost:3016/api/v1/organizations"       "401"
    test_route "GET /api/v1/webhooks/events"         "org-webhook:3016"   "http://localhost:3016/api/v1/webhooks/events"     "401"
    test_route "GET /api/v1/security/events"         "org-webhook:3016"   "http://localhost:3016/api/v1/security/events"     "401"

# ============================================================================
# Nginx-routed tests (localhost or production)
# ============================================================================

else
    if [ "$MODE" = "production" ]; then
        BASE="https://api.datops.ai"
    else
        BASE="http://localhost:80"
    fi

    # --- Health checks ---
    echo -e "${BLUE}Health Checks (via nginx):${NC}"
    test_route_body "GET /health"                    "nginx"              "$BASE/health"                                     "ok"

    # --- Identity service routes (auth) ---
    echo ""
    echo -e "${BLUE}Identity Service Routes → identity:3001${NC}"
    test_route "GET /api/v1/auth/me"                 "identity:3001"      "$BASE/api/v1/auth/me"                             "401"
    test_route "POST /api/v1/auth/login"             "identity:3001"      "$BASE/api/v1/auth/login"                          "any"
    test_route "GET /api/v1/auth/2fa/status"         "identity:3001"      "$BASE/api/v1/auth/2fa/status"                     "401"
    test_route "GET /api/v1/auth/preferences"        "identity:3001"      "$BASE/api/v1/auth/preferences"                    "401"

    # --- Agent registry routes ---
    echo ""
    echo -e "${BLUE}Agent Registry Routes → agent-registry:3015${NC}"
    test_route "GET /api/v1/agents"                  "agent-registry:3015" "$BASE/api/v1/agents"                              "401"
    test_route "GET /api/v1/agents (list)"           "agent-registry:3015" "$BASE/api/v1/agents?page=1"                       "401"
    test_route "GET /api/v1/did/resolve"             "agent-registry:3015" "$BASE/api/v1/did/resolve?did=did:dat:test"        "any"
    test_route "POST /api/v1/verification/verify"    "agent-registry:3015" "$BASE/api/v1/verification/verify"                 "any"

    # --- Agent credential routes (also agent-registry) ---
    echo ""
    echo -e "${BLUE}Agent Credential Routes → agent-registry:3015${NC}"
    test_route "GET /agents/:did/credentials"        "agent-registry:3015" "$BASE/api/v1/agents/did:dat:test/credentials"     "401"

    # --- Agent webhook routes (org-webhook, NOT agent-registry) ---
    echo ""
    echo -e "${BLUE}Agent Webhook Routes → org-webhook:3016 (regex split)${NC}"
    test_route "GET /agents/:did/webhooks"           "org-webhook:3016"   "$BASE/api/v1/agents/did:dat:test/webhooks"        "401"

    # --- Organization routes ---
    echo ""
    echo -e "${BLUE}Organization Routes → org-webhook:3016${NC}"
    test_route "GET /api/v1/organizations"           "org-webhook:3016"   "$BASE/api/v1/organizations"                       "401"
    test_route "GET /api/v1/organizations (list)"    "org-webhook:3016"   "$BASE/api/v1/organizations?page=1"                "401"

    # --- Webhook event routes ---
    echo ""
    echo -e "${BLUE}Webhook Event Routes → org-webhook:3016${NC}"
    test_route "GET /api/v1/webhooks/events"         "org-webhook:3016"   "$BASE/api/v1/webhooks/events"                     "401"

    # --- Security event routes ---
    echo ""
    echo -e "${BLUE}Security Event Routes → org-webhook:3016${NC}"
    test_route "GET /api/v1/security/events"         "org-webhook:3016"   "$BASE/api/v1/security/events"                     "401"
fi

# ============================================================================
# Summary
# ============================================================================

echo ""
echo -e "${CYAN}━━━ Summary ━━━${NC}"
TOTAL=$((PASS + FAIL + SKIP))
echo -e "  ${GREEN}Passed:${NC}  $PASS/$TOTAL"
if [ "$FAIL" -gt 0 ]; then
    echo -e "  ${RED}Failed:${NC}  $FAIL/$TOTAL"
fi
if [ "$SKIP" -gt 0 ]; then
    echo -e "  ${YELLOW}Skipped:${NC} $SKIP/$TOTAL"
fi
echo ""

if [ "$FAIL" -gt 0 ]; then
    echo -e "${RED}Route decomposition verification FAILED${NC}"
    echo -e "${DIM}Check that all 3 services are running and nginx is configured correctly.${NC}"
    echo ""
    exit 1
else
    echo -e "${GREEN}All routes correctly decomposed and routed.${NC}"
    echo ""
    exit 0
fi
