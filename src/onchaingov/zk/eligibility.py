"""Eligible-voter sets for verifiable (zero-knowledge) governance ballots.

The ZK pipeline under ``zk/`` needs one thing from the research toolchain: an
eligible set it can turn into a Poseidon Merkle tree, i.e. a list of
``(id, weight)`` pairs plus the election they belong to. This module derives that
set from the panels OnChainGov already builds, so a verifiable-ballot experiment
reuses the same units and voting weights as the observational analysis instead of
inventing a parallel universe of identities.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from onchaingov.indicators import effective_share_count, gini, herfindahl, top_share

SCHEMA = "onchaingov.zk.eligibility/1"

AGGREGATIONS = ("sum", "max", "mean", "first", "last")


@dataclass(frozen=True)
class EligibilitySet:
    """An eligible-voter set ready to be hashed into a Merkle tree."""

    election_id: str
    unit: str
    weight: str
    members: Sequence[Mapping[str, Any]]
    min_weight: float = 0.0
    weight_scale: float = 1.0
    aggregate: str = "sum"
    concentration: Mapping[str, float] = field(default_factory=dict)

    @property
    def total_weight(self) -> int:
        return sum(int(m["weight"]) for m in self.members)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema": SCHEMA,
            "election_id": self.election_id,
            "unit": self.unit,
            "weight": self.weight,
            "n_members": len(self.members),
            "total_weight": self.total_weight,
            "weight_scale": self.weight_scale,
            "aggregate": self.aggregate,
            "concentration": dict(self.concentration),
            "members": [dict(m) for m in self.members],
        }


def _as_records(frame: Any) -> list[dict[str, Any]]:
    """Accept a polars frame, a pandas frame, or an iterable of mappings."""
    if frame is None:
        raise ValueError("frame is None")
    if hasattr(frame, "to_dicts"):  # polars
        return list(frame.to_dicts())
    if hasattr(frame, "to_dict"):  # pandas
        return list(frame.to_dict("records"))
    records = [dict(r) for r in frame]
    if not records:
        raise ValueError("empty frame")
    return records


def _pick(record: Mapping[str, Any], column: str, available: Sequence[str]) -> Any:
    if column not in record:
        raise KeyError(f"column {column!r} not found (available: {', '.join(sorted(available))})")
    return record[column]


def _aggregate(values: list[float], how: str) -> float:
    if how == "sum":
        return float(sum(values))
    if how == "max":
        return float(max(values))
    if how == "mean":
        return float(sum(values) / len(values))
    if how == "first":
        return float(values[0])
    if how == "last":
        return float(values[-1])
    raise ValueError(f"unknown aggregation {how!r}; expected one of {', '.join(AGGREGATIONS)}")


def build_eligibility(
    frame: Any,
    *,
    election_id: str,
    unit: str = "unit_id",
    weight: str | None = None,
    min_weight: float = 0.0,
    weight_scale: float = 1.0,
    aggregate: str = "sum",
) -> EligibilitySet:
    """Derive an eligible set from a panel-style frame.

    ``unit`` is the voter identity column, ``weight`` the column holding voting
    power (omit it for an unweighted, one-person-one-vote eligible set). Rows that
    repeat a unit are combined with ``aggregate`` before the threshold is applied,
    because panels are long: one row per unit and period.
    """
    if aggregate not in AGGREGATIONS:
        raise ValueError(f"unknown aggregation {aggregate!r}; expected one of {', '.join(AGGREGATIONS)}")
    if weight_scale <= 0:
        raise ValueError("weight_scale must be positive")

    records = _as_records(frame)
    if not records:
        raise ValueError("empty frame")
    available = sorted({k for r in records for k in r})

    grouped: dict[str, list[float]] = {}
    for record in records:
        unit_id = str(_pick(record, unit, available))
        raw = 1.0 if weight is None else _pick(record, weight, available)
        try:
            value = float(raw)
        except (TypeError, ValueError) as exc:  # pragma: no cover - defensive
            raise ValueError(f"non-numeric weight {raw!r} for unit {unit_id!r}") from exc
        if value != value:  # NaN
            continue
        grouped.setdefault(unit_id, []).append(value)

    members: list[dict[str, Any]] = []
    for unit_id in sorted(grouped):
        value = _aggregate(grouped[unit_id], aggregate) * weight_scale
        credits = int(round(value))
        if credits < int(min_weight):
            continue
        members.append({"id": unit_id, "weight": credits})

    if not members:
        raise ValueError("no members left after filtering; lower min_weight")

    shares = [float(m["weight"]) for m in members]
    concentration = {
        "gini": gini(shares),
        "herfindahl": herfindahl(shares),
        "top_share": top_share(shares, q=0.1),
        "effective_share_count": effective_share_count(shares),
    }

    return EligibilitySet(
        election_id=election_id,
        unit=unit,
        weight=weight or "one_person_one_vote",
        members=members,
        min_weight=min_weight,
        weight_scale=weight_scale,
        aggregate=aggregate,
        concentration=concentration,
    )


def write_eligibility(eligibility: EligibilitySet, path: str | Path) -> Path:
    """Write an eligible set as JSON for ``zk/scripts/build_registry.js``."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(eligibility.to_dict(), indent=2) + "\n", encoding="utf-8")
    return out
