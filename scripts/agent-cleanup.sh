#!/bin/bash

# ============================================================================
# DAT Platform - Agent Data Cleanup Script
# ============================================================================
# Clears stale agent data: tasks, steps, delegations, memories, Redis keys.
# Preserves: monitoring jobs, connected apps, agent identity, LLM config.
#
# Usage:
#   ./scripts/agent-cleanup.sh              # Interactive mode (prompts before delete)
#   ./scripts/agent-cleanup.sh --force      # Skip confirmation prompts
#   ./scripts/agent-cleanup.sh --dry-run    # Show what would be deleted without deleting
#   ./scripts/agent-cleanup.sh --production # Run against VPS (ssh root@<YOUR_VPS_IP>)
#   ./scripts/agent-cleanup.sh --keep-memories  # Keep agent_memories table
#   ./scripts/agent-cleanup.sh --keep-monitors  # Keep monitoring_jobs table
#   ./scripts/agent-cleanup.sh --days 7     # Only delete tasks older than N days
#
# Examples:
#   ./scripts/agent-cleanup.sh --dry-run                    # Preview locally
#   ./scripts/agent-cleanup.sh --production --force          # Clean VPS, no prompts
#   ./scripts/agent-cleanup.sh --production --days 3         # VPS, only >3 day old tasks
#   ./scripts/agent-cleanup.sh --force --keep-memories       # Local, keep memories
# ============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

# Defaults
FORCE=false
DRY_RUN=false
PRODUCTION=false
KEEP_MEMORIES=false
KEEP_MONITORS=false
DAYS=0  # 0 = all
VPS_HOST="root@<YOUR_VPS_IP>"
VPS_PATH="/path/to/dat-platform"

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --force)      FORCE=true; shift ;;
    --dry-run)    DRY_RUN=true; shift ;;
    --production) PRODUCTION=true; shift ;;
    --keep-memories)  KEEP_MEMORIES=true; shift ;;
    --keep-monitors)  KEEP_MONITORS=true; shift ;;
    --days)       DAYS="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 [--force] [--dry-run] [--production] [--keep-memories] [--keep-monitors] [--days N]"
      exit 0
      ;;
    *)
      echo -e "${RED}Unknown option: $1${NC}"
      exit 1
      ;;
  esac
done

# ============================================================================
# Helper: run command locally or on VPS
# ============================================================================
run_cmd() {
  if $PRODUCTION; then
    ssh "$VPS_HOST" "$1"
  else
    eval "$1"
  fi
}

# ============================================================================
# Helper: run docker compose command
# ============================================================================
docker_cmd() {
  local base_dir
  if $PRODUCTION; then
    base_dir="$VPS_PATH"
  else
    base_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  fi

  if $PRODUCTION; then
    run_cmd "cd $base_dir && docker compose -f docker-compose.yml -f docker-compose.prod.yml $1" 2>&1 | grep -v "level=warning" | grep -v "attribute.*version.*obsolete"
  else
    cd "$base_dir"
    docker compose $1 2>&1 | grep -v "level=warning" | grep -v "attribute.*version.*obsolete"
  fi
}

# ============================================================================
# Helper: run psql command against dat_agent database
# ============================================================================
psql_cmd() {
  docker_cmd "exec -T postgres psql -U postgres -d dat_agent -t -c \"$1\""
}

# ============================================================================
# Helper: run redis-cli command
# ============================================================================
redis_cmd() {
  local redis_pass
  if $PRODUCTION; then
    redis_pass=$(run_cmd "grep REDIS_PASSWORD $VPS_PATH/.env | cut -d= -f2")
  else
    redis_pass=$(grep REDIS_PASSWORD .env 2>/dev/null | cut -d= -f2 || echo "")
  fi

  if [ -n "$redis_pass" ]; then
    docker_cmd "exec -T redis redis-cli --no-auth-warning -a $redis_pass $1"
  else
    docker_cmd "exec -T redis redis-cli $1"
  fi
}

# ============================================================================
# Header
# ============================================================================
echo ""
echo -e "${CYAN}============================================================================${NC}"
echo -e "${CYAN}  DAT Platform - Agent Data Cleanup                                        ${NC}"
echo -e "${CYAN}============================================================================${NC}"
echo ""

if $PRODUCTION; then
  echo -e "  Target:  ${RED}${BOLD}PRODUCTION VPS${NC} ($VPS_HOST)"
