# DAT ZK Circuits

## Circuit Definitions

| Circuit | Purpose | Private Inputs | Public Inputs |
|---------|---------|----------------|---------------|
| `binding_proof` | Prove valid human binding without revealing identity | humanDid, bindingId, bindingSecret, bindingExpiresAt | agentDid, currentTimestamp |
| `trust_threshold` | Prove trust score exceeds threshold | actualTrustScore, agentDid, scoreNonce, scoreSignature | threshold, currentTimestamp |
| `spending_limit` | Prove spending authorization | actualSpendingLimit, bindingId, limitSignature | claimedMinimumLimit, agentDid |
| `org_membership` | Prove membership via Merkle proof | agentDid, pathElements[10], pathIndices[10] | orgDid, membershipRoot |

## Compilation Requirements

1. **Circom Compiler** (v2.1.6+): `curl -Ls https://github.com/iden3/circom/releases/latest/download/circom-macos-amd64 -o circom && chmod +x circom`
2. **SnarkJS**: `npm install -g snarkjs`
3. **Powers of Tau**: Download `pot12_final.ptau` from Hermez ceremony

## Compilation Steps

```bash
# For each circuit (e.g., binding_proof):
cd circuits/binding_proof

# 1. Compile circuit
circom circuit.circom --r1cs --wasm --sym -o build/

# 2. Generate zkey (Groth16 trusted setup)
snarkjs groth16 setup build/circuit.r1cs ../../trusted_setup/pot12_final.ptau build/circuit_0000.zkey

# 3. Contribute to ceremony
snarkjs zkey contribute build/circuit_0000.zkey build/circuit_final.zkey --name="DAT Phase 4" -v

# 4. Export verification key
snarkjs zkey export verificationkey build/circuit_final.zkey build/verification_key.json

# 5. Register circuit in ZK service
curl -X POST http://localhost:3011/api/v1/zk/setup/contribute -H "Content-Type: application/json" -d '{
  "circuitId": "binding_proof",
  "circuitName": "Binding Proof",
  "circuitVersion": "1.0.0"
}'
```

## Note

The ZK service loads circuits from the database (VerificationKey table), not directly from the filesystem. Circuit artifacts (WASM, zkey) are stored in MinIO and referenced by path in the database.
