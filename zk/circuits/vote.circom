pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";

/*
    Verifiable governance ballot.

    A voter proves three things about a ballot without revealing *who* they are:

      1. eligibility  - Poseidon(secret, weight) is a leaf of the published
                        eligible-voter Merkle tree (`root`).
      2. one-ballot    - nullifier = Poseidon(secret, electionId). The contract
                        keeps the set of spent nullifiers, so the same voter
                        cannot ballot twice. This is the cryptographic anti-Sybil
                        rule: identity is enforced by the nullifier, not by a
                        trusted allow-list scan.
      3. binding       - commitment = Poseidon(option, weight, secret) commits the
                        ballot. Revealing (option, weight, secret) later lets anyone
                        re-check what was voted, while the contract only ever sees
                        the commitment at cast time.

    Public signals (declaration order):
        root, electionId, nullifierHash, commitment

    Private signals:
        secret, weight, option, pathElements[DEPTH], pathIndices[DEPTH]
*/
template GovernanceVote(nLevels) {
    // --- public ---
    signal input root;           // eligible-voter Merkle root
    signal input electionId;     // binds the nullifier to one election
    signal input nullifierHash;  // Poseidon(secret, electionId), spent once
    signal input commitment;     // Poseidon(option, weight, secret)

    // --- private ---
    signal input secret;         // voter credential (never leaves the client)
    signal input weight;         // voting power attached to the credential
    signal input option;         // 0 = against, 1 = for
    signal input pathElements[nLevels];
    signal input pathIndices[nLevels];

    // the ballot must be a binary choice
    option * (option - 1) === 0;

    // 1. leaf = Poseidon(secret, weight)
    component leaf = Poseidon(2);
    leaf.inputs[0] <== secret;
    leaf.inputs[1] <== weight;

    // 2. Merkle inclusion: walk the path, hashing current || sibling or
    //    sibling || current depending on the index bit.
    component merkle[nLevels];
    signal cur[nLevels + 1];
    cur[0] <== leaf.out;
    for (var i = 0; i < nLevels; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;
        merkle[i] = Poseidon(2);
        merkle[i].inputs[0] <== cur[i] + pathIndices[i] * (pathElements[i] - cur[i]);
        merkle[i].inputs[1] <== pathElements[i] + pathIndices[i] * (cur[i] - pathElements[i]);
        cur[i + 1] <== merkle[i].out;
    }
    cur[nLevels] === root;

    // 3. nullifier = Poseidon(secret, electionId)
    component nullifier = Poseidon(2);
    nullifier.inputs[0] <== secret;
    nullifier.inputs[1] <== electionId;
    nullifier.out === nullifierHash;

    // 4. commitment = Poseidon(option, weight, secret)
    component ballotCommitment = Poseidon(3);
    ballotCommitment.inputs[0] <== option;
    ballotCommitment.inputs[1] <== weight;
    ballotCommitment.inputs[2] <== secret;
    ballotCommitment.out === commitment;
}

component main {public [root, electionId, nullifierHash, commitment]} = GovernanceVote(10);
