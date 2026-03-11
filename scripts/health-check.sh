#!/bin/bash
# ============================================================================
# DAT Platform - Health Check Script
# ============================================================================
#
# Usage:
#   ./scripts/health-check.sh          # Check all services
#   ./scripts/health-check.sh --json   # Output as JSON
#   ./scripts/health-check.sh --brief  # One-line summary
#
# Exit codes:
#   0 = All services healthy
#   1 = One or more services unhealthy
#
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
DIM='\033[2m'
NC='\033[0m'

# Counters
PASS=0
FAIL=0
WARN=0

# Load .env for passwords
if [ -f "$PROJECT_DIR/.env" ]; then
    set -a
    source "$PROJECT_DIR/.env"
    set +a
fi

# ============================================================================
# Check Functions
# ============================================================================

check_service() {
    local name="$1"
    local port="$2"
    local container="dat-${name}-service"
    local endpoint="${3:-/health}"

    local status="unhealthy"
    local response_time=""
    local details=""

    # Check if container is running
    if ! docker ps --format '{{.Names}}' | grep -q "^${container}$"; then
        status="stopped"
        details="Container not running"
    else
        # Try health check via curl inside container
        local start_ms=$(date +%s%N)
        if docker exec "$container" wget -q -O- --timeout=5 "http://localhost:${port}${endpoint}" &> /dev/null 2>&1; then
            local end_ms=$(date +%s%N)
            response_time=$(( (end_ms - start_ms) / 1000000 ))
            status="healthy"
            details="${response_time}ms"
        elif docker exec "$container" curl -sf --max-time 5 "http://localhost:${port}${endpoint}" &> /dev/null 2>&1; then
            local end_ms=$(date +%s%N)
            response_time=$(( (end_ms - start_ms) / 1000000 ))
            status="healthy"
            details="${response_time}ms"
        else
            # Container running but health check failed
            status="unhealthy"
            local restart_count=$(docker inspect --format='{{.RestartCount}}' "$container" 2>/dev/null || echo "?")
            details="health check failed (restarts: $restart_count)"
        fi
    fi

    # Output based on format
    if [ "${OUTPUT_FORMAT:-}" = "json" ]; then
        echo "    \"${name}\": {\"status\": \"${status}\", \"port\": ${port}, \"details\": \"${details}\"},"
    elif [ "${OUTPUT_FORMAT:-}" = "brief" ]; then
        if [ "$status" = "healthy" ]; then
            echo -n "✓"
        else
            echo -n "✗"
        fi
    else
        if [ "$status" = "healthy" ]; then
            printf "  ${GREEN}✓${NC} %-24s ${DIM}port %-5s${NC} ${GREEN}%s${NC}\n" "$name" "$port" "$details"
            ((PASS++))
        elif [ "$status" = "stopped" ]; then
            printf "  ${YELLOW}○${NC} %-24s ${DIM}port %-5s${NC} ${YELLOW}%s${NC}\n" "$name" "$port" "$details"
            ((WARN++))
        else
            printf "  ${RED}✗${NC} %-24s ${DIM}port %-5s${NC} ${RED}%s${NC}\n" "$name" "$port" "$details"
            ((FAIL++))
        fi
    fi
}

check_infra() {
    local name="$1"
    local container="dat-${name}"
    local status="unhealthy"
    local details=""

    case "$name" in
        postgres)
            if docker exec "$container" pg_isready -U postgres &> /dev/null; then
                status="healthy"
                local db_count=$(docker exec "$container" psql -U postgres -tAc "SELECT count(*) FROM pg_database WHERE datistemplate = false;" 2>/dev/null || echo "?")
                details="${db_count} databases"
            fi
            ;;
        timescaledb)
            if docker exec "$container" pg_isready -U postgres &> /dev/null; then
                status="healthy"
                details="ready"
            fi
            ;;
        redis)
            if docker exec "$container" redis-cli ${REDIS_PASSWORD:+-a "$REDIS_PASSWORD"} ping &> /dev/null 2>&1; then
                status="healthy"
                local mem=$(docker exec "$container" redis-cli ${REDIS_PASSWORD:+-a "$REDIS_PASSWORD"} info memory 2>/dev/null | grep "used_memory_human" | cut -d: -f2 | tr -d '[:space:]')
                details="mem: ${mem:-?}"
            fi
            ;;
        minio)
            if docker exec "$container" curl -sf http://localhost:9000/minio/health/live &> /dev/null 2>&1; then
                status="healthy"
                details="live"
            fi
            ;;
        opa)
            if docker exec "$container" wget -q -O- http://localhost:8181/health &> /dev/null 2>&1; then
                status="healthy"
                details="ready"
            fi
            ;;
        nginx)
            if curl -sf http://localhost:8080 > /dev/null 2>&1; then
                status="healthy"
                details="serving"
            elif docker ps --format '{{.Names}}' | grep -q "^${container}$"; then
                status="unhealthy"
                details="running but not responding"
            fi
            ;;
        prometheus)
            if docker exec "$container" wget -q -O- http://localhost:9090/-/healthy &> /dev/null 2>&1; then
                status="healthy"
                details="scraping"
            fi
            ;;
        grafana)
            if docker exec "$container" wget -q -O- http://localhost:3000/api/health &> /dev/null 2>&1; then
                status="healthy"
                details="dashboards ready"
            fi
            ;;
    esac

    if [ "${OUTPUT_FORMAT:-}" = "json" ]; then
        echo "    \"${name}\": {\"status\": \"${status}\", \"details\": \"${details}\"},"
    elif [ "${OUTPUT_FORMAT:-}" = "brief" ]; then
        if [ "$status" = "healthy" ]; then
            echo -n "✓"
        else
            echo -n "✗"
        fi
    else
        if [ "$status" = "healthy" ]; then
            printf "  ${GREEN}✓${NC} %-24s ${GREEN}%s${NC}\n" "$name" "$details"
            ((PASS++))
        else
            printf "  ${RED}✗${NC} %-24s ${RED}%s${NC}\n" "$name" "${details:-not responding}"
            ((FAIL++))
        fi
    fi
}

