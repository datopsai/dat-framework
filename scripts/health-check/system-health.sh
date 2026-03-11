#!/bin/bash
# ============================================================================
# DAT Platform - System Health Check Script
# Comprehensive verification of all platform components and security measures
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
REPORT_DIR="${REPORT_DIR:-./reports}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
REPORT_FILE="${REPORT_DIR}/health_report_${TIMESTAMP}.md"

# Counters
PASSED=0
FAILED=0
WARNINGS=0

# ============================================================================
# Helper Functions
# ============================================================================

log_header() {
    echo -e "\n${BLUE}========================================${NC}"
    echo -e "${BLUE}$1${NC}"
    echo -e "${BLUE}========================================${NC}"
}

log_subheader() {
    echo -e "\n${CYAN}--- $1 ---${NC}"
}

log_pass() {
    echo -e "${GREEN}✓ PASS:${NC} $1"
    ((PASSED++))
}

log_fail() {
    echo -e "${RED}✗ FAIL:${NC} $1"
    ((FAILED++))
}

log_warn() {
    echo -e "${YELLOW}⚠ WARN:${NC} $1"
    ((WARNINGS++))
}

log_info() {
    echo -e "${NC}  INFO: $1"
}

# ============================================================================
# Initialize Report
# ============================================================================

init_report() {
    mkdir -p "$REPORT_DIR"

    cat > "$REPORT_FILE" << EOF
# DAT Platform - System Health Report

**Generated:** $(date)
**Base URL:** $BASE_URL
**Environment:** ${NODE_ENV:-development}

---

## Summary

| Category | Status |
|----------|--------|
EOF
}

add_to_report() {
    echo "$1" >> "$REPORT_FILE"
}

# ============================================================================
# Service Health Checks
# ============================================================================

check_service_health() {
    log_header "Service Health Checks"
    add_to_report ""
    add_to_report "## Service Health"
    add_to_report ""

    local services=(
        "nginx:${BASE_URL}/health"
        "identity:${BASE_URL}/health/identity"
        "binding:${BASE_URL}/health/binding"
        "authorization:${BASE_URL}/health/authorization"
        "gateway:${BASE_URL}/health/gateway"
        "monitoring:${BASE_URL}/health/monitoring"
        "reputation:${BASE_URL}/health/reputation"
        "graphql:${BASE_URL}/health/graphql"
        "anomaly-detection:${BASE_URL}/api/v1/anomaly/health"
    )

    add_to_report "| Service | Status | Response Time |"
    add_to_report "|---------|--------|---------------|"

    for service_url in "${services[@]}"; do
        IFS=':' read -r service url <<< "$service_url"
        url="${url}:${service_url#*:*:}"  # Reconstruct URL

        start_time=$(date +%s%N)
        response=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 5 "$url" 2>/dev/null || echo "000")
        end_time=$(date +%s%N)
        duration=$(( (end_time - start_time) / 1000000 ))

        if [ "$response" = "200" ]; then
            log_pass "$service service is healthy (${duration}ms)"
            add_to_report "| $service | ✅ Healthy | ${duration}ms |"
        else
            log_fail "$service service is unhealthy (HTTP $response)"
            add_to_report "| $service | ❌ Unhealthy ($response) | ${duration}ms |"
        fi
    done
}

# ============================================================================
# Security Header Checks
# ============================================================================

