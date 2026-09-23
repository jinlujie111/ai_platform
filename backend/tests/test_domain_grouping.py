"""Tests for business-domain resolution and worker grouping."""
from __future__ import annotations

from backend.app.services.agent_runtime.domain import (
    DEFAULT_DOMAIN,
    domain_catalog,
    group_workers_by_domain,
    resolve_domain,
)
from backend.app.services.agent_runtime.orchestrator import WorkerSpec


def test_resolve_domain_explicit_wins_over_tags():
    assert resolve_domain("Cost", ["domain:ops", "other"]) == "cost"


def test_resolve_domain_from_tag_prefix():
    assert resolve_domain(None, ["billing", "domain:Support"]) == "support"


def test_resolve_domain_default_when_missing():
    assert resolve_domain(None, ["billing", "rag"]) == DEFAULT_DOMAIN
    assert resolve_domain("", []) == DEFAULT_DOMAIN


def test_group_workers_by_domain_and_catalog():
    workers = [
        WorkerSpec(id="a1", name="成本A", tags=["domain:cost"], domain="cost"),
        WorkerSpec(id="a2", name="成本B", tags=[], domain="cost"),
        WorkerSpec(id="b1", name="运营", tags=["domain:ops"], domain=""),
        WorkerSpec(id="c1", name="杂项", tags=["misc"], domain=""),
    ]
    # Empty domain field falls back to tags / default
    workers[2].domain = resolve_domain(workers[2].domain, workers[2].tags)
    workers[3].domain = resolve_domain(workers[3].domain, workers[3].tags)

    grouped = group_workers_by_domain(workers)
    assert set(grouped.keys()) == {"cost", "ops", "default"}
    assert {w.id for w in grouped["cost"]} == {"a1", "a2"}
    assert {w.id for w in grouped["ops"]} == {"b1"}
    assert {w.id for w in grouped["default"]} == {"c1"}

    catalog = domain_catalog(workers)
    domains = {item["domain"] for item in catalog}
    assert domains == {"cost", "ops", "default"}
    cost_entry = next(item for item in catalog if item["domain"] == "cost")
    assert len(cost_entry["agents"]) == 2


def test_single_domain_degenerates_to_one_bucket():
    workers = [
        WorkerSpec(id="a1", name="A", domain="cost", tags=[]),
        WorkerSpec(id="a2", name="B", domain="cost", tags=["domain:ops"]),
    ]
    # Explicit domain wins — still one bucket
    grouped = group_workers_by_domain(workers)
    assert list(grouped.keys()) == ["cost"]
    assert len(grouped["cost"]) == 2
