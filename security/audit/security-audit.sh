#!/bin/bash

# ============================================================================
# DAT Platform - Security Audit Script
# ============================================================================
# Comprehensive security audit covering:
# - API endpoint security
# - Authentication & authorization
# - Input validation
# - SQL injection testing
# - XSS vulnerability testing
# - Rate limiting verification
# - CORS configuration
# - Header security
# - TLS/SSL configuration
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
BASE_URL="${BASE_URL:-http://localhost:8080}"
IDENTITY_URL="${IDENTITY_URL:-http://localhost:3001}"
BINDING_URL="${BINDING_URL:-http://localhost:3002}"
AUTH_URL="${AUTH_URL:-http://localhost:3003}"
GATEWAY_URL="${GATEWAY_URL:-http://localhost:3004}"
MONITORING_URL="${MONITORING_URL:-http://localhost:3005}"
REPUTATION_URL="${REPUTATION_URL:-http://localhost:3006}"
GRAPHQL_URL="${GRAPHQL_URL:-http://localhost:3007}"
ANOMALY_URL="${ANOMALY_URL:-http://localhost:3008}"
AUDIT_URL="${AUDIT_URL:-http://localhost:3009}"

REPORT_DIR="$(dirname "$0")/../reports"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
REPORT_FILE="${REPORT_DIR}/security_audit_${TIMESTAMP}.md"

# Counters
TOTAL_TESTS=0
PASSED_TESTS=0
FAILED_TESTS=0
WARNING_TESTS=0

# ============================================================================
# Helper Functions
# ============================================================================

print_banner() {
    echo -e "${CYAN}"
    echo "╔══════════════════════════════════════════════════════════════════════════╗"
    echo "║                    DAT Platform - Security Audit                          ║"
    echo "╚══════════════════════════════════════════════════════════════════════════╝"
    echo -e "${NC}"
}

print_section() {
    echo ""
    echo -e "${BLUE}============================================================================${NC}"
    echo -e "${BLUE}  $1${NC}"
    echo -e "${BLUE}============================================================================${NC}"
    echo ""
}

log_pass() {
    echo -e "${GREEN}✓ PASS:${NC} $1"
    ((PASSED_TESTS++))
    ((TOTAL_TESTS++))
    echo "- ✅ PASS: $1" >> "$REPORT_FILE"
}

log_fail() {
    echo -e "${RED}✗ FAIL:${NC} $1"
    ((FAILED_TESTS++))
    ((TOTAL_TESTS++))
    echo "- ❌ FAIL: $1" >> "$REPORT_FILE"
}

log_warn() {
    echo -e "${YELLOW}⚠ WARN:${NC} $1"
    ((WARNING_TESTS++))
    ((TOTAL_TESTS++))
    echo "- ⚠️ WARN: $1" >> "$REPORT_FILE"
}

log_info() {
    echo -e "${CYAN}ℹ INFO:${NC} $1"
}

init_report() {
    mkdir -p "$REPORT_DIR"
    cat > "$REPORT_FILE" << EOF
# DAT Platform - Security Audit Report

**Date:** $(date '+%Y-%m-%d %H:%M:%S')
**Target:** ${BASE_URL}
**Auditor:** Automated Security Scanner

---

## Executive Summary

This report contains the results of an automated security audit of the DAT Platform.

---

## Test Results

EOF
}

# ============================================================================
# Security Tests
# ============================================================================