else
  echo -e "  Target:  ${GREEN}Local Docker${NC}"
fi

if $DRY_RUN; then
  echo -e "  Mode:    ${YELLOW}DRY RUN${NC} (no changes will be made)"
elif $FORCE; then
  echo -e "  Mode:    ${RED}FORCE${NC} (no confirmation prompts)"
else
  echo -e "  Mode:    ${GREEN}Interactive${NC}"
fi

if [ "$DAYS" -gt 0 ]; then
  echo -e "  Filter:  Tasks older than ${BOLD}$DAYS days${NC}"
else
  echo -e "  Filter:  ${BOLD}All data${NC}"
fi

echo -e "  Keep:    Memories=${KEEP_MEMORIES}, Monitors=${KEEP_MONITORS}"
echo ""

# ============================================================================
# Step 1: Show current data counts
# ============================================================================
echo -e "${BOLD}Current Data:${NC}"
echo -e "  ─────────────────────────────────────"

TASK_COUNT=$(psql_cmd "SELECT COUNT(*) FROM agent_tasks;" | tr -d ' ')
STEP_COUNT=$(psql_cmd "SELECT COUNT(*) FROM task_steps;" | tr -d ' ')
APPROVAL_COUNT=$(psql_cmd "SELECT COUNT(*) FROM task_approvals;" | tr -d ' ')
VOTE_COUNT=$(psql_cmd "SELECT COUNT(*) FROM approval_votes;" | tr -d ' ')
DELEGATION_COUNT=$(psql_cmd "SELECT COUNT(*) FROM delegation_records;" | tr -d ' ')
NEGOTIATION_COUNT=$(psql_cmd "SELECT COUNT(*) FROM negotiation_sessions;" | tr -d ' ')
MEMORY_COUNT=$(psql_cmd "SELECT COUNT(*) FROM agent_memories;" | tr -d ' ')
MONITOR_COUNT=$(psql_cmd "SELECT COUNT(*) FROM monitoring_jobs;" | tr -d ' ')

echo -e "  agent_tasks:          ${BOLD}$TASK_COUNT${NC}"
echo -e "  task_steps:           ${BOLD}$STEP_COUNT${NC}"
echo -e "  task_approvals:       ${BOLD}$APPROVAL_COUNT${NC}"
echo -e "  approval_votes:       ${BOLD}$VOTE_COUNT${NC}"
echo -e "  delegation_records:   ${BOLD}$DELEGATION_COUNT${NC}"
echo -e "  negotiation_sessions: ${BOLD}$NEGOTIATION_COUNT${NC}"
echo -e "  agent_memories:       ${BOLD}$MEMORY_COUNT${NC}"
echo -e "  monitoring_jobs:      ${BOLD}$MONITOR_COUNT${NC} (${GREEN}preserved${NC})"

# Show status breakdown
echo ""
echo -e "  ${BOLD}Tasks by status:${NC}"
psql_cmd "SELECT '    ' || status || ': ' || COUNT(*) FROM agent_tasks GROUP BY status ORDER BY COUNT(*) DESC;" | sed 's/^ *//'

# Count Redis keys
REDIS_TASK_COUNT=$(redis_cmd "KEYS dat:agent:task:*" | wc -l | tr -d ' ')
REDIS_MEMORY_COUNT=$(redis_cmd "KEYS dat:agent:memory:*" | wc -l | tr -d ' ')

echo ""
echo -e "  ${BOLD}Redis keys:${NC}"
echo -e "    Task keys:         ${BOLD}$REDIS_TASK_COUNT${NC}"
echo -e "    Memory keys:       ${BOLD}$REDIS_MEMORY_COUNT${NC}"
echo ""

# ============================================================================
# Step 2: Build age filter if --days specified
# ============================================================================
AGE_FILTER=""
if [ "$DAYS" -gt 0 ]; then
  AGE_FILTER="WHERE created_at < NOW() - INTERVAL '$DAYS days'"
  TASK_DELETE_COUNT=$(psql_cmd "SELECT COUNT(*) FROM agent_tasks $AGE_FILTER;" | tr -d ' ')
  echo -e "  Tasks matching age filter (>$DAYS days): ${BOLD}$TASK_DELETE_COUNT${NC}"
  echo ""
fi

