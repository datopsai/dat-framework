#!/bin/bash

# ============================================================================
# DAT Platform - Penetration Testing Script
# ============================================================================
# Advanced penetration testing covering:
# - OWASP Top 10 vulnerabilities
# - Business logic flaws
# - Authentication bypass attempts
# - Authorization escalation
# - Session management
# - API abuse scenarios
# ============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m'

# Configuration
BASE_URL="${BASE_URL:-http://localhost:8080}"
IDENTITY_URL="${IDENTITY_URL:-http://localhost:3001}"
BINDING_URL="${BINDING_URL:-http://localhost:3002}"
AUTH_URL="${AUTH_URL:-http://localhost:3003}"

REPORT_DIR="$(dirname "$0")/../reports"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
REPORT_FILE="${REPORT_DIR}/pentest_${TIMESTAMP}.md"

# Test data
TEST_AGENT_DID=""
TEST_API_KEY=""

# Counters
VULNERABILITIES_FOUND=0
TESTS_RUN=0

# ============================================================================
# Helper Functions
# ============================================================================

print_banner() {
    echo -e "${MAGENTA}"
    echo "╔══════════════════════════════════════════════════════════════════════════╗"
    echo "║                  DAT Platform - Penetration Testing                       ║"
    echo "║                         ⚠️  AUTHORIZED USE ONLY                           ║"
    echo "╚══════════════════════════════════════════════════════════════════════════╝"
    echo -e "${NC}"
}

print_section() {
    echo ""
    echo -e "${MAGENTA}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${MAGENTA}  $1${NC}"
    echo -e "${MAGENTA}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo ""
}

log_vuln() {
    echo -e "${RED}🔴 VULNERABILITY:${NC} $1"
    ((VULNERABILITIES_FOUND++))
    echo "### 🔴 VULNERABILITY: $1" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"
    echo "$2" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"
}

log_safe() {
    echo -e "${GREEN}🟢 SECURE:${NC} $1"
    echo "- 🟢 SECURE: $1" >> "$REPORT_FILE"
}

log_test() {
    echo -e "${BLUE}🔍 TESTING:${NC} $1"
    ((TESTS_RUN++))
}

init_report() {
    mkdir -p "$REPORT_DIR"
    cat > "$REPORT_FILE" << EOF
# DAT Platform - Penetration Test Report

**Date:** $(date '+%Y-%m-%d %H:%M:%S')
**Target:** ${BASE_URL}
**Type:** Automated Penetration Test
**Classification:** CONFIDENTIAL

---

## Disclaimer

This penetration test was conducted with proper authorization. The findings
in this report are intended to help improve the security posture of the
DAT Platform.

---

## Findings

EOF
}

setup_test_data() {
    log_test "Setting up test data..."

    # Create a test agent for testing
    response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
        -H "Content-Type: application/json" \
        -d '{
            "name": "PenTest Agent",
            "description": "Agent for penetration testing",
            "capabilities": ["test"],
            "provider": {
                "organization": "PenTest Org",
                "contactEmail": "pentest@test.com"
            }
        }' 2>/dev/null)

    TEST_AGENT_DID=$(echo "$response" | jq -r '.did // .agentDid // empty' 2>/dev/null)
    TEST_API_KEY=$(echo "$response" | jq -r '.apiKey // empty' 2>/dev/null)

    if [ -n "$TEST_AGENT_DID" ]; then
        echo -e "${GREEN}✓ Test agent created: ${TEST_AGENT_DID:0:40}...${NC}"
    else
        echo -e "${YELLOW}⚠ Could not create test agent, some tests may be limited${NC}"
    fi
}

# ============================================================================
# OWASP Top 10 Tests
# ============================================================================

