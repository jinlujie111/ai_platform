"""Tests for TopManager plan parsing and LangGraph hierarchical wiring."""
from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

from backend.app.services.agent_runtime.domain import group_workers_by_domain
from backend.app.services.agent_runtime.orchestrator import WorkerSpec, _agent_graph_backend
from backend.app.services.agent_runtime.plan import parse_top_plan


def test_parse_top_plan_basic():
    text = """
    {"domains": [{"domain": "cost", "goal": "查成本"}, {"domain": "ops", "goal": "查运营"}],
     "merge_instruction": "合并两域"}
    """
    plan = parse_top_plan(
        text,
        available_domains=["cost", "ops", "default"],
        user_message="帮忙看看",
    )
    assert len(plan.domains) == 2
    assert plan.domains[0].domain == "cost"
    assert plan.merge_instruction == "合并两域"


def test_parse_top_plan_ignores_unknown_domain():
    plan = parse_top_plan(
        '{"domains": [{"domain": "unknown", "goal": "x"}, {"domain": "cost", "goal": "y"}]}',
        available_domains=["cost"],
        user_message="q",
    )
    assert [d.domain for d in plan.domains] == ["cost"]


def test_parse_top_plan_fallback_single_domain():
    plan = parse_top_plan(
        "not-json",
        available_domains=["cost"],
        user_message="问题",
    )
    assert len(plan.domains) == 1
    assert plan.domains[0].domain == "cost"


def test_agent_graph_backend_default_langgraph(monkeypatch):
    monkeypatch.delenv("AGENT_GRAPH_BACKEND", raising=False)
    assert _agent_graph_backend() == "langgraph"
    monkeypatch.setenv("AGENT_GRAPH_BACKEND", "legacy")
    assert _agent_graph_backend() == "legacy"


def test_langgraph_single_domain_shortcut(monkeypatch):
    monkeypatch.setenv("AGENT_GRAPH_BACKEND", "langgraph")
    workers = [
        WorkerSpec(id="a1", name="成本查询", domain="cost", description="成本"),
        WorkerSpec(id="a2", name="成本明细", domain="cost", description="明细"),
    ]
    assert list(group_workers_by_domain(workers).keys()) == ["cost"]

    async def fake_domain(**kwargs):
        domain = kwargs["domain"]
        return {
            "domain": domain,
            "goal": kwargs["goal"],
            "status": "ok",
            "summary": "ok-summary",
            "plan": {
                "mode": "serial",
                "domain": domain,
                "tasks": [
                    {
                        "id": f"{domain}_t1",
                        "agent_id": "a1",
                        "agent_name": "成本查询",
                        "goal": kwargs["goal"],
                        "depends_on": [],
                        "domain": domain,
                    }
                ],
            },
            "worker_results": [
                {
                    "task_id": f"{domain}_t1",
                    "agent_id": "a1",
                    "agent_name": "成本查询",
                    "goal": kwargs["goal"],
                    "answer": "成本结果",
                    "status": "ok",
                    "domain": domain,
                }
            ],
            "flow": [
                {
                    "id": f"ma_domain_supervisor_{domain}",
                    "name": f"DomainSupervisor：{domain}",
                    "status": "ok",
                    "duration_ms": 1,
                    "detail": {"domain": domain, "agentName": "DomainSupervisor"},
                    "error": "",
                }
            ],
            "tool_traces": [],
        }

    async def fake_llm(**kwargs):
        source = kwargs.get("source") or ""
        if source == "multi_agent_reduce":
            return "最终汇总"
        if source == "multi_agent_qa":
            return '{"pass": true, "issues": [], "revised_answer": ""}'
        return "{}"

    from backend.app.services.agent_runtime.langgraph_app import runner as lg_runner

    lg_runner._COMPILED = None

    async def _run():
        with (
            patch(
                "backend.app.services.agent_runtime.langgraph_app.nodes.run_domain_supervisor",
                new=AsyncMock(side_effect=fake_domain),
            ),
            patch(
                "backend.app.services.agent_runtime.langgraph_app.nodes._llm_text",
                new=AsyncMock(side_effect=fake_llm),
            ),
        ):
            from backend.app.services.agent_runtime.langgraph_app import run_agent_graph_langgraph

            return await run_agent_graph_langgraph(
                db=None,
                provider="openai",
                model="gpt",
                api_key="k",
                base_url="",
                message="查一下成本",
                history=None,
                system_context="",
                datasources=[],
                knowledge_refs=[],
                workers=workers,
                request_id="test-single-domain",
                skip_qa=False,
            )

    result = asyncio.run(_run())
    assert result.answer == "最终汇总"
    assert result.plan.get("backend") == "langgraph"
    assert result.plan.get("architecture") == "hierarchical"
    assert result.plan.get("top", {}).get("shortcut") is True
    assert any(s.get("id") == "ma_top_manager" for s in result.flow)
    assert any(str(s.get("id") or "").startswith("ma_domain_supervisor") for s in result.flow)
    assert len(result.worker_results) == 1


