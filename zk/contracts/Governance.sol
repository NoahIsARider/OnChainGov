// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/*
    Verifiable governance, on-chain half.

    Governance accepts Groth16 ballots produced by circuits/vote.circom. It never
    learns who voted: it only sees a proof, a nullifier, a committed weight and a
    commitment. Eligibility is enforced by the Merkle root; one-ballot-per-voter
    by the spent-nullifier set. Both are cryptographic, so the tally does not have
    to trust a server that "checked the allow-list".

    Three tally semantics can be selected per election, matching the
    anti-plutocracy toolbox used in the alphalab market simulator:

      OnePersonOneVote - every eligible credential counts once (weight ignored)
      TokenWeighted    - tally += weight (the status quo of most DAOs)
      Quadratic        - tally += floor(sqrt(weight)), i.e. credits -> votes

    An optional `weightCap` clamps the effective weight of any single ballot
    (delegate cap): with `weightCap > 0` a whale cannot convert unbounded stake
    into unbounded influence.
*/
interface IGroth16Verifier {
    function verifyProof(
        uint[2] memory _pA,
        uint[2][2] memory _pB,
        uint[2] memory _pC,
        uint[4] memory _pubSignals
    ) external view returns (bool);
}

contract Governance {
    enum TallyMode {
        OnePersonOneVote,
        TokenWeighted,
        Quadratic
    }

    IGroth16Verifier public immutable verifier;
    address public immutable admin;

    uint256 public immutable electionId;
    uint256 public immutable merkleRoot;
    TallyMode public immutable mode;
    uint256 public immutable weightCap; // 0 = uncapped

    uint256 public votesFor;
    uint256 public votesAgainst;
    uint256 public ballots;
    uint256 public credits; // sum of raw weights actually spent

    bool public closed;

    mapping(uint256 => bool) public nullifierUsed;

    event BallotCast(
        uint256 indexed nullifierHash,
        uint256 commitment,
        uint256 weight,
        uint256 effectiveWeight,
        uint8 option,
        uint256 votesFor,
        uint256 votesAgainst
    );
    event ElectionClosed(uint256 votesFor, uint256 votesAgainst, uint256 ballots, uint256 credits);

    modifier onlyAdmin() {
        require(msg.sender == admin, "not admin");
        _;
    }

    constructor(
        address _verifier,
        uint256 _electionId,
        uint256 _merkleRoot,
        TallyMode _mode,
        uint256 _weightCap
    ) {
        require(_verifier != address(0), "verifier=0");
        verifier = IGroth16Verifier(_verifier);
        admin = msg.sender;
        electionId = _electionId;
        merkleRoot = _merkleRoot;
        mode = _mode;
        weightCap = _weightCap;
    }

    /// @notice Cast one anonymous ballot. `a/b/c` is the Groth16 proof.
    function castBallot(
        uint[2] memory a,
        uint[2][2] memory b,
        uint[2] memory c,
        uint256 nullifierHash,
        uint256 weight,
        uint8 option,
        uint256 commitment
    ) external {
        require(!closed, "election closed");
        require(option <= 1, "option is 0 or 1");

        // Anti-Sybil / anti-double-vote: the nullifier binds (credential, election)
        // and can only be spent once.
        require(!nullifierUsed[nullifierHash], "nullifier already used");

        uint[4] memory pubSignals = [merkleRoot, electionId, nullifierHash, commitment];
        require(verifier.verifyProof(a, b, c, pubSignals), "invalid proof");

        nullifierUsed[nullifierHash] = true;

        uint256 effective = _effectiveWeight(weight);
        ballots += 1;
        credits += weight;
        if (option == 1) {
            votesFor += effective;
        } else {
            votesAgainst += effective;
        }

        emit BallotCast(nullifierHash, commitment, weight, effective, option, votesFor, votesAgainst);
    }

    function closeElection() external onlyAdmin {
        closed = true;
        emit ElectionClosed(votesFor, votesAgainst, ballots, credits);
    }

    function result() external view returns (uint256, uint256, uint256, uint256, bool) {
        return (votesFor, votesAgainst, ballots, credits, closed);
    }

    // --- tally semantics -----------------------------------------------------

    function _effectiveWeight(uint256 weight) internal view returns (uint256) {
        if (mode == TallyMode.OnePersonOneVote) {
            return 1;
        }

        uint256 w = weight;
        if (weightCap > 0 && w > weightCap) {
            w = weightCap;
        }
        if (mode == TallyMode.Quadratic) {
            return _isqrt(w);
        }
        return w;
    }

    /// @dev Integer square root (Babylonian method). floor(sqrt(n)).
    function _isqrt(uint256 n) internal pure returns (uint256) {
        if (n == 0) return 0;
        uint256 x = n;
        uint256 y = (x + 1) / 2;
        while (y < x) {
            x = y;
            y = (x + n / x) / 2;
        }
        return x;
    }
}