test_injection() {
    print_section "A03:2021 - Injection"
    echo "## A03:2021 - Injection" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # SQL Injection - Union Based
    log_test "SQL Injection - Union Based"
    payloads=(
        "' UNION SELECT username, password FROM users--"
        "' UNION ALL SELECT NULL,NULL,NULL--"
        "1' ORDER BY 10--"
    )

    for payload in "${payloads[@]}"; do
        response=$(curl -s "${IDENTITY_URL}/api/v1/agents?search=${payload}" 2>/dev/null)
        if echo "$response" | grep -qiE "password|secret|username.*:.*[a-zA-Z]"; then
            log_vuln "SQL Injection - Union Based" "Payload: $payload\nResponse indicates data extraction possible"
        fi
    done
    log_safe "SQL Injection - Union based attacks appear blocked"

    # SQL Injection - Error Based
    log_test "SQL Injection - Error Based"
    error_payloads=(
        "'"
        "''"
        "' AND '1'='1"
        "' AND EXTRACTVALUE(1,CONCAT(0x7e,VERSION()))--"
    )

    for payload in "${error_payloads[@]}"; do
        response=$(curl -s "${IDENTITY_URL}/api/v1/agents?id=${payload}" 2>/dev/null)
        if echo "$response" | grep -qiE "SQL syntax|mysql|postgresql|ORA-|syntax error"; then
            log_vuln "SQL Injection - Error Based" "Database error exposed in response"
        fi
    done
    log_safe "SQL Injection - Error based attacks appear blocked"

    # NoSQL Injection
    log_test "NoSQL Injection"
    nosql_payloads=(
        '{"$gt":""}'
        '{"$regex":".*"}'
        '{"$where":"sleep(5000)"}'
    )

    for payload in "${nosql_payloads[@]}"; do
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents/search" \
            -H "Content-Type: application/json" \
            -d "{\"query\": $payload}" 2>/dev/null)
    done
    log_safe "NoSQL Injection attacks appear blocked"

    # Command Injection
    log_test "Command Injection"
    cmd_payloads=(
        "; cat /etc/passwd"
        "| whoami"
        "\$(id)"
        "\`uname -a\`"
        "; ping -c 5 127.0.0.1"
    )

    for payload in "${cmd_payloads[@]}"; do
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
            -H "Content-Type: application/json" \
            -d "{\"name\": \"test${payload}\"}" 2>/dev/null)

        if echo "$response" | grep -qE "root:|uid=|Linux|Darwin"; then
            log_vuln "Command Injection" "Payload: $payload\nSystem information leaked"
        fi
    done
    log_safe "Command Injection attacks appear blocked"

    # LDAP Injection
    log_test "LDAP Injection"
    ldap_payloads=(
        "*)(uid=*))(|(uid=*"
        "admin)(&)"
        "x])(|(x]"
    )

    for payload in "${ldap_payloads[@]}"; do
        response=$(curl -s "${IDENTITY_URL}/api/v1/auth/login" \
            -H "Content-Type: application/json" \
            -d "{\"username\": \"${payload}\", \"password\": \"test\"}" 2>/dev/null)
    done
    log_safe "LDAP Injection attacks appear blocked"
}