# ============================================================================
# Step 3: Confirmation
# ============================================================================
if $DRY_RUN; then
  echo -e "${YELLOW}DRY RUN — showing what would be deleted:${NC}"
  echo ""
  echo -e "  ${RED}DELETE${NC} approval_votes (all for matching tasks)"
  echo -e "  ${RED}DELETE${NC} task_approvals (all for matching tasks)"
  echo -e "  ${RED}DELETE${NC} task_steps (all for matching tasks)"
  echo -e "  ${RED}DELETE${NC} delegation_records (all)"
  echo -e "  ${RED}DELETE${NC} negotiation_sessions (all)"
  echo -e "  ${RED}DELETE${NC} agent_tasks ${AGE_FILTER:-"(all)"}"
  if ! $KEEP_MEMORIES; then
    echo -e "  ${RED}DELETE${NC} agent_memories (all)"
  else
    echo -e "  ${GREEN}KEEP${NC}   agent_memories"
  fi
  if ! $KEEP_MONITORS; then
    echo -e "  ${GREEN}KEEP${NC}   monitoring_jobs (always preserved unless --keep-monitors=false)"
  fi
  echo -e "  ${RED}DELETE${NC} Redis: dat:agent:task:* keys"
  echo -e "  ${RED}DELETE${NC} Redis: dat:agent:memory:* keys"
  echo -e "  ${RED}DELETE${NC} Redis: dat:agent:running:* keys"
  echo -e "  ${RED}DELETE${NC} Redis: dat:agent:queue"
  echo -e "  ${GREEN}KEEP${NC}   Redis: dat:agent:framework:* (agent identity)"
  echo -e "  ${GREEN}KEEP${NC}   Redis: dat:agent:apps:* (connected apps cache)"
  echo -e "  ${GREEN}KEEP${NC}   Redis: dat:agent:llm-config:* (BYOK config)"
  echo -e "  ${GREEN}KEEP${NC}   Redis: dat:agent:trust:* (auto-refills in 60s)"
  echo ""
  echo -e "${YELLOW}No changes made. Run without --dry-run to execute.${NC}"
  exit 0
fi

if ! $FORCE; then
  echo -e "${YELLOW}This will permanently delete agent tasks, steps, delegations${NC}"
  if ! $KEEP_MEMORIES; then
    echo -e "${YELLOW}and semantic memories from the database.${NC}"
  fi
  echo ""
  read -p "Continue? (y/N) " -n 1 -r
  echo ""
  if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo -e "${RED}Aborted.${NC}"
    exit 1
  fi
  echo ""
fi

# ============================================================================
# Step 4: PostgreSQL cleanup
# ============================================================================
echo -e "${BOLD}Cleaning PostgreSQL...${NC}"

if [ "$DAYS" -gt 0 ]; then
  # Age-based cleanup — need to get task IDs first, then cascade
  TASK_IDS_QUERY="SELECT id FROM agent_tasks $AGE_FILTER"
  APPROVAL_IDS_QUERY="SELECT id FROM task_approvals WHERE task_id IN ($TASK_IDS_QUERY)"

  psql_cmd "DELETE FROM approval_votes WHERE approval_id IN ($APPROVAL_IDS_QUERY);"
  echo -e "  Deleted approval_votes for tasks >$DAYS days"

  psql_cmd "DELETE FROM task_approvals WHERE task_id IN ($TASK_IDS_QUERY);"
  echo -e "  Deleted task_approvals for tasks >$DAYS days"

  psql_cmd "DELETE FROM task_steps WHERE task_id IN ($TASK_IDS_QUERY);"
  echo -e "  Deleted task_steps for tasks >$DAYS days"

  psql_cmd "DELETE FROM delegation_records;"
  echo -e "  Deleted all delegation_records"

  psql_cmd "DELETE FROM negotiation_sessions;"
  echo -e "  Deleted all negotiation_sessions"

  psql_cmd "DELETE FROM agent_tasks $AGE_FILTER;"
  echo -e "  Deleted agent_tasks >$DAYS days"
else
  # Full cleanup — delete in FK dependency order (children first)
  psql_cmd "DELETE FROM approval_votes;"
  echo -e "  ${GREEN}✓${NC} Cleared approval_votes"

  psql_cmd "DELETE FROM task_approvals;"
  echo -e "  ${GREEN}✓${NC} Cleared task_approvals"

  psql_cmd "DELETE FROM task_steps;"
  echo -e "  ${GREEN}✓${NC} Cleared task_steps"

  psql_cmd "DELETE FROM delegation_records;"
  echo -e "  ${GREEN}✓${NC} Cleared delegation_records"

  psql_cmd "DELETE FROM negotiation_sessions;"
  echo -e "  ${GREEN}✓${NC} Cleared negotiation_sessions"

  psql_cmd "DELETE FROM agent_tasks;"
  echo -e "  ${GREEN}✓${NC} Cleared agent_tasks"
