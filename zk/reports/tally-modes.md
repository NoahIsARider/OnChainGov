# Verifiable governance — tally modes

Election `onchaingov-demo-1` · 80 eligible holders · 80 ballots proved · Merkle depth 10

## Outcome by tally rule

| tally rule | for | against | outcome | Gini of voting power | Nakamoto | top-1 share |
| --- | --- | --- | --- | --- | --- | --- |
| one-person-one-vote | 5 | 75 | **against** | 0.000 | 41 | 1.3% |
| token-weighted | 1200000 | 33000 | **for** | 0.967 | 1 | 81.1% |
| quadratic | 1892 | 1080 | **for** | 0.727 | 4 | 33.6% |
| quadratic + weight cap 10,000 | 500 | 1080 | **against** | 0.517 | 12 | 6.3% |

## Integrity checks

- ballot commitments revealed and re-verified with Poseidon: 80/80
- one-person-one-vote: replay rejected: Error: nullifier already used, mutated proof rejected: Error: invalid proof, option=2 rejected: Error: option is 0 or 1, election closed
- token-weighted: replay rejected: Error: nullifier already used, mutated proof rejected: Error: invalid proof, option=2 rejected: Error: option is 0 or 1, election closed
- quadratic: replay rejected: Error: nullifier already used, mutated proof rejected: Error: invalid proof, option=2 rejected: Error: option is 0 or 1, election closed
- quadratic + weight cap 10,000: replay rejected: Error: nullifier already used, mutated proof rejected: Error: invalid proof, option=2 rejected: Error: option is 0 or 1, election closed

## Reading

Eligibility and one-person-one-vote are enforced by the SNARK and the
spent-nullifier set, not by a trusted server: the contract cannot tell who
voted, only that an eligible credential voted once. The tally rule is a
separate, explicit choice — and the table shows why the choice matters when
stake is concentrated.
