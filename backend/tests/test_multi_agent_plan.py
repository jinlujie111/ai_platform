"""Unit tests for multi-agent plan parsing / DAG waves."""
from __future__ import annotations

from backend.app.services.agent_runtime.orchestrator import _topo_waves
from backend.app.services.agent_runtime.plan import SubTask, parse_plan, parse_qa


def test_parse_plan_basic():
    agents = [{"id": "a1", "name": "客户查询"}, {"id": "a2", "name": "成本查询"}]
    text = """
    ```json
    {
      "mode": "parallel",
      "tasks": [
        {"id": "t1", "agent_id": "a1", "goal": "查客户", "depends_on": []},
        {"id": "t2", "agent_id": "a2", "goal": "查成本", "depends_on": []}
      ],
      "merge_instruction": "合并"
    }
    ```
    """
    plan = parse_plan(text, agents=agents, user_message="帮我查一下")
    assert plan.mode_hint == "parallel"
    assert len(plan.tasks) == 2
    assert plan.tasks[0].agent_id == "a1"
    assert plan.merge_instruction == "合并"


def test_parse_plan_fallback_picks_one_agent():
    agents = [{"id": "a1", "name": "A"}, {"id": "a2", "name": "B"}]
    plan = parse_plan("not json", agents=agents, user_message="问题")
    assert len(plan.tasks) == 1
    assert plan.tasks[0].agent_id == "a1"


def test_topo_waves_dependency():
    tasks = [
        SubTask(id="t1", agent_id="a", agent_name="A", goal="g1", depends_on=[]),
        SubTask(id="t2", agent_id="b", agent_name="B", goal="g2", depends_on=["t1"]),
        SubTask(id="t3", agent_id="c", agent_name="C", goal="g3", depends_on=[]),
    ]
    waves = _topo_waves(tasks)
    assert len(waves) == 2
    assert {t.id for t in waves[0]} == {"t1", "t3"}
    assert {t.id for t in waves[1]} == {"t2"}


def test_parse_qa_revise():
    out = parse_qa(
        '{"pass": false, "issues": ["缺来源"], "revised_answer": "修订版"}',
        "草稿",
    )
    assert out["pass"] is False
    assert out["answer"] == "修订版"
    assert out["issues"] == ["缺来源"]