# ============================================================================
# Main
# ============================================================================

OUTPUT_FORMAT="${1:-}"
case "$OUTPUT_FORMAT" in
    --json)
        OUTPUT_FORMAT="json"
        ;;
    --brief)
        OUTPUT_FORMAT="brief"
        ;;
    *)
        OUTPUT_FORMAT="full"
        ;;
esac

if [ "$OUTPUT_FORMAT" = "json" ]; then
    echo "{"
    echo "  \"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\","
    echo "  \"services\": {"
fi

if [ "$OUTPUT_FORMAT" = "full" ]; then
    echo ""
    echo -e "${CYAN}━━━ DAT Platform Health Check ━━━${NC}"
    echo -e "${DIM}$(date '+%Y-%m-%d %H:%M:%S')${NC}"
    echo ""
    echo -e "${BLUE}Infrastructure:${NC}"
fi

if [ "$OUTPUT_FORMAT" = "brief" ]; then
    echo -n "DAT Health: infra["
fi

# Check infrastructure
check_infra "postgres"
check_infra "timescaledb"
check_infra "redis"
check_infra "minio"
check_infra "opa"
check_infra "nginx"
check_infra "prometheus"
check_infra "grafana"

if [ "$OUTPUT_FORMAT" = "brief" ]; then
    echo -n "] services["
fi

if [ "$OUTPUT_FORMAT" = "full" ]; then
    echo ""
    echo -e "${BLUE}Microservices:${NC}"
fi

# Check microservices
check_service "identity" "3001"
check_service "binding" "3002"
check_service "authorization" "3003"
check_service "gateway" "3004"
check_service "monitoring" "3005"
check_service "reputation" "3006"
check_service "graphql" "3007"
check_service "anomaly-detection" "3008"
check_service "audit-storage" "3009"
check_service "verifier" "3010"
check_service "zk" "3011"
check_service "tee-attestation" "3012"
check_service "escrow" "3013"
check_service "chatbot" "3014"
check_service "agent-registry" "3015"
check_service "org-webhook" "3016"

if [ "$OUTPUT_FORMAT" = "json" ]; then
    echo "  },"
    echo "  \"summary\": {\"total\": $((PASS + FAIL + WARN)), \"healthy\": $PASS, \"unhealthy\": $FAIL, \"stopped\": $WARN}"
    echo "}"
elif [ "$OUTPUT_FORMAT" = "brief" ]; then
    echo "] ${PASS}/${PASS+FAIL+WARN} healthy $(date '+%H:%M')"
else
    echo ""
    echo -e "${CYAN}━━━ Summary ━━━${NC}"
    TOTAL=$((PASS + FAIL + WARN))
    echo -e "  ${GREEN}Healthy:${NC}   $PASS/$TOTAL"
    if [ "$FAIL" -gt 0 ]; then
        echo -e "  ${RED}Unhealthy:${NC} $FAIL/$TOTAL"
    fi
    if [ "$WARN" -gt 0 ]; then
        echo -e "  ${YELLOW}Stopped:${NC}   $WARN/$TOTAL"
    fi
    echo ""

    # Resource usage summary
    echo -e "${BLUE}Resource Usage:${NC}"
    TOTAL_MEM=$(docker stats --no-stream --format "{{.MemUsage}}" 2>/dev/null | awk -F/ '{
        val=$1;
        gsub(/[[:space:]]/, "", val);
        if (val ~ /GiB/) { gsub(/GiB/, "", val); sum += val * 1024 }
        else if (val ~ /MiB/) { gsub(/MiB/, "", val); sum += val }
        else if (val ~ /KiB/) { gsub(/KiB/, "", val); sum += val / 1024 }
    } END { printf "%.1f", sum/1024 }')
    echo -e "  Total Memory: ${TOTAL_MEM}GB"

    CONTAINERS_RUNNING=$(docker ps --filter "name=dat-" --format '{{.Names}}' | wc -l)
    echo -e "  Containers Running: $CONTAINERS_RUNNING/24"
    echo ""
fi

# Exit code based on failures
if [ "$FAIL" -gt 0 ]; then
    exit 1
fi
exit 0
