pragma circom 2.1.6;

include "../../node_modules/circomlib/circuits/poseidon.circom";
include "../../node_modules/circomlib/circuits/comparators.circom";

// ============================================================================
// Spending Limit Circuit
// Proves an agent is authorized to spend up to a certain amount without
// revealing the actual authorized limit.
// ============================================================================

template SpendingLimit() {
    // Private inputs
    signal input actualSpendingLimit;   // Real authorized limit (in cents)
    signal input bindingId;             // The binding that grants this authority
    signal input limitSignature;        // Signature from binding authority

    // Public inputs
    signal input claimedMinimumLimit;   // "I can spend at least this much"
    signal input agentDid;              // The agent making the claim
    signal output commitment;           // Hash commitment

    // 1. Prove actualSpendingLimit >= claimedMinimumLimit
    component geCheck = GreaterEqThan(64);
    geCheck.in[0] <== actualSpendingLimit;
    geCheck.in[1] <== claimedMinimumLimit;
    geCheck.out === 1;

    // 2. Compute commitment
    component hasher = Poseidon(4);
    hasher.inputs[0] <== actualSpendingLimit;
    hasher.inputs[1] <== bindingId;
    hasher.inputs[2] <== limitSignature;
    hasher.inputs[3] <== agentDid;
    commitment <== hasher.out;
}

component main {public [claimedMinimumLimit, agentDid]} = SpendingLimit();