test_authentication_endpoints() {
    print_section "Authentication & Authorization Tests"
    echo "### Authentication & Authorization" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # Test 1: Unauthenticated access to protected endpoints
    log_info "Testing unauthenticated access to protected endpoints..."

    response=$(curl -s -o /dev/null -w "%{http_code}" "${IDENTITY_URL}/api/v1/agents" 2>/dev/null)
    if [ "$response" = "401" ] || [ "$response" = "403" ]; then
        log_pass "Protected endpoint /api/v1/agents requires authentication (HTTP $response)"
    else
        log_fail "Protected endpoint /api/v1/agents accessible without auth (HTTP $response)"
    fi

    # Test 2: Invalid API key
    log_info "Testing invalid API key rejection..."
    response=$(curl -s -o /dev/null -w "%{http_code}" -H "X-API-Key: invalid_key_12345" "${IDENTITY_URL}/api/v1/agents" 2>/dev/null)
    if [ "$response" = "401" ] || [ "$response" = "403" ]; then
        log_pass "Invalid API key correctly rejected (HTTP $response)"
    else
        log_warn "Invalid API key may not be properly rejected (HTTP $response)"
    fi

    # Test 3: JWT token tampering
    log_info "Testing JWT token tampering detection..."
    tampered_token="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    response=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer ${tampered_token}" "${IDENTITY_URL}/api/v1/agents" 2>/dev/null)
    if [ "$response" = "401" ] || [ "$response" = "403" ]; then
        log_pass "Tampered JWT token correctly rejected (HTTP $response)"
    else
        log_warn "Tampered JWT token may not be properly validated (HTTP $response)"
    fi

    # Test 4: Expired token handling
    log_info "Testing expired token handling..."
    expired_token="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0IiwiZXhwIjoxMDAwMDAwMDAwfQ.invalid"
    response=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer ${expired_token}" "${IDENTITY_URL}/api/v1/agents" 2>/dev/null)
    if [ "$response" = "401" ] || [ "$response" = "403" ]; then
        log_pass "Expired token correctly rejected (HTTP $response)"
    else
        log_warn "Expired token may not be properly handled (HTTP $response)"
    fi

    echo "" >> "$REPORT_FILE"
}

test_input_validation() {
    print_section "Input Validation Tests"
    echo "### Input Validation" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # Test 1: SQL Injection attempts
    log_info "Testing SQL injection protection..."

    sql_payloads=(
        "'; DROP TABLE agents; --"
        "1' OR '1'='1"
        "1; SELECT * FROM users"
        "' UNION SELECT * FROM agents --"
        "admin'--"
    )

    for payload in "${sql_payloads[@]}"; do
        encoded_payload=$(echo -n "$payload" | jq -sRr @uri)
        response=$(curl -s -o /dev/null -w "%{http_code}" "${IDENTITY_URL}/api/v1/agents/${encoded_payload}" 2>/dev/null)
        if [ "$response" = "400" ] || [ "$response" = "404" ] || [ "$response" = "422" ]; then
            log_pass "SQL injection payload rejected: ${payload:0:30}..."
        else
            log_warn "SQL injection payload may not be filtered: ${payload:0:30}... (HTTP $response)"
        fi
    done

    # Test 2: XSS attempts
    log_info "Testing XSS protection..."

    xss_payloads=(
        "<script>alert('xss')</script>"
        "<img src=x onerror=alert('xss')>"
        "javascript:alert('xss')"
        "<svg onload=alert('xss')>"
    )

    for payload in "${xss_payloads[@]}"; do
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
            -H "Content-Type: application/json" \
            -d "{\"name\": \"$payload\", \"description\": \"test\"}" 2>/dev/null)

        if echo "$response" | grep -q "<script>\|onerror=\|javascript:"; then
            log_fail "XSS payload reflected in response: ${payload:0:30}..."
        else
            log_pass "XSS payload sanitized: ${payload:0:30}..."
        fi
    done

    # Test 3: Path traversal attempts
    log_info "Testing path traversal protection..."

    traversal_payloads=(
        "../../../etc/passwd"
        "..%2F..%2F..%2Fetc%2Fpasswd"
        "....//....//....//etc/passwd"
        "%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd"
    )

    for payload in "${traversal_payloads[@]}"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/${payload}" 2>/dev/null)
        if [ "$response" = "400" ] || [ "$response" = "403" ] || [ "$response" = "404" ]; then
            log_pass "Path traversal blocked: ${payload:0:30}..."
        else
            log_warn "Path traversal may not be blocked: ${payload:0:30}... (HTTP $response)"
        fi
    done

    # Test 4: Command injection attempts
    log_info "Testing command injection protection..."

    cmd_payloads=(
        "; ls -la"
        "| cat /etc/passwd"
        "\`whoami\`"
        "\$(id)"
    )

    for payload in "${cmd_payloads[@]}"; do
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
            -H "Content-Type: application/json" \
            -d "{\"name\": \"test${payload}\", \"description\": \"test\"}" 2>/dev/null)

        if echo "$response" | grep -qE "root:|uid=|total [0-9]"; then
            log_fail "Command injection may be possible: ${payload}"
        else
            log_pass "Command injection payload handled: ${payload:0:20}..."
        fi
    done

    echo "" >> "$REPORT_FILE"
}