check_security_headers() {
    log_header "Security Header Verification"
    add_to_report ""
    add_to_report "## Security Headers"
    add_to_report ""

    local headers_response=$(curl -s -I "${BASE_URL}/health" 2>/dev/null)

    add_to_report "| Header | Expected | Status |"
    add_to_report "|--------|----------|--------|"

    # Check required security headers
    local required_headers=(
        "X-Frame-Options:DENY"
        "X-Content-Type-Options:nosniff"
        "X-XSS-Protection:1"
        "Referrer-Policy:strict-origin"
    )

    for header_check in "${required_headers[@]}"; do
        IFS=':' read -r header expected <<< "$header_check"

        if echo "$headers_response" | grep -qi "$header"; then
            log_pass "Header $header is present"
            add_to_report "| $header | $expected | ✅ Present |"
        else
            log_fail "Header $header is missing"
            add_to_report "| $header | $expected | ❌ Missing |"
        fi
    done

    # Check server version is hidden
    if echo "$headers_response" | grep -qi "Server: nginx/"; then
        log_fail "Server version is exposed"
        add_to_report "| Server Version | Hidden | ❌ Exposed |"
    else
        log_pass "Server version is hidden"
        add_to_report "| Server Version | Hidden | ✅ Hidden |"
    fi
}

# ============================================================================
# Authentication & Authorization Tests
# ============================================================================

check_authentication() {
    log_header "Authentication & Authorization Tests"
    add_to_report ""
    add_to_report "## Authentication Tests"
    add_to_report ""

    add_to_report "| Test | Expected | Result |"
    add_to_report "|------|----------|--------|"

    # Test 1: Protected endpoint without auth
    log_subheader "Testing protected endpoints"
    response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/api/v1/agents" 2>/dev/null || echo "000")
    if [ "$response" = "401" ]; then
        log_pass "Protected endpoint /api/v1/agents requires authentication (HTTP 401)"
        add_to_report "| Protected endpoint without auth | 401 | ✅ $response |"
    else
        log_fail "Protected endpoint /api/v1/agents accessible without auth (HTTP $response)"
        add_to_report "| Protected endpoint without auth | 401 | ❌ $response |"
    fi

    # Test 2: Invalid API key format
    response=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer invalid_key" "${BASE_URL}/api/v1/agents" 2>/dev/null || echo "000")
    if [ "$response" = "401" ]; then
        log_pass "Invalid API key format rejected (HTTP 401)"
        add_to_report "| Invalid API key format | 401 | ✅ $response |"
    else
        log_fail "Invalid API key format not rejected (HTTP $response)"
        add_to_report "| Invalid API key format | 401 | ❌ $response |"
    fi

    # Test 3: Invalid API key
    response=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer dat_invalid123456789" "${BASE_URL}/api/v1/agents" 2>/dev/null || echo "000")
    if [ "$response" = "401" ]; then
        log_pass "Invalid API key rejected (HTTP 401)"
        add_to_report "| Invalid API key | 401 | ✅ $response |"
    else
        log_fail "Invalid API key not rejected (HTTP $response)"
        add_to_report "| Invalid API key | 401 | ❌ $response |"
    fi

    # Test 4: CSRF token endpoint
    response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/api/v1/auth/csrf-token" 2>/dev/null || echo "000")
    if [ "$response" = "200" ]; then
        log_pass "CSRF token endpoint accessible"
        add_to_report "| CSRF token endpoint | 200 | ✅ $response |"
    else
        log_warn "CSRF token endpoint returned HTTP $response"
        add_to_report "| CSRF token endpoint | 200 | ⚠️ $response |"
    fi
}

# ============================================================================
# Security Vulnerability Tests
# ============================================================================

