#!/bin/bash
# ============================================================================
# DAT Platform - Build Report Generator
# Generates a comprehensive report of all platform components and their status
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
PLATFORM_ROOT="${PLATFORM_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
REPORT_DIR="${REPORT_DIR:-${PLATFORM_ROOT}/reports}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
REPORT_FILE="${REPORT_DIR}/build_report_${TIMESTAMP}.md"

cd "$PLATFORM_ROOT"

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
    echo -e "${GREEN}✓${NC} $1"
}

log_fail() {
    echo -e "${RED}✗${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}⚠${NC} $1"
}

log_info() {
    echo -e "${NC}  $1"
}

# ============================================================================
# Initialize Report
# ============================================================================

init_report() {
    mkdir -p "$REPORT_DIR"

    cat > "$REPORT_FILE" << 'EOF'
# DAT Platform - Build Report

EOF

    echo "**Generated:** $(date)" >> "$REPORT_FILE"
    echo "**Platform Version:** $(cat VERSION 2>/dev/null || echo 'N/A')" >> "$REPORT_FILE"
    echo "**Git Commit:** $(git rev-parse --short HEAD 2>/dev/null || echo 'N/A')" >> "$REPORT_FILE"
    echo "**Git Branch:** $(git branch --show-current 2>/dev/null || echo 'N/A')" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"
    echo "---" >> "$REPORT_FILE"
    echo "" >> "$REPORT_FILE"
}

add_to_report() {
    echo "$1" >> "$REPORT_FILE"
}

# ============================================================================
# Platform Overview
# ============================================================================

generate_overview() {
    log_header "Platform Overview"

    add_to_report "## Platform Overview"
    add_to_report ""
    add_to_report "### Directory Structure"
    add_to_report ""
    add_to_report "\`\`\`"

    # Generate directory tree (limited depth)
    if command -v tree &> /dev/null; then
        tree -L 2 -d --noreport 2>/dev/null | head -50 >> "$REPORT_FILE"
    else
        find . -maxdepth 2 -type d -not -path '*/\.*' -not -path './node_modules*' | head -30 >> "$REPORT_FILE"
    fi

    add_to_report "\`\`\`"
    add_to_report ""
}

# ============================================================================
# Service Build Status
# ============================================================================