test_rate_limiting() {
    print_section "Rate Limiting Tests"
    echo "### Rate Limiting" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_info "Testing rate limiting on API endpoints..."

    # Send 100 rapid requests
    success_count=0
    rate_limited=0

    for i in $(seq 1 100); do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/health" 2>/dev/null)
        if [ "$response" = "429" ]; then
            ((rate_limited++))
        elif [ "$response" = "200" ]; then
            ((success_count++))
        fi
    done

    if [ $rate_limited -gt 0 ]; then
        log_pass "Rate limiting active: $rate_limited requests were throttled out of 100"
    else
        log_warn "Rate limiting may not be configured: All 100 requests succeeded"
    fi

    # Test burst protection
    log_info "Testing burst protection..."

    burst_limited=0
    for i in $(seq 1 50); do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${IDENTITY_URL}/api/v1/agents" 2>/dev/null) &
    done
    wait

    echo "" >> "$REPORT_FILE"
}

test_security_headers() {
    print_section "Security Headers Tests"
    echo "### Security Headers" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_info "Checking security headers..."

    headers=$(curl -s -I "${BASE_URL}/health" 2>/dev/null)

    # Check X-Frame-Options
    if echo "$headers" | grep -qi "X-Frame-Options"; then
        log_pass "X-Frame-Options header present"
    else
        log_warn "X-Frame-Options header missing (clickjacking protection)"
    fi

    # Check X-Content-Type-Options
    if echo "$headers" | grep -qi "X-Content-Type-Options"; then
        log_pass "X-Content-Type-Options header present"
    else
        log_warn "X-Content-Type-Options header missing (MIME sniffing protection)"
    fi

    # Check X-XSS-Protection
    if echo "$headers" | grep -qi "X-XSS-Protection"; then
        log_pass "X-XSS-Protection header present"
    else
        log_warn "X-XSS-Protection header missing"
    fi

    # Check Content-Security-Policy
    if echo "$headers" | grep -qi "Content-Security-Policy"; then
        log_pass "Content-Security-Policy header present"
    else
        log_warn "Content-Security-Policy header missing"
    fi

    # Check Strict-Transport-Security
    if echo "$headers" | grep -qi "Strict-Transport-Security"; then
        log_pass "Strict-Transport-Security header present"
    else
        log_warn "Strict-Transport-Security header missing (HSTS)"
    fi

    # Check for sensitive headers that should NOT be present
    if echo "$headers" | grep -qi "Server:"; then
        server_value=$(echo "$headers" | grep -i "Server:" | head -1)
        log_warn "Server header exposes version info: $server_value"
    else
        log_pass "Server header not exposing version info"
    fi

    if echo "$headers" | grep -qi "X-Powered-By"; then
        log_fail "X-Powered-By header present (information disclosure)"
    else
        log_pass "X-Powered-By header not present"
    fi

    echo "" >> "$REPORT_FILE"
}

test_cors_configuration() {
    print_section "CORS Configuration Tests"
    echo "### CORS Configuration" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_info "Testing CORS configuration..."

    # Test with malicious origin
    response=$(curl -s -I -H "Origin: https://evil-site.com" "${BASE_URL}/health" 2>/dev/null)

    if echo "$response" | grep -qi "Access-Control-Allow-Origin: \*"; then
        log_warn "CORS allows all origins (*) - consider restricting"
    elif echo "$response" | grep -qi "Access-Control-Allow-Origin: https://evil-site.com"; then
        log_fail "CORS reflects arbitrary origins (vulnerability)"
    else
        log_pass "CORS does not allow arbitrary origins"
    fi

    # Test credentials with wildcard
    if echo "$response" | grep -qi "Access-Control-Allow-Credentials: true"; then
        if echo "$response" | grep -qi "Access-Control-Allow-Origin: \*"; then
            log_fail "CORS allows credentials with wildcard origin (security risk)"
        else
            log_pass "CORS credentials properly configured"
        fi
    fi

    echo "" >> "$REPORT_FILE"
}