check_security_vulnerabilities() {
    log_header "Security Vulnerability Tests"
    add_to_report ""
    add_to_report "## Security Vulnerability Tests"
    add_to_report ""

    add_to_report "| Test | Expected | Result |"
    add_to_report "|------|----------|--------|"

    # Test 1: Path traversal
    log_subheader "Path Traversal Tests"
    local traversal_payloads=(
        "../../../etc/passwd"
        "..%2f..%2f..%2fetc%2fpasswd"
        "....//....//....//etc/passwd"
    )

    for payload in "${traversal_payloads[@]}"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/api/v1/agents/${payload}" 2>/dev/null || echo "000")
        if [ "$response" = "400" ] || [ "$response" = "403" ] || [ "$response" = "404" ]; then
            log_pass "Path traversal blocked: $payload"
            add_to_report "| Path traversal: ${payload:0:30}... | Blocked | ✅ $response |"
        else
            log_warn "Path traversal may not be blocked: $payload (HTTP $response)"
            add_to_report "| Path traversal: ${payload:0:30}... | Blocked | ⚠️ $response |"
        fi
    done

    # Test 2: SQL injection (should be handled by input sanitization)
    log_subheader "SQL Injection Tests"
    local sql_payloads=(
        "'; DROP TABLE agents; --"
        "1' OR '1'='1"
        "1; SELECT * FROM users"
    )

    for payload in "${sql_payloads[@]}"; do
        encoded_payload=$(echo "$payload" | jq -sRr @uri)
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/api/v1/agents?name=${encoded_payload}" 2>/dev/null || echo "000")
        if [ "$response" != "500" ]; then
            log_pass "SQL injection handled: $payload"
            add_to_report "| SQL injection: ${payload:0:20}... | Not 500 | ✅ $response |"
        else
            log_fail "SQL injection may have caused error: $payload"
            add_to_report "| SQL injection: ${payload:0:20}... | Not 500 | ❌ $response |"
        fi
    done

    # Test 3: XSS payload in query params
    log_subheader "XSS Tests"
    local xss_payloads=(
        "<script>alert('xss')</script>"
        "<img src=x onerror=alert('xss')>"
        "javascript:alert('xss')"
    )

    for payload in "${xss_payloads[@]}"; do
        encoded_payload=$(echo "$payload" | jq -sRr @uri)
        response=$(curl -s "${BASE_URL}/api/v1/agents?name=${encoded_payload}" 2>/dev/null)
        if ! echo "$response" | grep -q "<script>"; then
            log_pass "XSS payload sanitized"
            add_to_report "| XSS: ${payload:0:20}... | Sanitized | ✅ |"
        else
            log_fail "XSS payload not sanitized"
            add_to_report "| XSS: ${payload:0:20}... | Sanitized | ❌ |"
        fi
    done

    # Test 4: Dangerous HTTP methods
    log_subheader "HTTP Method Tests"
    for method in TRACE TRACK; do
        response=$(curl -s -o /dev/null -w "%{http_code}" -X "$method" "${BASE_URL}/api/v1/agents" 2>/dev/null || echo "000")
        if [ "$response" = "405" ]; then
            log_pass "$method method blocked (HTTP 405)"
            add_to_report "| $method method | 405 | ✅ $response |"
        else
            log_fail "$method method not blocked (HTTP $response)"
            add_to_report "| $method method | 405 | ❌ $response |"
        fi
    done
}

# ============================================================================
# Sensitive Path Blocking Tests
# ============================================================================

check_sensitive_paths() {
    log_header "Sensitive Path Blocking Tests"
    add_to_report ""
    add_to_report "## Sensitive Path Tests"
    add_to_report ""

    add_to_report "| Path | Expected | Result |"
    add_to_report "|------|----------|--------|"

    local sensitive_paths=(
        "/.git/config"
        "/.env"
        "/.htaccess"
        "/debug"
        "/actuator"
        "/config"
        "/swagger.json"
        "/.DS_Store"
        "/backup.sql"
        "/test.bak"
    )

    for path in "${sensitive_paths[@]}"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}${path}" 2>/dev/null || echo "000")
        if [ "$response" = "403" ] || [ "$response" = "404" ]; then
            log_pass "Sensitive path blocked: $path"
            add_to_report "| $path | Blocked | ✅ $response |"
        else
            log_fail "Sensitive path accessible: $path (HTTP $response)"
            add_to_report "| $path | Blocked | ❌ $response |"
        fi
    done
}

# ============================================================================
# Rate Limiting Tests
# ============================================================================

