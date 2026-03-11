# ============================================================================
# DAT Platform - Authorization Policies
# Open Policy Agent (OPA) Rego Policies
# ============================================================================

package dat.authorization

import future.keywords.if
import future.keywords.in
import future.keywords.contains

# ============================================================================
# Default Deny
# ============================================================================

default allow := false

# ============================================================================
# Main Authorization Rule
# ============================================================================

allow if {
    agent_verified
    binding_valid
    action_permitted
    within_spending_limits
    risk_acceptable
    trust_acceptable
    escrow_sufficient
    tee_attested
}

# ============================================================================
# Agent Verification
# ============================================================================

agent_verified if {
    input.agent.verification.verificationStatus == "verified"
}

agent_verified if {
    # Allow pending agents for low-risk actions only
    input.agent.verification.verificationStatus == "pending"
    input.action.type in ["message", "data_access"]
    action_risk_level == "low"
}

# ============================================================================
# Binding Validation
# ============================================================================

binding_valid if {
    input.context.bindingId != ""
}

binding_valid if {
    # Allow if no binding required for public actions
    input.action.type == "message"
    not requires_binding
}

requires_binding if {
    input.action.type in ["transaction", "tool_call"]
}

# ============================================================================
# Action Permission
# ============================================================================

action_permitted if {
    # Check if action is in scopes
    input.context.scopes != null
    action_in_scope
}

action_permitted if {
    # Allow if no scope restrictions
    input.context.scopes == null
}

action_in_scope if {
    input.action.name in input.context.scopes
}

action_in_scope if {
    "*" in input.context.scopes
}

# ============================================================================
# Spending Limits
# ============================================================================

within_spending_limits if {
    # No spending limits to check
    input.context.spendingLimits == null
}

within_spending_limits if {
    # Not a transaction
    input.action.type != "transaction"
}

within_spending_limits if {
    # Transaction within limits
    input.action.type == "transaction"
    input.context.spendingLimits != null
    current_spend := object.get(input.context.spendingLimits, "currentSpend", 0)
    max_amount := input.context.spendingLimits.maxAmount
    action_amount := object.get(input.action, "amount", 0)
    current_spend + action_amount <= max_amount
}

# ============================================================================
# Risk Assessment
# ============================================================================

risk_acceptable if {
    # No risk score provided
    input.context.riskScore == null
}

risk_acceptable if {
    # Risk score below threshold
    input.context.riskScore != null
    input.context.riskScore < 0.7
}

# ============================================================================
# Trust Score Threshold
# ============================================================================

trust_acceptable if {
    # Trust score above minimum threshold (30 = red zone)
    input.agent.verification.trustScore >= 30
}

trust_acceptable if {
    # No trust score provided — allow (backwards compatibility)
    not input.agent.verification.trustScore
}

# ============================================================================
# Action Risk Level
# ============================================================================

action_risk_level := level if {
    input.agent.verification.capabilities != null
    some action in input.agent.verification.capabilities.actions
    action.name == input.action.name
    level := action.riskLevel
}

action_risk_level := "medium" if {
    input.agent.verification.capabilities == null
}

# ============================================================================
# Step-Up Authentication Required
# ============================================================================

requires_step_up if {
    # High-value transaction
    input.action.type == "transaction"
    input.action.amount > 100
}

requires_step_up if {
    # High risk score
    input.context.riskScore != null
    input.context.riskScore > 0.5
}

requires_step_up if {
    # Critical action
    action_risk_level == "critical"
}

# ============================================================================
# Denial Reasons
# ============================================================================

denial_reasons contains "Agent not verified" if {
    not agent_verified
}

denial_reasons contains "Invalid or missing binding" if {
    not binding_valid
}

denial_reasons contains "Action not permitted" if {
    not action_permitted
}

denial_reasons contains "Spending limit exceeded" if {
    not within_spending_limits
}

denial_reasons contains "Risk score too high" if {
    not risk_acceptable
}

denial_reasons contains "Agent trust score below acceptable threshold" if {
    not trust_acceptable
}

# ============================================================================
# Audit Information
# ============================================================================

audit := {
    "decision": allow,
    "timestamp": input.timestamp,
    "agent_did": input.agent.did,
    "action": input.action.name,
    "risk_level": action_risk_level,
    "requires_step_up": requires_step_up,
    "denial_reasons": denial_reasons,
}