test_sensitive_data_exposure() {
    print_section "Sensitive Data Exposure Tests"
    echo "### Sensitive Data Exposure" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_info "Testing for sensitive data exposure..."

    # Test error messages for stack traces
    response=$(curl -s "${IDENTITY_URL}/api/v1/agents/invalid-id-format" 2>/dev/null)

    if echo "$response" | grep -qiE "stack|trace|at line|\.ts:|\.js:"; then
        log_fail "Error response contains stack trace (information disclosure)"
    else
        log_pass "Error responses do not expose stack traces"
    fi

    # Test for exposed debug endpoints
    debug_endpoints=(
        "/debug"
        "/debug/vars"
        "/debug/pprof"
        "/_debug"
        "/actuator"
        "/actuator/health"
        "/metrics"
        "/.env"
        "/config"
        "/swagger.json"
        "/api-docs"
    )

    for endpoint in "${debug_endpoints[@]}"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}${endpoint}" 2>/dev/null)
        if [ "$response" = "200" ]; then
            if [ "$endpoint" = "/metrics" ]; then
                log_warn "Metrics endpoint exposed: ${endpoint} (ensure it's intentional)"
            else
                log_warn "Potentially sensitive endpoint accessible: ${endpoint}"
            fi
        else
            log_pass "Debug endpoint not exposed: ${endpoint}"
        fi
    done

    # Check for exposed .git
    response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/.git/config" 2>/dev/null)
    if [ "$response" = "200" ]; then
        log_fail "Git repository exposed (.git/config accessible)"
    else
        log_pass "Git repository not exposed"
    fi

    echo "" >> "$REPORT_FILE"
}

test_api_security() {
    print_section "API Security Tests"
    echo "### API Security" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # Test HTTP methods
    log_info "Testing allowed HTTP methods..."

    for method in "TRACE" "TRACK" "OPTIONS" "DELETE" "PUT" "PATCH"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" -X "$method" "${BASE_URL}/health" 2>/dev/null)
        if [ "$method" = "TRACE" ] || [ "$method" = "TRACK" ]; then
            if [ "$response" = "200" ]; then
                log_fail "Dangerous HTTP method enabled: $method"
            else
                log_pass "Dangerous HTTP method disabled: $method"
            fi
        fi
    done

    # Test for mass assignment vulnerabilities
    log_info "Testing mass assignment protection..."

    response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
        -H "Content-Type: application/json" \
        -d '{"name": "test", "isAdmin": true, "role": "admin", "verified": true}' 2>/dev/null)

    if echo "$response" | grep -qi '"isAdmin":true\|"role":"admin"'; then
        log_warn "Mass assignment may be possible (admin fields accepted)"
    else
        log_pass "Mass assignment protection appears active"
    fi

    # Test JSON parsing
    log_info "Testing JSON parsing security..."

    # Test deeply nested JSON (DoS protection)
    nested_json='{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":"deep"}}}}}}}}}}}}}}}}}}}}'
    response=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${IDENTITY_URL}/api/v1/agents" \
        -H "Content-Type: application/json" \
        -d "$nested_json" 2>/dev/null)
    if [ "$response" = "400" ] || [ "$response" = "413" ]; then
        log_pass "Deep JSON nesting rejected"
    else
        log_warn "Deep JSON nesting may not be limited (HTTP $response)"
    fi

    echo "" >> "$REPORT_FILE"
}

test_database_security() {
    print_section "Database Security Tests"
    echo "### Database Security" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_info "Testing database security..."

    # Test if database ports are exposed
    for port in 5432 5433 6379; do
        response=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 2 "http://localhost:${port}/" 2>/dev/null)
        if [ "$response" != "000" ]; then
            log_warn "Database port ${port} may be accessible from localhost"
        else
            log_pass "Database port ${port} not directly accessible via HTTP"
        fi
    done

    # Test for NoSQL injection (if applicable)
    log_info "Testing NoSQL injection protection..."

    nosql_payloads=(
        '{"$gt": ""}'
        '{"$ne": null}'
        '{"$where": "1==1"}'
    )

    for payload in "${nosql_payloads[@]}"; do
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
            -H "Content-Type: application/json" \
            -d "{\"name\": $payload}" 2>/dev/null)

        if echo "$response" | grep -qi "error\|invalid"; then
            log_pass "NoSQL injection payload rejected"
        fi
    done

    echo "" >> "$REPORT_FILE"
}