check_rate_limiting() {
    log_header "Rate Limiting Tests"
    add_to_report ""
    add_to_report "## Rate Limiting"
    add_to_report ""

    log_subheader "Testing rate limits on auth endpoints"

    local rate_limited=false
    for i in {1..10}; do
        response=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
            -H "Content-Type: application/json" \
            -d '{"email":"test@test.com","password":"test"}' \
            "${BASE_URL}/api/v1/auth/login" 2>/dev/null || echo "000")

        if [ "$response" = "429" ]; then
            rate_limited=true
            log_pass "Rate limiting triggered after $i requests"
            add_to_report "| Auth endpoint rate limit | Enabled | ✅ Triggered after $i requests |"
            break
        fi
    done

    if [ "$rate_limited" = false ]; then
        log_warn "Rate limiting may not be working (10 requests completed without 429)"
        add_to_report "| Auth endpoint rate limit | Enabled | ⚠️ Not triggered in 10 requests |"
    fi
}

# ============================================================================
# CORS Configuration Tests
# ============================================================================

check_cors() {
    log_header "CORS Configuration Tests"
    add_to_report ""
    add_to_report "## CORS Configuration"
    add_to_report ""

    add_to_report "| Origin | Expected | Result |"
    add_to_report "|--------|----------|--------|"

    # Test allowed origin
    response=$(curl -s -I -H "Origin: http://localhost:8080" "${BASE_URL}/health" 2>/dev/null)
    if echo "$response" | grep -qi "Access-Control-Allow-Origin: http://localhost:8080"; then
        log_pass "CORS allows localhost origin"
        add_to_report "| http://localhost:8080 | Allowed | ✅ |"
    else
        log_warn "CORS may not allow localhost origin"
        add_to_report "| http://localhost:8080 | Allowed | ⚠️ |"
    fi

    # Test blocked origin (should not return *)
    response=$(curl -s -I -H "Origin: http://evil.com" "${BASE_URL}/health" 2>/dev/null)
    if echo "$response" | grep -qi "Access-Control-Allow-Origin: \*"; then
        log_fail "CORS allows wildcard origin"
        add_to_report "| http://evil.com | Blocked | ❌ Wildcard allowed |"
    else
        log_pass "CORS does not allow arbitrary origins"
        add_to_report "| http://evil.com | Blocked | ✅ |"
    fi
}

# ============================================================================
# SDK Security Tests
# ============================================================================

check_sdk_security() {
    log_header "SDK Security Verification"
    add_to_report ""
    add_to_report "## SDK Security"
    add_to_report ""

    # Check Python SDK
    log_subheader "Python SDK"
    if [ -f "./sdks/python/dat/security.py" ]; then
        log_pass "Python security module exists"

        # Check for key security features
        if grep -q "SecureCredentials" ./sdks/python/dat/security.py; then
            log_pass "Python SDK has SecureCredentials class"
        fi
        if grep -q "RequestSigner" ./sdks/python/dat/security.py; then
            log_pass "Python SDK has HMAC request signing"
        fi
        if grep -q "RateLimiter" ./sdks/python/dat/security.py; then
            log_pass "Python SDK has rate limiting"
        fi
        add_to_report "| Python SDK | Security module | ✅ Present |"
    else
        log_warn "Python security module not found"
        add_to_report "| Python SDK | Security module | ⚠️ Not found |"
    fi

    # Check JavaScript SDK
    log_subheader "JavaScript SDK"
    if [ -f "./sdks/javascript/src/security.ts" ]; then
        log_pass "JavaScript security module exists"

        if grep -q "SecureCredentials" ./sdks/javascript/src/security.ts; then
            log_pass "JavaScript SDK has SecureCredentials class"
        fi
        if grep -q "RequestSigner" ./sdks/javascript/src/security.ts; then
            log_pass "JavaScript SDK has HMAC request signing"
        fi
        add_to_report "| JavaScript SDK | Security module | ✅ Present |"
    else
        log_warn "JavaScript security module not found"
        add_to_report "| JavaScript SDK | Security module | ⚠️ Not found |"
    fi

    # Check network security
    log_subheader "Network Security Modules"
    if [ -f "./sdks/python/dat/network.py" ]; then
        log_pass "Python network security module exists"
        add_to_report "| Python SDK | Network security | ✅ Present |"
    fi
    if [ -f "./sdks/javascript/src/network.ts" ]; then
        log_pass "JavaScript network security module exists"
        add_to_report "| JavaScript SDK | Network security | ✅ Present |"
    fi
}