fi

if ! $KEEP_MEMORIES; then
  psql_cmd "DELETE FROM agent_memories;"
  echo -e "  ${GREEN}✓${NC} Cleared agent_memories"
else
  echo -e "  ${YELLOW}⊘${NC} Skipped agent_memories (--keep-memories)"
fi

echo -e "  ${YELLOW}⊘${NC} Preserved monitoring_jobs ($MONITOR_COUNT jobs)"
echo ""

# ============================================================================
# Step 5: Redis cleanup
# ============================================================================
echo -e "${BOLD}Cleaning Redis...${NC}"

redis_cmd "EVAL \"
local deleted = 0

-- Delete task keys
local taskKeys = redis.call('KEYS', 'dat:agent:task:*')
for i=1,#taskKeys do redis.call('DEL', taskKeys[i]); deleted = deleted + 1 end

-- Delete conversation memory keys
local memKeys = redis.call('KEYS', 'dat:agent:memory:*')
for i=1,#memKeys do redis.call('DEL', memKeys[i]); deleted = deleted + 1 end

-- Delete running set
local runKeys = redis.call('KEYS', 'dat:agent:running:*')
for i=1,#runKeys do redis.call('DEL', runKeys[i]); deleted = deleted + 1 end

-- Delete lock keys
local lockKeys = redis.call('KEYS', 'dat:agent:lock:*')
for i=1,#lockKeys do redis.call('DEL', lockKeys[i]); deleted = deleted + 1 end

-- Delete queue
redis.call('DEL', 'dat:agent:queue')
deleted = deleted + 1

-- Delete monitor summary (will regenerate)
redis.call('DEL', 'dat:agent:monitor:summary')
deleted = deleted + 1

return deleted
\" 0" > /dev/null

echo -e "  ${GREEN}✓${NC} Cleared task keys (dat:agent:task:*)"
echo -e "  ${GREEN}✓${NC} Cleared conversation memory (dat:agent:memory:*)"
echo -e "  ${GREEN}✓${NC} Cleared running sets (dat:agent:running:*)"
echo -e "  ${GREEN}✓${NC} Cleared locks (dat:agent:lock:*)"
echo -e "  ${GREEN}✓${NC} Cleared queue (dat:agent:queue)"
echo -e "  ${YELLOW}⊘${NC} Preserved agent identity (dat:agent:framework:*)"
echo -e "  ${YELLOW}⊘${NC} Preserved connected apps (dat:agent:apps:*)"
echo -e "  ${YELLOW}⊘${NC} Preserved LLM config (dat:agent:llm-config:*)"
echo -e "  ${YELLOW}⊘${NC} Preserved trust caches (dat:agent:trust:* — auto-refill 60s)"
echo ""

# ============================================================================
# Step 6: Verify
# ============================================================================
echo -e "${BOLD}Verification:${NC}"
echo -e "  ─────────────────────────────────────"

POST_TASKS=$(psql_cmd "SELECT COUNT(*) FROM agent_tasks;" | tr -d ' ')
POST_STEPS=$(psql_cmd "SELECT COUNT(*) FROM task_steps;" | tr -d ' ')
POST_MEMORIES=$(psql_cmd "SELECT COUNT(*) FROM agent_memories;" | tr -d ' ')
POST_MONITORS=$(psql_cmd "SELECT COUNT(*) FROM monitoring_jobs;" | tr -d ' ')
POST_REDIS=$(redis_cmd "KEYS dat:agent:task:*" | wc -l | tr -d ' ')

echo -e "  agent_tasks:     ${GREEN}$POST_TASKS${NC}"
echo -e "  task_steps:      ${GREEN}$POST_STEPS${NC}"
echo -e "  agent_memories:  ${GREEN}$POST_MEMORIES${NC}"
echo -e "  monitoring_jobs: ${GREEN}$POST_MONITORS${NC} (preserved)"
echo -e "  Redis task keys: ${GREEN}$POST_REDIS${NC}"
echo ""
echo -e "${GREEN}${BOLD}Agent data cleanup complete.${NC}"
echo ""