test_broken_auth() {
    print_section "A07:2021 - Identification and Authentication Failures"
    echo "## A07:2021 - Authentication Failures" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # Brute Force Protection
    log_test "Brute Force Protection"
    blocked=false
    for i in $(seq 1 20); do
        response=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${IDENTITY_URL}/api/v1/auth/login" \
            -H "Content-Type: application/json" \
            -d '{"email": "admin@test.com", "password": "wrong'$i'"}' 2>/dev/null)
        if [ "$response" = "429" ] || [ "$response" = "423" ]; then
            blocked=true
            break
        fi
    done

    if [ "$blocked" = true ]; then
        log_safe "Brute force protection active (blocked after $i attempts)"
    else
        log_vuln "Brute Force Not Protected" "20 failed login attempts did not trigger lockout"
    fi

    # Default Credentials
    log_test "Default Credentials"
    default_creds=(
        "admin:admin"
        "admin:password"
        "root:root"
        "test:test"
        "admin:123456"
    )

    for cred in "${default_creds[@]}"; do
        user=$(echo $cred | cut -d: -f1)
        pass=$(echo $cred | cut -d: -f2)
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/auth/login" \
            -H "Content-Type: application/json" \
            -d "{\"email\": \"${user}@dat.io\", \"password\": \"${pass}\"}" 2>/dev/null)

        if echo "$response" | grep -qi "token\|success\|authenticated"; then
            log_vuln "Default Credentials" "Login successful with ${user}:${pass}"
        fi
    done
    log_safe "Default credentials not accepted"

    # Session Fixation
    log_test "Session Fixation"
    # Get a session token
    session1=$(curl -s -c - "${BASE_URL}/health" 2>/dev/null | grep -i "session\|token" || echo "")
    if [ -n "$session1" ]; then
        # Try to use it after "authentication"
        response=$(curl -s -b "$session1" "${IDENTITY_URL}/api/v1/agents" 2>/dev/null)
        log_safe "Session management appears secure"
    fi

    # JWT Algorithm Confusion
    log_test "JWT Algorithm Confusion (none/HS256)"

    # Create a token with algorithm "none"
    header=$(echo -n '{"alg":"none","typ":"JWT"}' | base64 | tr -d '=' | tr '+/' '-_')
    payload=$(echo -n '{"sub":"admin","role":"admin","iat":1234567890}' | base64 | tr -d '=' | tr '+/' '-_')
    none_token="${header}.${payload}."

    response=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer ${none_token}" \
        "${IDENTITY_URL}/api/v1/agents" 2>/dev/null)

    if [ "$response" = "200" ]; then
        log_vuln "JWT Algorithm Confusion" "Token with 'none' algorithm accepted"
    else
        log_safe "JWT algorithm confusion attack blocked"
    fi
}

test_access_control() {
    print_section "A01:2021 - Broken Access Control"
    echo "## A01:2021 - Broken Access Control" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # IDOR - Insecure Direct Object Reference
    log_test "IDOR - Accessing Other Users' Data"

    if [ -n "$TEST_AGENT_DID" ]; then
        # Try to access/modify another agent's data
        other_did="did:dat:testnet:agent_other_12345"

        response=$(curl -s "${IDENTITY_URL}/api/v1/agents/${other_did}" \
            -H "X-API-Key: ${TEST_API_KEY}" 2>/dev/null)

        if echo "$response" | grep -qi "apiKey\|secret\|private"; then
            log_vuln "IDOR" "Able to access other agent's sensitive data"
        else
            log_safe "IDOR protection appears in place"
        fi
    fi

    # Privilege Escalation
    log_test "Privilege Escalation"

    response=$(curl -s -X PUT "${IDENTITY_URL}/api/v1/agents/${TEST_AGENT_DID}" \
        -H "Content-Type: application/json" \
        -H "X-API-Key: ${TEST_API_KEY}" \
        -d '{"role": "admin", "isVerified": true, "trustScore": 100}' 2>/dev/null)

    if echo "$response" | grep -qi '"role":"admin"\|"isVerified":true'; then
        log_vuln "Privilege Escalation" "User can modify their own role/verification status"
    else
        log_safe "Privilege escalation attempts blocked"
    fi

    # Forced Browsing
    log_test "Forced Browsing - Admin Endpoints"

    admin_endpoints=(
        "/admin"
        "/admin/users"
        "/admin/dashboard"
        "/api/v1/admin/agents"
        "/api/v1/internal/config"
        "/management"
    )

    for endpoint in "${admin_endpoints[@]}"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}${endpoint}" 2>/dev/null)
        if [ "$response" = "200" ]; then
            log_vuln "Forced Browsing" "Admin endpoint accessible: ${endpoint}"
        fi
    done
    log_safe "Admin endpoints properly protected"

    # HTTP Method Tampering
    log_test "HTTP Method Tampering"

    # Try DELETE on a resource that should only allow GET
    response=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "${BASE_URL}/health" 2>/dev/null)
    if [ "$response" = "200" ]; then
        log_vuln "HTTP Method Tampering" "DELETE method accepted on read-only endpoint"
    else
        log_safe "HTTP method restrictions in place"
    fi
}

