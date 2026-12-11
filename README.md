# OnChainGov

Open-source, end-to-end research toolchain for DAO/Web3 governance — from raw governance data to research-ready panel data and causal inference (DID / PSM-DID) with one-click export.

<img width="1536" height="1024" alt="ChatGPT Image Aug 16, 2026, 06_53_01 PM" src="https://github.com/user-attachments/assets/24240310-0c75-46d7-ba02-058767e6a36c" />


## Features

- **Multi-source collection**: Snapshot / Tally GraphQL, EVM RPC, Steemit
- **Research-grade indicator library**: governance participation, voting-power concentration, and four-dimensional token incentives (creation / curation / novelty / ownership share)
- **Causal inference templates**: DID, PSM-DID, placebo tests (in-time / in-space), event study
- **Panel data export**: Parquet / CSV + paper-quality charts
- **Reproduction library**: JOM 2025 Steemit study reproduction (v2)
- **Verifiable governance** (`zk/`): anonymous Groth16 ballots with anti-Sybil nullifiers, an on-chain verifier, and one-person-one-vote / token-weighted / quadratic tally modes



## Installation

```bash
pip install -e ".[dev]"
```

## Quick Start

```bash
# Collect Snapshot data
onchaingov collect snapshot --space <space> --since 2024-01-01 --out data/raw

# Compute indicators
onchaingov indicators --data-dir data/raw --out data/indicators

# Validate and estimate DID on the bundled reproduction panel
onchaingov did --panel data/reproductions/jom2025/synthetic_panel.parquet --outcome creation --check-panel
onchaingov did --panel data/reproductions/jom2025/synthetic_panel.parquet --outcome creation

# Export an eligible-voter set for zero-knowledge ballots
onchaingov zk eligibility --panel data/panels/panel.parquet \
  --unit unit_id --weight voting_power --election-id ens-2026-q3 \
  --out zk/build/eligible.json
```

## Verifiable governance

Everything above measures governance after the fact. [`zk/`](zk/README.md) is the
write side: it turns an eligible-voter set into anonymous Groth16 ballots
(circom + snarkjs), deploys an on-chain verifier, and enforces one-person-one-vote
with a spent-nullifier set rather than a trusted allow-list. The tally rule is a
separate, explicit choice — one-person-one-vote, token-weighted, or quadratic,
optionally with a delegate cap — which is what makes the concentration numbers in
the panel data actionable rather than merely descriptive.

```bash
cd zk && npm install && npm run pipeline
```

On a synthetic plutocratic holder set (one whale holding 81% of credits) the
rules produce different governments: `against` under one-person-one-vote, `for`
under token weighting, `for` under quadratic weighting, and back to `against`
once a delegate cap is applied. See [`reports/tally-modes.md`](zk/reports/tally-modes.md).

## Documentation

- [INDEX.md](docs/INDEX.md) — project overview
- [ARCHITECTURE.md](docs/ARCHITECTURE.md) — architecture design
- [INTERFACES.md](docs/INTERFACES.md) — interface definitions
- [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) — developer guide

## License

MIT

### Replay Snapshot votes under alternative rules

```bash
onchaingov simulate-votes --input data/raw/snapshot_ens.eth.parquet \
  --cap 10000 --out /tmp/ens-counterfactuals
```

The simulator holds ballots fixed and compares recorded voting power, one
address per vote, square-root weighting (a quadratic-cost proxy), and
recorded voting power capped per address. The cap applies to the observed
weight, which may already include delegation. The one-address rule uses
addresses as the observable unit.

- `outcomes.csv` gives choice totals, the plurality winner, voting-weight
  HHI, and the outcome change relative to recorded voting power.
- `summary.csv` gives the share of proposals whose outcome changes under each
  rule. A transition into or out of a tie counts as a change.
- `proposals.csv` records coverage and exclusions. The simulator uses closed
  basic or single-choice proposals with complete ballots. Repeat votes use
  the latest record by timestamp, with event ID breaking timestamp ties.

Pass `--group addresses.txt` with one address per line to calculate the
group's share of voting weight and whether removing its ballots changes the
outcome. This replay estimates plurality under fixed participation and
choices. Quorum, strategic responses, and changes in turnout are outside
the model.

Run `onchaingov governance-study data/ens-study.json --out /tmp/ens-study`
to compare date windows, minimum turnout and weight caps. Windows select
proposals by UTC closing date (inclusive start, exclusive end).
`manifest.json` records the configuration and Parquet SHA-256.
`proposals.csv` records coverage and exclusions for each condition.
