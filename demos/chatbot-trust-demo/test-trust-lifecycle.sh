#!/bin/bash
# ============================================================================
# DAT Chatbot Trust Score Lifecycle Demo
# Shows how the chatbot's trust score changes with real interactions
# ============================================================================

set -euo pipefail

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
DIM='\033[2m'
NC='\033[0m'

CHATBOT_URL="${CHATBOT_URL:-http://localhost:3014}"
REPUTATION_URL="${REPUTATION_URL:-http://localhost:3006}"

# ============================================================================
# Helpers
# ============================================================================

banner() {
  echo ""
  echo -e "${CYAN}╔══════════════════════════════════════════════════════════════╗${NC}"
  echo -e "${CYAN}║${BOLD}  $1${NC}"
  echo -e "${CYAN}╚══════════════════════════════════════════════════════════════╝${NC}"
  echo ""
}

get_trust() {
  local did="$1"
  curl -s "$REPUTATION_URL/api/v1/reputation/$did"
}

print_trust() {
  local label="$1"
  local data="$2"
  echo -e "${BOLD}  $label${NC}"
  echo "$data" | python3 -c "
import sys, json
d = json.load(sys.stdin)
trust = d['trustScore']
rel = d['reliabilityScore']
perf = d['performanceScore']
comp = d['complianceScore']
sec = d['securityScore']
inter = d['totalInteractions']
rate = d.get('successRate', 0)

# Color the trust score
if trust >= 50:
    color = '\033[0;32m'  # green
elif trust >= 30:
    color = '\033[1;33m'  # yellow
else:
    color = '\033[0;31m'  # red

print(f'    Trust Score:     {color}{trust:.2f}{chr(27)}[0m')
print(f'    Reliability:     {rel:.1f}')
print(f'    Performance:     {perf:.1f}')
print(f'    Compliance:      {comp:.1f}')
print(f'    Security:        {sec:.1f}')
print(f'    Interactions:    {inter}')
print(f'    Success Rate:    {rate:.0f}%')
"
  echo ""
}

send_message() {
  local session="$1"
  local msg="$2"
  curl -s -X POST "$CHATBOT_URL/api/v1/chat/message" \
    -H "Content-Type: application/json" \
    -d "{\"sessionId\":\"$session\",\"message\":\"$msg\"}"
}

send_reputation_event() {
  local did="$1"
  local event="$2"
  local extra="${3:-}"
  local body="{\"event\":\"$event\"$extra}"
  curl -s -X POST "$REPUTATION_URL/api/v1/reputation/$did/update" \
    -H "Content-Type: application/json" \
    -d "$body"
}

# ============================================================================
# Start Demo
# ============================================================================

banner "DAT Chatbot Trust Score Lifecycle Demo"

echo -e "${DIM}  This demo shows how the chatbot's trust score changes${NC}"
echo -e "${DIM}  organically through real interactions and external events.${NC}"
echo ""

# Step 1: Get agent info
echo -e "${YELLOW}[1/6]${NC} Getting chatbot agent info..."
AGENT_DATA=$(curl -s "$CHATBOT_URL/api/v1/chat/agent")
DID=$(echo "$AGENT_DATA" | python3 -c "import sys,json; print(json.load(sys.stdin)['data']['did'])")
echo -e "  Agent DID: ${CYAN}$DID${NC}"
echo ""

TRUST_DATA=$(get_trust "$DID")
print_trust "INITIAL STATE" "$TRUST_DATA"

# Step 2: Organic trust building through chat
banner "Phase 1: Organic Trust Building (Chat Messages)"

SESSION=$(curl -s -X POST "$CHATBOT_URL/api/v1/chat/session" | python3 -c "import sys,json; print(json.load(sys.stdin)['data']['sessionId'])")
echo -e "  Session: ${DIM}$SESSION${NC}"
echo ""

MESSAGES=(
  "Hello, what can you help me with?"
  "What is DAT?"
  "How does trust scoring work?"
  "Tell me about DIDs and agent identity"
  "What about MCP integration?"
  "How does the authorization system work?"
  "Tell me about the SDK"
  "What security features does DAT have?"
  "How many microservices are there?"
  "Thank you for the information!"
)

