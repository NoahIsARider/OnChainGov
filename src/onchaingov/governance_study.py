"""Reproducible sensitivity studies over fixed historical Snapshot ballots."""
from __future__ import annotations

import csv
import hashlib
import json
from datetime import date, datetime, time, timezone
from io import BytesIO
from itertools import product
from math import isfinite
from pathlib import Path

import polars as pl

from onchaingov.simulator import OUTCOME_COLUMNS, simulate_snapshot


def _utc(value):
    return datetime.combine(date.fromisoformat(value), time.min, timezone.utc).timestamp()


def run_study(config_path: Path, output: Path) -> None:
    config = json.loads(config_path.read_bytes())
    if not isinstance(config, dict) or not isinstance(config.get("input"), str):
        raise ValueError("study configuration must supply an input path")
    caps = config.get("caps")
    thresholds = config.get("min_ballots", [1])
    windows = config.get("windows")
    if not isinstance(caps, list) or not caps or not all(
        type(cap) in (int, float) and isfinite(cap) and cap > 0 for cap in caps
    ):
        raise ValueError("caps must be a nonempty list of finite positive numbers")
    if not isinstance(thresholds, list) or not thresholds or not all(
        type(n) is int and n > 0 for n in thresholds
    ):
        raise ValueError("min_ballots must be a nonempty list of positive integers")
    if not isinstance(windows, list) or not windows:
        raise ValueError("at least one window is required")
    if len(set(caps)) != len(caps) or len(set(thresholds)) != len(thresholds):
        raise ValueError("caps and ballot thresholds must each be unique")
    periods = {}
    for window in windows:
        if not isinstance(window, dict) or not all(isinstance(window.get(k), str)
                                                   for k in ("name", "start", "end")):
            raise ValueError("each window requires name, start and end")
        name, start, end = window["name"], _utc(window["start"]), _utc(window["end"])
        if not name.strip() or name in periods or end <= start:
            raise ValueError("windows need a unique name and increasing dates")
        periods[name] = (start, end)

    input_bytes = (config_path.parent / config["input"]).read_bytes()
    events = pl.read_parquet(BytesIO(input_bytes))
    outcomes, summaries, audits = [], [], []
    for (window, (start, end)), cap, minimum in product(periods.items(), caps, thresholds):
        context = {"window": window, "study_cap": cap, "min_ballots": minimum}
        results, summary, audit = simulate_snapshot(
            events, cap=cap, start=start, end=end, min_ballots=minimum
        )
        outcomes.extend({**context, **record} for record in results)
        summaries.extend({**context, **record} for record in summary)
        audits.extend({**context, **record} for record in audit)

    output.mkdir(parents=True, exist_ok=True)
    for name, rows, columns in (
        ("outcomes", outcomes, ("window", "study_cap", "min_ballots", *OUTCOME_COLUMNS)),
        ("summary", summaries, tuple(summaries[0])),
        ("proposals", audits, tuple(audits[0])),
    ):
        with (output / f"{name}.csv").open("w", newline="", encoding="utf-8") as file:
            writer = csv.DictWriter(file, fieldnames=columns)
            writer.writeheader()
            writer.writerows(rows)
    manifest = {
        "schema_version": 1,
        "input_sha256": hashlib.sha256(input_bytes).hexdigest(),
        "config": config,
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
