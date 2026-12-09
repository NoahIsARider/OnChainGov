import csv
import json

import polars as pl
import pytest

from onchaingov.cli import main
from onchaingov.simulator import simulate_snapshot


def event(kind, identifier, payload, address=None, timestamp=0):
    return {
        "source": "snapshot", "event_type": kind, "entity_id": identifier,
        "entity_address": address, "timestamp": timestamp, "payload": json.dumps(payload),
    }


def test_simulate_snapshot_replays_paired_ballots_and_audits_skipped_proposals():
    proposal = {"type": "basic", "state": "closed", "choices": ["For", "Against"], "votes": 3}
    raw = pl.DataFrame([
        event("proposal", "p1", proposal),
        event("proposal", "p2", {**proposal, "type": "copeland"}),
        event("proposal", "p3", proposal),
        event("vote", "v1", {"proposal_id": "p1", "choice": 1, "vp": 100}, "0xA", 10),
        event("vote", "old", {"proposal_id": "p1", "choice": 2, "vp": 999}, "0xa", 9),
        event("vote", "v2", {"proposal_id": "p1", "choice": 2, "vp": 4}, "0xB"),
        event("vote", "v3", {"proposal_id": "p1", "choice": 2, "vp": 4}, "0xC"),
        event("vote", "v4", {"proposal_id": "p3", "choice": 1, "vp": 1}, "0xA"),
    ])

    outcomes, summary, audit = simulate_snapshot(raw, cap=8, group={"0xA"})
    assert [row["winner_index"] for row in outcomes] == [1, 2, 1, None]
    assert outcomes[1]["weight_hhi"] == pytest.approx(1 / 3)
    assert outcomes[0]["group_weight_share"] == pytest.approx(100 / 108)
    assert outcomes[0]["group_changes_outcome"] is True
    assert outcomes[1]["group_changes_outcome"] is False
    assert [row["flip_rate"] for row in summary] == [0, 1, 0, 1]
    assert [row["status"] for row in audit] == [
        "simulated", "unsupported_ballot_type", "ballot_count_mismatch",
    ]


def test_simulator_cli_exports_historical_results_and_rejects_invalid_cap(tmp_path):
    args = ["simulate-votes", "--input", "data/raw/snapshot_ens.eth.parquet", "--out", str(tmp_path)]
    assert main([*args, "--cap", "nan"]) == 1
    assert main([*args, "--cap", "10000"]) == 0
    with (tmp_path / "summary.csv").open(newline="") as output:
        rows = list(csv.DictReader(output))
    assert len(rows) == 4
    assert all(row["proposals"] == "3" for row in rows)
    with (tmp_path / "outcomes.csv").open(newline="") as output:
        assert len(list(csv.DictReader(output))) == 12
