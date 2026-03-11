pragma circom 2.1.6;

include "../../node_modules/circomlib/circuits/poseidon.circom";
include "../../node_modules/circomlib/circuits/comparators.circom";

// ============================================================================
// Trust Threshold Circuit
// Proves an agent's trust score exceeds a threshold without revealing
// the actual score. The score is signed by the Reputation service.
// ============================================================================

template TrustThreshold() {
    // Private inputs
    signal input actualTrustScore;     // The real trust score (0-10000, representing 0.00-100.00)
    signal input agentDid;             // Agent's DID (hashed to field element)
    signal input scoreNonce;           // Nonce from reputation service
    signal input scoreSignature;       // Signature hash from reputation service

    // Public inputs
    signal input threshold;            // Minimum trust score required (same scale)
    signal input currentTimestamp;     // Current time
    signal output commitment;          // Hash commitment for verification

    // 1. Prove actualTrustScore >= threshold
    component geCheck = GreaterEqThan(64);
    geCheck.in[0] <== actualTrustScore;
    geCheck.in[1] <== threshold;
    geCheck.out === 1;

    // 2. Compute commitment to bind private data
    component hasher = Poseidon(4);
    hasher.inputs[0] <== actualTrustScore;
    hasher.inputs[1] <== agentDid;
    hasher.inputs[2] <== scoreNonce;
    hasher.inputs[3] <== scoreSignature;
    commitment <== hasher.out;
}

component main {public [threshold, currentTimestamp]} = TrustThreshold();