def test_langgraph_multi_domain_fanout(monkeypatch):
    monkeypatch.setenv("AGENT_GRAPH_BACKEND", "langgraph")
    workers = [
        WorkerSpec(id="a1", name="成本", domain="cost"),
        WorkerSpec(id="b1", name="运营", domain="ops"),
    ]

    async def fake_domain(**kwargs):
        domain = kwargs["domain"]
        return {
            "domain": domain,
            "goal": kwargs["goal"],
            "status": "ok",
            "summary": f"{domain}-summary",
            "plan": {
                "mode": "serial",
                "domain": domain,
                "tasks": [
                    {
                        "id": f"{domain}_t1",
                        "agent_id": "a1" if domain == "cost" else "b1",
                        "agent_name": domain,
                        "goal": kwargs["goal"],
                        "depends_on": [],
                        "domain": domain,
                    }
                ],
            },
            "worker_results": [
                {
                    "task_id": f"{domain}_t1",
                    "agent_id": "a1" if domain == "cost" else "b1",
                    "agent_name": domain,
                    "goal": kwargs["goal"],
                    "answer": f"{domain}-answer",
                    "status": "ok",
                    "domain": domain,
                }
            ],
            "flow": [],
            "tool_traces": [],
        }

    async def fake_llm(**kwargs):
        source = kwargs.get("source") or ""
        if source == "top_manager":
            return (
                '{"domains":[{"domain":"cost","goal":"成本目标"},'
                '{"domain":"ops","goal":"运营目标"}],'
                '"merge_instruction":"跨域合并"}'
            )
        if source == "multi_agent_reduce":
            return "跨域最终答案"
        if source == "multi_agent_qa":
            return '{"pass": true, "issues": [], "revised_answer": ""}'
        return "{}"

    from backend.app.services.agent_runtime.langgraph_app import runner as lg_runner

    lg_runner._COMPILED = None

    async def _run():
        with (
            patch(
                "backend.app.services.agent_runtime.langgraph_app.nodes.run_domain_supervisor",
                new=AsyncMock(side_effect=fake_domain),
            ),
            patch(
                "backend.app.services.agent_runtime.langgraph_app.nodes._llm_text",
                new=AsyncMock(side_effect=fake_llm),
            ),
        ):
            from backend.app.services.agent_runtime.langgraph_app import run_agent_graph_langgraph

            return await run_agent_graph_langgraph(
                db=None,
                provider="openai",
                model="gpt",
                api_key="k",
                base_url="",
                message="同时看成本和运营",
                history=None,
                system_context="",
                datasources=[],
                knowledge_refs=[],
                workers=workers,
                request_id="test-multi-domain",
            )

    result = asyncio.run(_run())
    assert result.answer == "跨域最终答案"
    domains = {w.get("domain") for w in result.worker_results}
    assert domains == {"cost", "ops"}
    assert result.plan.get("top", {}).get("shortcut") is False
    assert len(result.plan.get("tasks") or []) == 2