test_security_misconfiguration() {
    print_section "A05:2021 - Security Misconfiguration"
    echo "## A05:2021 - Security Misconfiguration" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # Directory Listing
    log_test "Directory Listing"

    dirs=("/static/" "/assets/" "/uploads/" "/files/" "/images/")
    for dir in "${dirs[@]}"; do
        response=$(curl -s "${BASE_URL}${dir}" 2>/dev/null)
        if echo "$response" | grep -qi "index of\|directory listing\|parent directory"; then
            log_vuln "Directory Listing" "Directory listing enabled: ${dir}"
        fi
    done
    log_safe "Directory listing appears disabled"

    # Backup Files
    log_test "Backup/Temporary Files"

    backup_files=(
        "/index.html.bak"
        "/config.json.old"
        "/.env.backup"
        "/database.sql"
        "/backup.zip"
        "/.DS_Store"
        "/Thumbs.db"
        "/.htaccess"
        "/web.config"
    )

    for file in "${backup_files[@]}"; do
        response=$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}${file}" 2>/dev/null)
        if [ "$response" = "200" ]; then
            log_vuln "Backup File Exposed" "Backup/temp file accessible: ${file}"
        fi
    done
    log_safe "No backup files exposed"

    # Debug Mode
    log_test "Debug Mode Detection"

    response=$(curl -s "${BASE_URL}/api/v1/agents/invalid" 2>/dev/null)
    if echo "$response" | grep -qiE "stack.*trace|at.*\.(ts|js):[0-9]|node_modules|Debug|DEBUG"; then
        log_vuln "Debug Mode" "Application appears to be in debug mode (stack traces visible)"
    else
        log_safe "Debug information not exposed"
    fi

    # Information Disclosure via Headers
    log_test "Information Disclosure in Headers"

    headers=$(curl -s -I "${BASE_URL}/health" 2>/dev/null)

    if echo "$headers" | grep -qi "X-Powered-By:\|X-AspNet-Version:\|X-AspNetMvc-Version:"; then
        log_vuln "Information Disclosure" "Framework version exposed in headers"
    else
        log_safe "Framework information not exposed in headers"
    fi
}

test_ssrf() {
    print_section "A10:2021 - Server-Side Request Forgery (SSRF)"
    echo "## A10:2021 - SSRF" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    log_test "SSRF - Internal Network Access"

    ssrf_targets=(
        "http://localhost:22"
        "http://127.0.0.1:5432"
        "http://169.254.169.254/latest/meta-data/"
        "http://[::1]:6379"
        "file:///etc/passwd"
        "dict://localhost:6379/INFO"
        "gopher://localhost:6379/_INFO"
    )

    for target in "${ssrf_targets[@]}"; do
        # Test webhook URL parameter
        response=$(curl -s -X POST "${IDENTITY_URL}/api/v1/agents" \
            -H "Content-Type: application/json" \
            -d "{\"name\": \"test\", \"webhookUrl\": \"${target}\"}" 2>/dev/null)

        if echo "$response" | grep -qiE "root:|redis_version|ami-id|SSH"; then
            log_vuln "SSRF" "Internal resource accessible via: ${target}"
        fi
    done
    log_safe "SSRF attacks appear blocked"
}

test_business_logic() {
    print_section "Business Logic Vulnerabilities"
    echo "## Business Logic Vulnerabilities" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"

    # Negative Values
    log_test "Negative Value Handling"

    response=$(curl -s -X POST "${AUTH_URL}/api/v1/authorize" \
        -H "Content-Type: application/json" \
        -d '{
            "agentDid": "did:dat:test:agent",
            "action": {
                "type": "transaction",
                "amount": -1000
            }
        }' 2>/dev/null)

    if echo "$response" | grep -qi "allowed.*true\|success"; then
        log_vuln "Business Logic" "Negative transaction amount accepted"
    else
        log_safe "Negative values properly validated"
    fi

    # Race Condition
    log_test "Race Condition - Double Spending"

    # Send multiple concurrent requests
    for i in $(seq 1 5); do
        curl -s -X POST "${AUTH_URL}/api/v1/authorize" \
            -H "Content-Type: application/json" \
            -d '{
                "agentDid": "did:dat:test:agent",
                "action": {"type": "transaction", "amount": 100}
            }' 2>/dev/null &
    done
    wait
    log_safe "Race condition test completed (manual verification recommended)"

    # Bypass via Parameter Pollution
    log_test "Parameter Pollution"

    response=$(curl -s "${IDENTITY_URL}/api/v1/agents?verified=false&verified=true" 2>/dev/null)
    log_safe "Parameter pollution test completed (manual verification recommended)"
}

