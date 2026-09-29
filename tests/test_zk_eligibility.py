"""Tests for the ZK eligible-set exporter."""

import json

import polars as pl
import pytest

from onchaingov.zk import build_eligibility, write_eligibility


def test_build_eligibility_sums_repeated_units():
    df = pl.DataFrame({"unit_id": ["a", "a", "b"], "weight": [1.0, 2.0, 5.0]})
    es = build_eligibility(df, election_id="e1", weight="weight")
    assert [m["id"] for m in es.members] == ["a", "b"]
    assert [m["weight"] for m in es.members] == [3, 5]
    assert es.total_weight == 8


def test_build_eligibility_unweighted_is_one_person_one_vote():
    df = pl.DataFrame({"unit_id": ["a", "b", "c"]})
    es = build_eligibility(df, election_id="e1")
    assert [m["weight"] for m in es.members] == [1, 1, 1]
    assert es.weight == "one_person_one_vote"


def test_min_weight_filters_dust():
    df = pl.DataFrame({"unit_id": ["a", "b", "c"], "weight": [100.0, 0.0, 3.0]})
    es = build_eligibility(df, election_id="e1", weight="weight", min_weight=1)
    assert [m["id"] for m in es.members] == ["a", "c"]


def test_weight_scale_rounds_to_integer_credits():
    df = pl.DataFrame({"unit_id": ["a"], "weight": [0.25]})
    es = build_eligibility(df, election_id="e1", weight="weight", weight_scale=100)
    assert es.members[0]["weight"] == 25
    assert es.weight_scale == 100


def test_aggregate_max():
    df = pl.DataFrame({"unit_id": ["a", "a"], "weight": [1.0, 9.0]})
    es = build_eligibility(df, election_id="e1", weight="weight", aggregate="max")
    assert es.members[0]["weight"] == 9


def test_missing_column_raises_key_error():
    df = pl.DataFrame({"unit_id": ["a"]})
    with pytest.raises(KeyError, match="weight"):
        build_eligibility(df, election_id="e1", weight="weight")


def test_empty_frame_raises():
    with pytest.raises(ValueError):
        build_eligibility(pl.DataFrame({"unit_id": []}), election_id="e1")


def test_all_filtered_raises():
    df = pl.DataFrame({"unit_id": ["a"], "weight": [0.0]})
    with pytest.raises(ValueError, match="min_weight"):
        build_eligibility(df, election_id="e1", weight="weight", min_weight=5)


def test_bad_aggregate_raises():
    df = pl.DataFrame({"unit_id": ["a"], "weight": [1.0]})
    with pytest.raises(ValueError, match="aggregation"):
        build_eligibility(df, election_id="e1", weight="weight", aggregate="median")


def test_concentration_metrics_are_reported():
    df = pl.DataFrame({"unit_id": ["a", "b", "c", "d"], "weight": [10.0, 1.0, 1.0, 1.0]})
    es = build_eligibility(df, election_id="e1", weight="weight")
    assert es.concentration["herfindahl"] > 0.5
    assert 1.0 < es.concentration["effective_share_count"] < 2.0
    assert es.concentration["top_share"] > 0.5


def test_write_eligibility_roundtrip(tmp_path):
    df = pl.DataFrame({"unit_id": ["a", "b"], "weight": [2.0, 3.0]})
    es = build_eligibility(df, election_id="e1", weight="weight")
    path = write_eligibility(es, tmp_path / "eligible.json")
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["schema"] == "onchaingov.zk.eligibility/1"
    assert data["election_id"] == "e1"
    assert data["n_members"] == 2
    assert data["members"] == [{"id": "a", "weight": 2}, {"id": "b", "weight": 3}]
