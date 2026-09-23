"""AgentGraph entry: single and multi worker routing."""

import asyncio
from unittest.mock import AsyncMock, patch

from app.services.agent_runtime.orchestrator import WorkerSpec, run_agent_graph


def test_run_agent_graph_single_passthrough():
    worker = WorkerSpec(
        id="a1",
        name="ok agent",
        description="cost",
        data_source_ids=[2],
        tool_config={"enabled": True, "allowSandbox": True, "maxRounds": 4},
    )

    async def _fake_worker(**kwargs):
        return {
            "task_id": kwargs["task"].id,
            "agent_id": worker.id,
            "agent_name": worker.name,
            "goal": kwargs["task"].goal,
            "answer": "合计 100",
            "tool_traces": [{"tool": "query_api_datasource", "ok": True}],
            "status": "ok",
            "duration_ms": 10,
            "error": "",
        }

    async def _run():
        with patch(
            "app.services.agent_runtime.orchestrator.run_worker",
            new=AsyncMock(side_effect=_fake_worker),
        ):
            result = await run_agent_graph(
                db=None,  # unused in patched path
                provider="openai",
                model="m",
                api_key="k",
                base_url="http://x",
                message="分析成本",
                history=None,
                system_context="",
                datasources=[],
                knowledge_refs=[],
                workers=[worker],
            )
            assert result.answer == "合计 100"
            assert result.plan.get("architecture") == "agentgraph"
            assert result.plan.get("mode") == "single"
            assert any(s.get("id") == "ma_worker_t1" for s in result.flow)
            assert result.qa.get("skipped") is True

    asyncio.run(_run())