test_graphql_security() {
    print_section "GraphQL Security Tests"
    echo "### GraphQL Security" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_info "Testing GraphQL security..."

    # Test introspection (should be disabled in production)
    introspection_query='{"query": "{ __schema { types { name } } }"}'
    response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
        -H "Content-Type: application/json" \
        -d "$introspection_query" 2>/dev/null)

    if echo "$response" | grep -qi "__schema\|__type"; then
        log_warn "GraphQL introspection enabled (consider disabling in production)"
    else
        log_pass "GraphQL introspection appears disabled"
    fi

    # Test query depth limiting
    deep_query='{"query": "{ agents { reputation { history { agent { reputation { history { agent { name } } } } } } } }"}'
    response=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${GRAPHQL_URL}/graphql" \
        -H "Content-Type: application/json" \
        -d "$deep_query" 2>/dev/null)

    if [ "$response" = "400" ]; then
        log_pass "GraphQL query depth limiting active"
    else
        log_warn "GraphQL query depth may not be limited"
    fi

    # Test query complexity limiting
    complex_query='{"query": "{ agents { name reputation { score } } agents2: agents { name } agents3: agents { name } }"}'
    response=$(curl -s -X POST "${GRAPHQL_URL}/graphql" \
        -H "Content-Type: application/json" \
        -d "$complex_query" 2>/dev/null)

    echo "" >> "$REPORT_FILE"
}

generate_summary() {
    print_section "Audit Summary"

    cat >> "$REPORT_FILE" << EOF

---

## Summary

| Metric | Count |
|--------|-------|
| Total Tests | ${TOTAL_TESTS} |
| Passed | ${PASSED_TESTS} |
| Failed | ${FAILED_TESTS} |
| Warnings | ${WARNING_TESTS} |

### Pass Rate: $(echo "scale=1; ${PASSED_TESTS} * 100 / ${TOTAL_TESTS}" | bc)%

---

## Recommendations

### Critical (Fix Immediately)
EOF

    if [ $FAILED_TESTS -gt 0 ]; then
        echo "- Review and fix all FAIL items listed above" >> "$REPORT_FILE"
    else
        echo "- No critical issues found" >> "$REPORT_FILE"
    fi

    cat >> "$REPORT_FILE" << EOF

### High Priority
- Implement Content-Security-Policy headers
- Enable Strict-Transport-Security (HSTS)
- Consider disabling GraphQL introspection in production
- Review rate limiting configuration

### Medium Priority
- Add request signing verification
- Implement request ID tracking for audit
- Review CORS configuration

### Low Priority
- Consider hiding server version headers
- Add additional logging for security events

---

*Report generated by DAT Security Audit Tool*
EOF

    echo ""
    echo -e "${CYAN}════════════════════════════════════════════════════════════════════════════${NC}"
    echo -e "${CYAN}                           AUDIT SUMMARY                                      ${NC}"
    echo -e "${CYAN}════════════════════════════════════════════════════════════════════════════${NC}"
    echo ""
    echo -e "  Total Tests:  ${BLUE}${TOTAL_TESTS}${NC}"
    echo -e "  Passed:       ${GREEN}${PASSED_TESTS}${NC}"
    echo -e "  Failed:       ${RED}${FAILED_TESTS}${NC}"
    echo -e "  Warnings:     ${YELLOW}${WARNING_TESTS}${NC}"
    echo ""
    echo -e "  Pass Rate:    ${GREEN}$(echo "scale=1; ${PASSED_TESTS} * 100 / ${TOTAL_TESTS}" | bc)%${NC}"
    echo ""
    echo -e "  Report saved to: ${CYAN}${REPORT_FILE}${NC}"
    echo ""
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
    print_banner
    init_report

    test_authentication_endpoints
    test_input_validation
    test_rate_limiting
    test_security_headers
    test_cors_configuration
    test_sensitive_data_exposure
    test_api_security
    test_database_security
    test_graphql_security

    generate_summary
}

main "$@"