echo -e "  ${BOLD}Sending 10 chat messages...${NC}"
for i in "${!MESSAGES[@]}"; do
  MSG="${MESSAGES[$i]}"
  RESULT=$(send_message "$SESSION" "$MSG")
  SUCCESS=$(echo "$RESULT" | python3 -c "import sys,json; print('✓' if json.load(sys.stdin).get('success') else '✗')" 2>/dev/null)
  echo -e "    ${GREEN}$SUCCESS${NC} [$((i+1))/10] \"$MSG\""
  sleep 0.3
done

sleep 2
echo ""
TRUST_DATA=$(get_trust "$DID")
print_trust "AFTER 10 SUCCESSFUL CHATS" "$TRUST_DATA"

# Step 3: External verification event (big boost)
banner "Phase 2: Verification Event (Big Boost)"

echo -e "  Sending ${GREEN}verification${NC} event (DID verification complete)..."
send_reputation_event "$DID" "verification" ",\"details\":{\"method\":\"did_verification\"}" > /dev/null
sleep 1

TRUST_DATA=$(get_trust "$DID")
print_trust "AFTER VERIFICATION" "$TRUST_DATA"

# Step 4: Simulate failures
banner "Phase 3: Simulated Failures (Trust Drops)"

echo -e "  Sending ${RED}action_failure${NC} events..."
for i in 1 2 3; do
  send_reputation_event "$DID" "action_failure" ",\"details\":{\"reason\":\"timeout_$i\"}" > /dev/null
  echo -e "    ${RED}✗${NC} Failure #$i (reliability -0.3)"
  sleep 0.3
done

sleep 1
TRUST_DATA=$(get_trust "$DID")
print_trust "AFTER 3 FAILURES" "$TRUST_DATA"

# Step 5: Policy violation (severe drop)
banner "Phase 4: Policy Violation (Severe Drop)"

echo -e "  Sending ${RED}violation${NC} event (compliance -5.0, security -2.0)..."
send_reputation_event "$DID" "violation" ",\"details\":{\"type\":\"policy_breach\"}" > /dev/null
sleep 1

TRUST_DATA=$(get_trust "$DID")
print_trust "AFTER VIOLATION" "$TRUST_DATA"

# Step 6: Recovery through good behavior
banner "Phase 5: Recovery Through Good Behavior"

echo -e "  Sending 15 ${GREEN}action_success${NC} events to rebuild trust..."
for i in $(seq 1 15); do
  send_reputation_event "$DID" "action_success" ",\"responseTime\":$((50 + RANDOM % 100))" > /dev/null
  sleep 0.1
done
echo -e "    ${GREEN}✓${NC} 15 successes sent"

echo -e "  Sending another ${GREEN}verification${NC} event..."
send_reputation_event "$DID" "verification" ",\"details\":{\"method\":\"re_verification\"}" > /dev/null

sleep 1
TRUST_DATA=$(get_trust "$DID")
print_trust "AFTER RECOVERY" "$TRUST_DATA"

# Final summary
banner "Summary"

echo -e "  ${BOLD}Trust Score Journey:${NC}"
echo -e "    Start:            ${GREEN}50.00${NC} (initialized)"
echo -e "    After 10 chats:   ${GREEN}↑ organic growth${NC}"
echo -e "    After verify:     ${GREEN}↑↑ big boost${NC}"
echo -e "    After 3 failures: ${RED}↓ reliability drop${NC}"
echo -e "    After violation:  ${RED}↓↓ severe drop${NC}"
echo -e "    After recovery:   ${GREEN}↑ rebuilding${NC}"
echo ""
echo -e "  ${BOLD}Live Trust Score:${NC}"
FINAL=$(curl -s "$CHATBOT_URL/api/v1/chat/agent" | python3 -c "import sys,json; d=json.load(sys.stdin)['data']; print(f'    {d[\"did\"]}  →  Trust: {d[\"trustScore\"]}')")
echo -e "  $FINAL"
echo ""
echo -e "  ${DIM}The chatbot widget on the website shows this score in real-time.${NC}"
echo -e "  ${DIM}Open the website and click the chat bubble to see it!${NC}"
echo ""