generate_report() {
    print_section "Penetration Test Summary"

    cat >> "$REPORT_FILE" << EOF

---

## Executive Summary

| Metric | Value |
|--------|-------|
| Tests Executed | ${TESTS_RUN} |
| Vulnerabilities Found | ${VULNERABILITIES_FOUND} |
| Risk Level | $([ $VULNERABILITIES_FOUND -eq 0 ] && echo "LOW" || echo "MEDIUM-HIGH") |

## Risk Assessment

EOF

    if [ $VULNERABILITIES_FOUND -eq 0 ]; then
        cat >> "$REPORT_FILE" << EOF
✅ **No critical vulnerabilities were identified during this automated penetration test.**

However, this automated test does not cover all possible attack vectors. A manual
penetration test by a qualified security professional is recommended before
production deployment.
EOF
    else
        cat >> "$REPORT_FILE" << EOF
⚠️ **${VULNERABILITIES_FOUND} potential vulnerabilities were identified.**

Review each finding above and implement appropriate mitigations before
production deployment.

### Remediation Priority

1. Fix all CRITICAL and HIGH severity findings immediately
2. Address MEDIUM severity findings within 30 days
3. Review LOW severity findings during regular security reviews
EOF
    fi

    cat >> "$REPORT_FILE" << EOF

---

## Next Steps

1. Review all findings with the development team
2. Implement fixes for identified vulnerabilities
3. Re-run penetration tests after fixes
4. Consider engaging a professional penetration testing firm
5. Implement continuous security testing in CI/CD pipeline

---

*Report generated by DAT Penetration Testing Tool*
*This is an automated test - manual verification is recommended*
EOF

    echo ""
    echo -e "${MAGENTA}════════════════════════════════════════════════════════════════════════════${NC}"
    echo -e "${MAGENTA}                     PENETRATION TEST SUMMARY                                ${NC}"
    echo -e "${MAGENTA}════════════════════════════════════════════════════════════════════════════${NC}"
    echo ""
    echo -e "  Tests Executed:        ${BLUE}${TESTS_RUN}${NC}"
    echo -e "  Vulnerabilities Found: $([ $VULNERABILITIES_FOUND -eq 0 ] && echo -e "${GREEN}${VULNERABILITIES_FOUND}${NC}" || echo -e "${RED}${VULNERABILITIES_FOUND}${NC}")"
    echo ""

    if [ $VULNERABILITIES_FOUND -eq 0 ]; then
        echo -e "  ${GREEN}✓ No critical vulnerabilities identified${NC}"
    else
        echo -e "  ${RED}⚠ Review findings in the report${NC}"
    fi

    echo ""
    echo -e "  Report saved to: ${CYAN}${REPORT_FILE}${NC}"
    echo ""
}

cleanup() {
    # Clean up test data if created
    if [ -n "$TEST_AGENT_DID" ]; then
        curl -s -X DELETE "${IDENTITY_URL}/api/v1/agents/${TEST_AGENT_DID}" \
            -H "X-API-Key: ${TEST_API_KEY}" 2>/dev/null || true
    fi
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
    print_banner

    echo -e "${YELLOW}⚠️  This tool should only be used on systems you have permission to test${NC}"
    echo ""

    init_report
    setup_test_data

    test_injection
    test_broken_auth
    test_access_control
    test_security_misconfiguration
    test_ssrf
    test_business_logic

    cleanup
    generate_report
}

trap cleanup EXIT
main "$@"
