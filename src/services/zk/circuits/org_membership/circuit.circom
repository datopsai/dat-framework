pragma circom 2.1.6;

include "../../node_modules/circomlib/circuits/poseidon.circom";
include "../../node_modules/circomlib/circuits/comparators.circom";

// ============================================================================
// Organization Membership Circuit
// Proves an agent belongs to a specific organization without revealing
// the agent's full identity. Uses Merkle tree inclusion proof.
// ============================================================================

template OrgMembership(levels) {
    // Private inputs
    signal input agentDid;               // Agent's DID (hashed to field element)
    signal input pathElements[levels];   // Merkle proof path elements
    signal input pathIndices[levels];    // Merkle proof path indices (0 = left, 1 = right)

    // Public inputs
    signal input orgDid;                 // Organization DID
    signal input membershipRoot;         // Merkle root of the membership tree
    signal output nullifier;             // Prevents double-use

    // 1. Compute leaf from agentDid
    component leafHasher = Poseidon(2);
    leafHasher.inputs[0] <== agentDid;
    leafHasher.inputs[1] <== orgDid;

    // 2. Walk up the Merkle tree
    component hashers[levels];
    signal intermediateHashes[levels + 1];
    signal left[levels];
    signal right[levels];
    intermediateHashes[0] <== leafHasher.out;

    for (var i = 0; i < levels; i++) {
        hashers[i] = Poseidon(2);

        // If pathIndices[i] == 0, hash(intermediate, pathElement)
        // If pathIndices[i] == 1, hash(pathElement, intermediate)
        left[i] <== intermediateHashes[i] + pathIndices[i] * (pathElements[i] - intermediateHashes[i]);
        right[i] <== pathElements[i] + pathIndices[i] * (intermediateHashes[i] - pathElements[i]);

        hashers[i].inputs[0] <== left[i];
        hashers[i].inputs[1] <== right[i];
        intermediateHashes[i + 1] <== hashers[i].out;
    }

    // 3. Verify computed root matches public root
    intermediateHashes[levels] === membershipRoot;

    // 4. Compute nullifier to prevent double-use
    component nullifierHasher = Poseidon(2);
    nullifierHasher.inputs[0] <== agentDid;
    nullifierHasher.inputs[1] <== membershipRoot;
    nullifier <== nullifierHasher.out;
}

// 10-level Merkle tree supports up to 1024 org members
component main {public [orgDid, membershipRoot]} = OrgMembership(10);
