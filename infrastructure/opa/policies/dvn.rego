# ============================================================================
# DAT Platform - DVN, ZK, TEE, Escrow Authorization Policies
# Additive rules for Phase 4 systems
# ============================================================================

package dat.authorization

import future.keywords.if
import future.keywords.in

# ============================================================================
# Feature Flags (default to disabled — existing flows unaffected)
# ============================================================================

default dvn_enabled := false
default zk_enabled := false
default tee_enabled := false
default escrow_enabled := false

dvn_enabled if {
    input.config.enableDVN == true
}

zk_enabled if {
    input.config.enableZK == true
}

tee_enabled if {
    input.config.enableTEE == true
}

escrow_enabled if {
    input.config.enableEscrow == true
}

# ============================================================================
# DVN-Verified Agent (additive to existing agent_verified)
# ============================================================================

# Agent verified via DVN consensus
agent_verified if {
    dvn_enabled
    input.agent.verification.verifiedBy != null
    startswith(input.agent.verification.verifiedBy, "dvn:")
}

# ============================================================================
# ZK Proof Acceptance (additive to existing binding_valid)
# ============================================================================

# Binding valid via ZK proof (privacy-preserving)
binding_valid if {
    zk_enabled
    input.context.zkBindingProof != null
    input.context.zkBindingProof.verified == true
}

# Agent verified via ZK trust threshold proof
agent_verified if {
    zk_enabled
    input.context.zkTrustProof != null
    input.context.zkTrustProof.verified == true
    zk_threshold_met
}

zk_threshold_met if {
    input.context.zkTrustProof.publicSignals != null
    count(input.context.zkTrustProof.publicSignals) > 0
}

# ============================================================================
# Escrow Sufficiency
# ============================================================================

# Default: escrow check passes when not required or feature disabled
default escrow_sufficient := true

# Override: require escrow for high-risk transactions when enabled
escrow_sufficient := false if {
    escrow_enabled
    requires_escrow
    not has_sufficient_escrow
}

requires_escrow if {
    escrow_enabled
    input.action.type == "transaction"
    input.action.amount > 500
}

requires_escrow if {
    escrow_enabled
    action_risk_level in ["high", "critical"]
}

has_sufficient_escrow if {
    input.context.escrowCheck != null
    input.context.escrowCheck.sufficient == true
}

# ============================================================================
# TEE Attestation
# ============================================================================

# Default: TEE check passes when not required or feature disabled
default tee_attested := true

# Override: require TEE for sensitive actions when enabled
tee_attested := false if {
    tee_enabled
    requires_tee_attestation
    not has_valid_tee_attestation
}

requires_tee_attestation if {
    tee_enabled
    input.action.name in [
        "process_pii",
        "handle_financial_data",
        "access_medical_records",
        "execute_smart_contract",
        "sign_transaction",
        "decrypt_sensitive_data",
    ]
}

requires_tee_attestation if {
    tee_enabled
    input.action.metadata != null
    input.action.metadata.requiresTEE == true
}

has_valid_tee_attestation if {
    input.agent.teeAttestation != null
    input.agent.teeAttestation.status == "valid"
}

# ============================================================================
# Extended Denial Reasons
# ============================================================================

denial_reasons contains "Insufficient escrow bond" if {
    escrow_enabled
    requires_escrow
    not has_sufficient_escrow
}

denial_reasons contains "TEE attestation required but missing or invalid" if {
    tee_enabled
    requires_tee_attestation
    not has_valid_tee_attestation
}

denial_reasons contains "ZK proof verification failed" if {
    zk_enabled
    input.context.zkBindingProof != null
    input.context.zkBindingProof.verified == false
}

# ============================================================================
# Extended Audit Information
# ============================================================================

phase4_audit := {
    "dvn_enabled": dvn_enabled,
    "zk_enabled": zk_enabled,
    "tee_enabled": tee_enabled,
    "escrow_enabled": escrow_enabled,
    "escrow_sufficient": escrow_sufficient,
    "tee_attested": tee_attested,
    "requires_escrow": requires_escrow,
    "requires_tee": requires_tee_attestation,
}