# ============================================================================
# Database Connection Test
# ============================================================================

check_database() {
    log_header "Database Connectivity"
    add_to_report ""
    add_to_report "## Database"
    add_to_report ""

    # Test via API (create and fetch)
    response=$(curl -s "${BASE_URL}/api/v1/organizations" -H "Authorization: Bearer dat_test" 2>/dev/null)

    if echo "$response" | grep -qi "error"; then
        error_msg=$(echo "$response" | jq -r '.error.message // .error // "Unknown"' 2>/dev/null || echo "Parse error")
        if echo "$error_msg" | grep -qi "database\|connection\|prisma"; then
            log_fail "Database connection issue: $error_msg"
            add_to_report "| Database | Connected | ❌ Connection error |"
        else
            log_pass "Database appears to be connected (API responding)"
            add_to_report "| Database | Connected | ✅ |"
        fi
    else
        log_pass "Database connected (API returning data)"
        add_to_report "| Database | Connected | ✅ |"
    fi
}

# ============================================================================
# Generate Final Report
# ============================================================================

generate_final_report() {
    log_header "Generating Final Report"

    add_to_report ""
    add_to_report "---"
    add_to_report ""
    add_to_report "## Final Summary"
    add_to_report ""
    add_to_report "| Metric | Count |"
    add_to_report "|--------|-------|"
    add_to_report "| ✅ Passed | $PASSED |"
    add_to_report "| ❌ Failed | $FAILED |"
    add_to_report "| ⚠️ Warnings | $WARNINGS |"
    add_to_report ""

    local total=$((PASSED + FAILED))
    if [ $total -gt 0 ]; then
        local score=$((PASSED * 100 / total))
        add_to_report "**Security Score: ${score}%**"

        if [ $score -ge 90 ]; then
            add_to_report ""
            add_to_report "🟢 **Status: EXCELLENT** - System security is in great shape!"
        elif [ $score -ge 70 ]; then
            add_to_report ""
            add_to_report "🟡 **Status: GOOD** - Some improvements recommended"
        else
            add_to_report ""
            add_to_report "🔴 **Status: NEEDS ATTENTION** - Critical security issues found"
        fi
    fi

    add_to_report ""
    add_to_report "---"
    add_to_report ""
    add_to_report "*Report generated by DAT Platform Health Check Script*"

    echo ""
    log_header "Health Check Complete"
    echo ""
    echo -e "${GREEN}Passed:${NC} $PASSED"
    echo -e "${RED}Failed:${NC} $FAILED"
    echo -e "${YELLOW}Warnings:${NC} $WARNINGS"
    echo ""
    echo -e "Report saved to: ${CYAN}$REPORT_FILE${NC}"
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
    echo -e "${BLUE}"
    echo "╔════════════════════════════════════════════════════════════╗"
    echo "║         DAT Platform - System Health Check                 ║"
    echo "║         Comprehensive Security & Health Verification       ║"
    echo "╚════════════════════════════════════════════════════════════╝"
    echo -e "${NC}"

    init_report

    check_service_health
    check_security_headers
    check_authentication
    check_security_vulnerabilities
    check_sensitive_paths
    check_rate_limiting
    check_cors
    check_sdk_security
    check_database

    generate_final_report

    # Exit with appropriate code
    if [ $FAILED -gt 0 ]; then
        exit 1
    fi
    exit 0
}

# Run main function
main "$@"
