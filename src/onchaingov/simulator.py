"""Fixed-ballot counterfactuals for closed Snapshot single-choice proposals."""

from __future__ import annotations

import json
from collections import defaultdict
from math import fsum, isclose, isfinite, sqrt

import polars as pl

from onchaingov.indicators.concentration import herfindahl

OUTCOME_COLUMNS = (
    "proposal_id", "mechanism", "cap", "ballots", "winner_index", "winner_label",
    "changed_outcome", "weight_hhi", "group_voters", "group_weight_share",
    "group_changes_outcome", "choice_totals",
)
MECHANISMS = ("token_weighted", "one_address_one_vote", "quadratic", "capped_weight")


def _payload(value):
    record = json.loads(value) if isinstance(value, str) else value
    if not isinstance(record, dict):
        raise ValueError("Snapshot event payload must be an object")  # noqa: TRY004
    return record


def _winner(totals):
    largest = max(totals)
    winners = [index for index, score in enumerate(totals, 1)
               if isclose(score, largest, rel_tol=1e-12)]
    return winners[0] if largest > 0 and len(winners) == 1 else None


def simulate_snapshot(events: pl.DataFrame, *, cap: float, group: set[str] | None = None,
                      start: float | None = None, end: float | None = None, min_ballots: int = 1):
    """Return mechanism scores and a proposal audit from normalized Snapshot events."""
    if not isfinite(cap) or cap <= 0:
        raise ValueError("cap must be finite and positive")
    required = {"source", "event_type", "entity_id", "entity_address", "timestamp", "payload"}
    if missing := required - set(events.columns):
        raise ValueError(f"Snapshot Parquet is missing columns: {', '.join(sorted(missing))}")
    group = {address.strip().lower() for address in group or set() if address.strip()}
    proposals = {}
    votes = defaultdict(dict)
    selected = events.filter(pl.col("source") == "snapshot").sort(
        ["timestamp", "entity_id"], nulls_last=False
    )
    for row in selected.iter_rows(named=True):
        kind = row["event_type"]
        if kind not in {"proposal", "vote"}:
            continue
        payload = _payload(row["payload"])
        if kind == "proposal":
            proposals[row["entity_id"]] = payload
        else:
            proposal_id = payload.get("proposal_id")
            address = (row["entity_address"] or "").strip().lower()
            if not proposal_id or not address:
                raise ValueError("Snapshot vote has no proposal ID or voter address")
            votes[proposal_id][address] = payload

    if not proposals:
        raise ValueError("no Snapshot proposals in input")

    results, audit = [], []
    for proposal_id, proposal in sorted(proposals.items()):
        ballots = votes.get(proposal_id, {})
        choices = proposal.get("choices")
        reason = None
        closed_at = proposal.get("end")
        if (start is not None or end is not None) and type(closed_at) not in (int, float):
            reason = "missing_close_time"
        elif (start is not None and closed_at < start) or (end is not None and closed_at >= end):
            reason = "outside_window"
        elif proposal.get("state") != "closed":
            reason = "not_closed"
        elif proposal.get("type") not in {"single-choice", "basic"}:
            reason = "unsupported_ballot_type"
        elif not isinstance(choices, list) or len(choices) < 2:
            reason = "invalid_choices"
        elif not ballots:
            reason = "no_ballots"
        elif type(proposal.get("votes")) is not int or proposal["votes"] != len(ballots):
            reason = "ballot_count_mismatch"

        elif len(ballots) < min_ballots:
            reason = "below_minimum_ballots"

        validated = []
        if reason is None:
            for address, vote in sorted(ballots.items()):
                choice, weight = vote.get("choice"), vote.get("vp")
                if (type(choice) is not int or not 1 <= choice <= len(choices)
                        or type(weight) not in (int, float) or not isfinite(weight) or weight < 0):
                    reason = "invalid_ballot"
                    break
                validated.append((address, choice, weight))

        audit.append({
            "proposal_id": proposal_id,
            "ballot_type": proposal.get("type"),
            "observed_ballots": len(ballots),
            "status": reason or "simulated",
        })
        if reason is not None:
            continue

        baseline = None
        for mechanism, weight_for in zip(MECHANISMS, (float, lambda _: 1.0, sqrt,
                                                      lambda weight: min(weight, cap))):
            by_choice = [[] for _ in choices]
            weights = []
            group_weights = []
            outside_group = [[] for _ in choices]
            for address, choice, original in validated:
                weight = weight_for(original)
                weights.append(weight)
                by_choice[choice - 1].append(weight)
                if address in group:
                    group_weights.append(weight)
                else:
                    outside_group[choice - 1].append(weight)
            totals = [fsum(items) for items in by_choice]
            total = fsum(totals)
            winner = _winner(totals)
            if mechanism == MECHANISMS[0]:
                baseline = winner
            results.append({
                "proposal_id": proposal_id,
                "mechanism": mechanism,
                "cap": cap if mechanism == "capped_weight" else None,
                "ballots": len(validated),
                "winner_index": winner,
                "winner_label": choices[winner - 1] if winner else None,
                "changed_outcome": winner != baseline,
                "weight_hhi": herfindahl(weights) if total else None,
                "group_voters": len(group_weights) if group else None,
                "group_weight_share": fsum(group_weights) / total if group and total else None,
                "group_changes_outcome": (
                    _winner([fsum(items) for items in outside_group]) != winner if group else None
                ),
                "choice_totals": json.dumps(totals),
            })

    for proposal_id in sorted(votes.keys() - proposals.keys()):
        audit.append({
            "proposal_id": proposal_id, "ballot_type": None,
            "observed_ballots": len(votes[proposal_id]), "status": "missing_proposal",
        })
    summary = []
    for mechanism in MECHANISMS:
        rows = [row for row in results if row["mechanism"] == mechanism]
        flips = sum(row["changed_outcome"] for row in rows)
        summary.append({
            "mechanism": mechanism,
            "proposals": len(rows),
            "outcome_changes": flips,
            "flip_rate": flips / len(rows) if rows else None,
        })
    return results, summary, audit
