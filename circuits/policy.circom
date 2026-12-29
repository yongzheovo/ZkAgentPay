pragma circom 2.0.0;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";

// Private allowlist membership: leaf = dest_field, empty slots are 0.
template MerkleMembership(DEPTH) {
    signal input leaf;
    signal input path[DEPTH];
    signal input indexBits[DEPTH];
    signal output root;

    component hashers[DEPTH];
    signal levelHash[DEPTH + 1];
    signal left[DEPTH];
    signal right[DEPTH];
    levelHash[0] <== leaf;

    for (var i = 0; i < DEPTH; i++) {
        indexBits[i] * (1 - indexBits[i]) === 0;
        left[i] <== levelHash[i] + indexBits[i] * (path[i] - levelHash[i]);
        right[i] <== path[i] + indexBits[i] * (levelHash[i] - path[i]);
        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== left[i];
        hashers[i].inputs[1] <== right[i];
        levelHash[i + 1] <== hashers[i].out;
    }
    root <== levelHash[DEPTH];
}

// ZkAgentPay policy circuit.
// Public signals (order = snarkjs publicSignals order):
//   [0] amount                    payment amount in token base units (< 2^100)
//   [1] dest                      dest_field(payee), see contract.dest_field
//   [2] policyCommitment          Poseidon(3)(perTxCap, dailyCap, policySalt)
//   [3] allowlistRoot             Poseidon Merkle root of private allowlist
//   [4] spentBeforeCommitment     Poseidon(2)(spentBefore, spentNonce), must equal account state
//   [5] spentAfterCommitment      Poseidon(2)(spentAfter, spentNonce + 1), becomes new state
//   [6] sigPayloadHi              high 128 bits of the Soroban auth signature_payload
//   [7] sigPayloadLo              low  128 bits of the Soroban auth signature_payload
// Private signals:
//   perTxCap, dailyCap, policySalt, spentBefore, spentNonce, path[DEPTH], indexBits[DEPTH]
template ZkAgentPayPolicy(DEPTH) {
    signal input amount;
    signal input dest;
    signal input policyCommitment;
    signal input allowlistRoot;
    signal input spentBeforeCommitment;
    signal input spentAfterCommitment;
    signal input sigPayloadHi;
    signal input sigPayloadLo;

    signal input perTxCap;
    signal input dailyCap;
    signal input policySalt;
    signal input spentBefore;
    signal input spentNonce;
    signal input path[DEPTH];
    signal input indexBits[DEPTH];

    signal spentAfter;
    spentAfter <== spentBefore + amount;

    // Range checks: 100 bits covers all practical i128 token amounts, and
    // guarantees spentBefore + amount cannot wrap the field before checking.
    component amountBits = Num2Bits(100);
    amountBits.in <== amount;
    component perTxBits = Num2Bits(100);
    perTxBits.in <== perTxCap;
    component dailyBits = Num2Bits(100);
    dailyBits.in <== dailyCap;
    component beforeBits = Num2Bits(100);
    beforeBits.in <== spentBefore;
    component afterBits = Num2Bits(100);
    afterBits.in <== spentAfter;
    component nonceBits = Num2Bits(64);
    nonceBits.in <== spentNonce;

    // Rule 1: single payment cannot exceed the private per-transaction cap.
    component perTxOk = LessEqThan(100);
    perTxOk.in[0] <== amount;
    perTxOk.in[1] <== perTxCap;
    perTxOk.out === 1;

    // Rule 2: cumulative spend in the window cannot exceed the private daily cap.
    component dailyOk = LessEqThan(100);
    dailyOk.in[0] <== spentAfter;
    dailyOk.in[1] <== dailyCap;
    dailyOk.out === 1;

    // Rule 3: destination is in the private allowlist.
    component membership = MerkleMembership(DEPTH);
    membership.leaf <== dest;
    for (var i = 0; i < DEPTH; i++) {
        membership.path[i] <== path[i];
        membership.indexBits[i] <== indexBits[i];
    }
    membership.root === allowlistRoot;

    // Bind the complete private policy to its public commitment.
    component policyHash = Poseidon(3);
    policyHash.inputs[0] <== perTxCap;
    policyHash.inputs[1] <== dailyCap;
    policyHash.inputs[2] <== policySalt;
    policyHash.out === policyCommitment;

    // Bind the hidden cumulative spend before and after this payment.
    component beforeHash = Poseidon(2);
    beforeHash.inputs[0] <== spentBefore;
    beforeHash.inputs[1] <== spentNonce;
    beforeHash.out === spentBeforeCommitment;

    component afterHash = Poseidon(2);
    afterHash.inputs[0] <== spentAfter;
    afterHash.inputs[1] <== spentNonce + 1;
    afterHash.out === spentAfterCommitment;

    // Bind the proof to ONE Soroban authorization (anti-replay / anti-lift).
    // Range checks stop circom from optimizing these public signals away.
    component hiBits = Num2Bits(128);
    hiBits.in <== sigPayloadHi;
    component loBits = Num2Bits(128);
    loBits.in <== sigPayloadLo;
}

component main {
    public [
        amount,
        dest,
        policyCommitment,
        allowlistRoot,
        spentBeforeCommitment,
        spentAfterCommitment,
        sigPayloadHi,
        sigPayloadLo
    ]
} = ZkAgentPayPolicy(8);
