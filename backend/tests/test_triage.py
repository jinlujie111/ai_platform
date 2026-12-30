"""Entry triage: plain / single / multi before AgentGraph."""

from app.services.agent_runtime.plan import (
    apply_triage_to_workers,
    heuristic_triage,
    parse_triage,
)
from app.services.agent_runtime.orchestrator import WorkerSpec


def _agents():
    return [
        {
            "id": "dim",
            "name": "客户维度信息查询",
            "description": "客户维度",
            "tags": ["客户维度"],
        },
        {
            "id": "cost",
            "name": "ok agent",
            "description": "",
            "tags": [],
            "skills_context": "三方成本详情表",
        },
    ]


def test_heuristic_cost_is_single_high_confidence():
    d = heuristic_triage("分析2026年1月以来成本消耗情况", _agents())
    assert d.mode == "single"
    assert d.agent_ids == ["cost"]
    assert d.confidence == "high"
    assert d.source == "heuristic"


def test_heuristic_hello_is_plain():
    d = heuristic_triage("你好", _agents())
    assert d.mode == "plain"
    assert d.agent_ids == []
    assert d.confidence == "high"


def test_heuristic_followup_stays_single_cost():
    history = [
        {"role": "user", "content": "分析2026年1月以来成本消耗情况"},
        {"role": "assistant", "content": "202601合计…"},
    ]
    d = heuristic_triage("202601 的总成本是错误的", _agents(), history=history)
    assert d.mode == "single"
    assert d.agent_ids == ["cost"]


def test_parse_triage_plain():
    d = parse_triage(
        '{"mode":"plain","agent_ids":[],"reason":"闲聊"}',
        _agents(),
    )
    assert d.mode == "plain"
    assert d.source == "llm"


def test_parse_triage_multi_degrades_when_one_id():
    d = parse_triage(
        '{"mode":"multi","agent_ids":["cost"],"reason":"只要成本"}',
        _agents(),
    )
    assert d.mode == "single"
    assert d.agent_ids == ["cost"]


def test_apply_triage_filters_workers():
    workers = [
        WorkerSpec(id="dim", name="客户维度信息查询"),
        WorkerSpec(id="cost", name="ok agent"),
    ]
    d = heuristic_triage("分析成本消耗", _agents())
    picked = apply_triage_to_workers(workers, d)
    assert len(picked) == 1
    assert picked[0].id == "cost"

    plain = heuristic_triage("谢谢", _agents())
    assert apply_triage_to_workers(workers, plain) == []