check_services() {
    log_header "Service Build Status"

    add_to_report "## Services"
    add_to_report ""
    add_to_report "| Service | Status | TypeScript | Tests | Docker |"
    add_to_report "|---------|--------|------------|-------|--------|"

    local services=(
        "identity:src/services/identity"
        "binding:src/services/binding"
        "authorization:src/services/authorization"
        "gateway:src/services/gateway"
        "monitoring:src/services/monitoring"
        "reputation:src/services/reputation"
        "graphql:src/services/graphql"
        "anomaly-detection:src/services/anomaly-detection"
        "audit-storage:src/services/audit-storage"
    )

    for service_path in "${services[@]}"; do
        IFS=':' read -r service path <<< "$service_path"

        log_subheader "Checking $service service"

        local status="❌"
        local ts_status="❌"
        local test_status="❌"
        local docker_status="❌"

        if [ -d "$path" ]; then
            status="✅ Found"
            log_pass "Service directory exists"

            # Check TypeScript
            if [ -f "$path/tsconfig.json" ]; then
                ts_status="✅"
                log_pass "TypeScript configured"

                # Try to compile
                if (cd "$path" && npx tsc --noEmit 2>/dev/null); then
                    ts_status="✅ Compiles"
                    log_pass "TypeScript compiles"
                else
                    ts_status="⚠️ Errors"
                    log_warn "TypeScript has errors"
                fi
            fi

            # Check tests
            if [ -d "$path/tests" ] || [ -d "$path/__tests__" ] || ls "$path"/*.test.ts 2>/dev/null | head -1 > /dev/null; then
                test_status="✅ Found"
                log_pass "Tests found"
            else
                test_status="⚠️ None"
                log_warn "No tests found"
            fi

            # Check Dockerfile
            if [ -f "$path/Dockerfile" ]; then
                docker_status="✅"
                log_pass "Dockerfile exists"
            else
                docker_status="⚠️ None"
                log_warn "No Dockerfile"
            fi
        else
            log_fail "Service directory not found"
        fi

        add_to_report "| $service | $status | $ts_status | $test_status | $docker_status |"
    done

    add_to_report ""
}

# ============================================================================
# SDK Status
# ============================================================================

check_sdks() {
    log_header "SDK Status"

    add_to_report "## SDKs"
    add_to_report ""

    # Python SDK
    log_subheader "Python SDK"
    add_to_report "### Python SDK"
    add_to_report ""

    if [ -d "sdks/python" ]; then
        log_pass "Python SDK exists"
        add_to_report "- ✅ SDK directory exists"

        # Check modules
        local py_modules=(
            "client.py:Main client"
            "security.py:Security module"
            "network.py:Network security"
            "models.py:Data models"
            "exceptions.py:Error handling"
        )

        for module_desc in "${py_modules[@]}"; do
            IFS=':' read -r module desc <<< "$module_desc"
            if [ -f "sdks/python/dat/$module" ]; then
                log_pass "$desc ($module)"
                add_to_report "  - ✅ $desc"
            else
                log_warn "$desc missing ($module)"
                add_to_report "  - ⚠️ $desc missing"
            fi
        done

        # Check if installable
        if [ -f "sdks/python/setup.py" ] || [ -f "sdks/python/pyproject.toml" ]; then
            add_to_report "- ✅ Package configuration present"
        fi
    else
        log_fail "Python SDK not found"
        add_to_report "- ❌ SDK not found"
    fi

    add_to_report ""

    # JavaScript SDK
    log_subheader "JavaScript SDK"
    add_to_report "### JavaScript SDK"
    add_to_report ""

    if [ -d "sdks/javascript" ]; then
        log_pass "JavaScript SDK exists"
        add_to_report "- ✅ SDK directory exists"

        # Check modules
        local js_modules=(
            "client.ts:Main client"
            "security.ts:Security module"
            "network.ts:Network security"
            "types.ts:Type definitions"
            "errors.ts:Error handling"
        )

        for module_desc in "${js_modules[@]}"; do
            IFS=':' read -r module desc <<< "$module_desc"
            if [ -f "sdks/javascript/src/$module" ]; then
                log_pass "$desc ($module)"
                add_to_report "  - ✅ $desc"
            else
                log_warn "$desc missing ($module)"
                add_to_report "  - ⚠️ $desc missing"
            fi
        done

        # Check build
        if [ -f "sdks/javascript/package.json" ]; then
            add_to_report "- ✅ Package.json present"

            if [ -d "sdks/javascript/dist" ]; then
                add_to_report "- ✅ Built (dist/ exists)"
            else
                add_to_report "- ⚠️ Not built (run npm run build)"
            fi
        fi
    else
        log_fail "JavaScript SDK not found"
        add_to_report "- ❌ SDK not found"
    fi

    add_to_report ""
}

# ============================================================================
# Security Configuration
# ============================================================================

check_security() {
    log_header "Security Configuration"

    add_to_report "## Security Configuration"
    add_to_report ""

    add_to_report "### Security Features"
    add_to_report ""
    add_to_report "| Feature | Status | Location |"
    add_to_report "|---------|--------|----------|"

    local features=(
        "HTTPS Enforcement:infrastructure/nginx/nginx.conf:ssl_protocols"
        "HSTS Header:infrastructure/nginx/nginx.conf:Strict-Transport-Security"
        "CSP Header:infrastructure/nginx/nginx.conf:Content-Security-Policy"
        "Rate Limiting:infrastructure/nginx/nginx.conf:limit_req_zone"
        "CORS Restriction:infrastructure/nginx/nginx.conf:cors_origin"
        "Path Traversal Block:src/services/identity/src/middleware/security.ts:pathTraversalProtection"
        "CSRF Protection:src/services/identity/src/middleware/auth.ts:csrfProtection"
        "HMAC Signing:sdks/python/dat/security.py:RequestSigner"
        "Input Sanitization:sdks/javascript/src/security.ts:InputSanitizer"
        "Secure Cookies:src/services/identity/src/middleware/security.ts:setSecureSessionCookie"
    )

    for feature_check in "${features[@]}"; do
        IFS=':' read -r feature file pattern <<< "$feature_check"

        if [ -f "$file" ]; then
            if grep -q "$pattern" "$file" 2>/dev/null; then
                log_pass "$feature"
                add_to_report "| $feature | ✅ Enabled | \`$file\` |"
            else
                log_warn "$feature pattern not found"
                add_to_report "| $feature | ⚠️ Check | \`$file\` |"
            fi
        else
            log_fail "$feature file missing"
            add_to_report "| $feature | ❌ Missing | \`$file\` |"
        fi
    done

    add_to_report ""

    # Check for sensitive paths blocked
    add_to_report "### Sensitive Paths Blocked"
    add_to_report ""

    if [ -f "infrastructure/nginx/nginx.conf" ]; then
        local blocked_paths=$(grep -c "deny all" infrastructure/nginx/nginx.conf 2>/dev/null || echo "0")
        add_to_report "- $blocked_paths deny rules configured"

        if grep -q "\.git" infrastructure/nginx/nginx.conf 2>/dev/null; then
            add_to_report "- ✅ .git directory blocked"
        fi
        if grep -q "\.env" infrastructure/nginx/nginx.conf 2>/dev/null; then
            add_to_report "- ✅ .env files blocked"
        fi
        if grep -q "debug\|actuator" infrastructure/nginx/nginx.conf 2>/dev/null; then
            add_to_report "- ✅ Debug endpoints blocked"
        fi
    fi

    add_to_report ""
}

# ============================================================================
# Shared Packages
# ============================================================================

check_shared_packages() {
    log_header "Shared Packages"

    add_to_report "## Shared Packages"
    add_to_report ""
    add_to_report "| Package | Status | Description |"
    add_to_report "|---------|--------|-------------|"

    local packages=(
        "@dat/types:src/shared/types:Shared TypeScript types"
        "@dat/crypto:src/shared/crypto:Cryptographic utilities"
        "@dat/security:src/shared/security:Security middleware"
    )

    for pkg_info in "${packages[@]}"; do
        IFS=':' read -r name path desc <<< "$pkg_info"

        if [ -d "$path" ]; then
            if [ -f "$path/package.json" ]; then
                log_pass "$name"
                add_to_report "| $name | ✅ Present | $desc |"
            else
                log_warn "$name missing package.json"
                add_to_report "| $name | ⚠️ No package.json | $desc |"
            fi
        else
            log_fail "$name not found"
            add_to_report "| $name | ❌ Not found | $desc |"
        fi
    done

    add_to_report ""
}

# ============================================================================
# Infrastructure
# ============================================================================

check_infrastructure() {
    log_header "Infrastructure"

    add_to_report "## Infrastructure"
    add_to_report ""

    # Docker Compose
    log_subheader "Docker Compose"
    add_to_report "### Docker Compose"
    add_to_report ""

    if [ -f "docker-compose.yml" ]; then
        log_pass "docker-compose.yml exists"
        add_to_report "- ✅ docker-compose.yml present"

        local service_count=$(grep -c "^\s*[a-z].*:$" docker-compose.yml 2>/dev/null || echo "0")
        add_to_report "- $service_count services defined"
    else
        log_fail "docker-compose.yml not found"
        add_to_report "- ❌ docker-compose.yml not found"
    fi

    add_to_report ""

    # Nginx
    log_subheader "Nginx Configuration"
    add_to_report "### Nginx Configuration"
    add_to_report ""

    if [ -f "infrastructure/nginx/nginx.conf" ]; then
        log_pass "nginx.conf exists"
        add_to_report "- ✅ nginx.conf present"

        # Count configured routes
        local route_count=$(grep -c "location" infrastructure/nginx/nginx.conf 2>/dev/null || echo "0")
        add_to_report "- $route_count location blocks"

        # Check SSL
        if grep -q "ssl_certificate" infrastructure/nginx/nginx.conf 2>/dev/null; then
            add_to_report "- ✅ SSL configured"
        fi
    else
        log_fail "nginx.conf not found"
        add_to_report "- ❌ nginx.conf not found"
    fi

    add_to_report ""

    # Database
    log_subheader "Database"
    add_to_report "### Database"
    add_to_report ""

    local prisma_schemas=$(find . -name "schema.prisma" -not -path "./node_modules/*" 2>/dev/null | wc -l)
    add_to_report "- $prisma_schemas Prisma schema(s) found"

    if [ -f "src/services/identity/prisma/schema.prisma" ]; then
        local model_count=$(grep -c "^model" src/services/identity/prisma/schema.prisma 2>/dev/null || echo "0")
        add_to_report "- Identity service: $model_count models defined"
    fi

    add_to_report ""
}

# ============================================================================
# Health Check Scripts
# ============================================================================

check_scripts() {
    log_header "Health Check Scripts"

    add_to_report "## Health Check Scripts"
    add_to_report ""
    add_to_report "| Script | Status | Description |"
    add_to_report "|--------|--------|-------------|"

    local scripts=(
        "system-health.sh:System health check and security verification"
        "agent-verification.sh:Agent lifecycle testing"
        "build-report.sh:Build report generator (this script)"
    )

    for script_desc in "${scripts[@]}"; do
        IFS=':' read -r script desc <<< "$script_desc"
        local script_path="scripts/health-check/$script"

        if [ -f "$script_path" ]; then
            if [ -x "$script_path" ]; then
                log_pass "$script (executable)"
                add_to_report "| $script | ✅ Ready | $desc |"
            else
                log_warn "$script (not executable)"
                add_to_report "| $script | ⚠️ Not executable | $desc |"
            fi
        else
            log_fail "$script not found"
            add_to_report "| $script | ❌ Not found | $desc |"
        fi
    done

    add_to_report ""
    add_to_report "### Usage"
    add_to_report ""
    add_to_report "\`\`\`bash"
    add_to_report "# Run system health check"
    add_to_report "./scripts/health-check/system-health.sh"
    add_to_report ""
    add_to_report "# Run agent verification tests"
    add_to_report "./scripts/health-check/agent-verification.sh"
    add_to_report ""
    add_to_report "# Generate build report"
    add_to_report "./scripts/health-check/build-report.sh"
    add_to_report "\`\`\`"
    add_to_report ""
}

# ============================================================================
# Generate Summary
# ============================================================================

generate_summary() {
    log_header "Generating Summary"

    add_to_report "---"
    add_to_report ""
    add_to_report "## Quick Start"
    add_to_report ""
    add_to_report "### Prerequisites"
    add_to_report ""
    add_to_report "- Node.js 18+"
    add_to_report "- Python 3.9+"
    add_to_report "- Docker & Docker Compose"
    add_to_report "- PostgreSQL (or use Docker)"
    add_to_report ""
    add_to_report "### Starting the Platform"
    add_to_report ""
    add_to_report "\`\`\`bash"
    add_to_report "# Start all services"
    add_to_report "docker-compose up -d"
    add_to_report ""
    add_to_report "# Run health check"
    add_to_report "./scripts/health-check/system-health.sh"
    add_to_report ""
    add_to_report "# Run agent verification"
    add_to_report "./scripts/health-check/agent-verification.sh"
    add_to_report "\`\`\`"
    add_to_report ""
    add_to_report "---"
    add_to_report ""
    add_to_report "*Build report generated by DAT Platform Build Script*"

    echo ""
    log_header "Build Report Complete"
    echo ""
    echo -e "Report saved to: ${CYAN}$REPORT_FILE${NC}"
    echo ""
    echo -e "To view the report:"
    echo -e "  ${GREEN}cat $REPORT_FILE${NC}"
    echo -e "  ${GREEN}open $REPORT_FILE${NC} (macOS)"
}

# ============================================================================
# Main Execution
# ============================================================================

main() {
    echo -e "${MAGENTA}"
    echo "╔════════════════════════════════════════════════════════════╗"
    echo "║         DAT Platform - Build Report Generator              ║"
    echo "║         Comprehensive Platform Status Report               ║"
    echo "╚════════════════════════════════════════════════════════════╝"
    echo -e "${NC}"

    init_report
    generate_overview
    check_services
    check_sdks
    check_security
    check_shared_packages
    check_infrastructure
    check_scripts
    generate_summary
}

main "$@"
