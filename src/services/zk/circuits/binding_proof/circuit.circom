pragma circom 2.1.6;

include "../../node_modules/circomlib/circuits/poseidon.circom";
include "../../node_modules/circomlib/circuits/comparators.circom";

// ============================================================================
// Binding Proof Circuit
// Proves an agent has a valid, unexpired human binding without revealing
// the human's identity or binding details.
// ============================================================================

template BindingProof() {
    // Private inputs (known only to prover)
    signal input humanDid;           // The human's DID (hashed to field element)
    signal input bindingId;          // The binding ID (hashed to field element)
    signal input bindingSecret;      // Secret from the binding ceremony
    signal input bindingExpiresAt;   // Expiry timestamp (unix seconds)

    // Public inputs (visible to verifier)
    signal input agentDid;           // The agent making the claim
    signal input currentTimestamp;   // Current time for expiry check
    signal output commitment;        // Poseidon hash commitment

    // 1. Compute Poseidon hash commitment
    //    commitment = Poseidon(humanDid, bindingId, bindingSecret, agentDid)
    component hasher = Poseidon(4);
    hasher.inputs[0] <== humanDid;
    hasher.inputs[1] <== bindingId;
    hasher.inputs[2] <== bindingSecret;
    hasher.inputs[3] <== agentDid;
    commitment <== hasher.out;

    // 2. Verify binding has not expired
    //    currentTimestamp < bindingExpiresAt
    component expCheck = LessThan(64);
    expCheck.in[0] <== currentTimestamp;
    expCheck.in[1] <== bindingExpiresAt;
    expCheck.out === 1;
}

component main {public [agentDid, currentTimestamp]} = BindingProof();
