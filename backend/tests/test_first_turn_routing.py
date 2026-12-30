"""First-turn cost questions must not route to dim-company Agent."""

from app.services.agent_runtime.plan import (
    _message_intent,
    parse_plan,
    select_agents_for_message,
)


def test_first_turn_cost_intent():
    assert _message_intent("分析2026年1月以来成本消耗情况") == "cost"


def test_first_turn_cost_not_dim_even_if_ok_agent_name():
    agents = [
        {
            "id": "dim",
            "name": "客户维度信息查询",
            "description": "客户维度查询助手",
            "tags": ["客户维度"],
        },
        {
            "id": "cost",
            "name": "ok agent",
            "description": "",
            "tags": [],
            "skills_context": "## 强制数据源\n三方成本详情表 query_api_datasource",
        },
    ]
    msg = "分析2026年1月以来成本消耗情况"
    picked = select_agents_for_message(msg, agents, history=None)
    assert len(picked) == 1
    assert picked[0]["id"] == "cost"

    bad = (
        '{"mode":"serial","tasks":[{"id":"t1","agent_id":"dim","agent_name":'
        '"客户维度信息查询","goal":"分析成本","depends_on":[]}],"merge_instruction":"答"}'
    )
    plan = parse_plan(bad, agents=agents, user_message=msg, history=None)
    assert len(plan.tasks) == 1
    assert plan.tasks[0].agent_id == "cost"


def test_first_turn_cost_excludes_dim_when_cost_agent_unlabeled():
    """ok agent with empty tags/skills must still beat 客户维度 on cost questions."""
    agents = [
        {
            "id": "dim",
            "name": "客户维度信息查询",
            "description": "客户维度查询助手",
            "tags": ["客户维度"],
        },
        {"id": "cost", "name": "ok agent", "description": "", "tags": []},
    ]
    msg = "分析2026年1月以来成本消耗情况"
    assert select_agents_for_message(msg, agents, history=None)[0]["id"] == "cost"


def test_followup_cost_wrong_stays_on_cost_agent():
    agents = [
        {
            "id": "dim",
            "name": "客户维度信息查询",
            "description": "客户维度",
            "tags": ["客户维度"],
        },
        {"id": "cost", "name": "ok agent", "description": "", "tags": []},
    ]
    history = [
        {"role": "user", "content": "分析2026年1月以来成本消耗情况"},
        {"role": "assistant", "content": "202601总成本约 100"},
    ]
    msg = "202601 的总成本是错误的"
    assert select_agents_for_message(msg, agents, history=history)[0]["id"] == "cost"
