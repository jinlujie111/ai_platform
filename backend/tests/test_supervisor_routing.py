"""Supervisor routing: follow-ups must stick to the relevant Agent."""

from app.services.agent_runtime.plan import parse_plan, select_agents_for_message


def test_followup_prefers_cost_agent_not_dim():
    agents = [
        {
            "id": "dim",
            "name": "客户维度查询",
            "description": "查 dim_company，入参 apicode/公司名称",
            "tags": ["客户维度"],
        },
        {
            "id": "cost",
            "name": "ok agent",
            "description": "三方成本详情查询与沙箱汇总",
            "tags": ["成本"],
        },
    ]
    history = [
        {"role": "user", "content": "忽略上下文，分析2026年1月以来成本消耗情况"},
        {"role": "assistant", "content": "2026年以来成本合计约……"},
    ]
    message = "以上是否走skill，是否走接口，数据在202601的数据不太对"
    picked = select_agents_for_message(message, agents, history=history)
    assert len(picked) == 1
    assert picked[0]["id"] == "cost"


def test_parse_plan_filters_wrong_agent_on_followup():
    agents = [
        {"id": "dim", "name": "客户维度查询", "description": "客户维度", "tags": ["客户"]},
        {"id": "cost", "name": "成本分析", "description": "三方成本", "tags": ["成本"]},
    ]
    history = [
        {"role": "user", "content": "分析2026年以来成本消耗"},
        {"role": "assistant", "content": "成本结果"},
    ]
    # Supervisor wrongly assigned dim agent
    bad = """
    {"mode":"serial","tasks":[{"id":"t1","agent_id":"dim","goal":"核对数据","depends_on":[]}],
     "merge_instruction":"答"}
    """
    plan = parse_plan(
        bad,
        agents=agents,
        user_message="以上是否走接口，202601不太对",
        history=history,
    )
    assert len(plan.tasks) == 1
    assert plan.tasks[0].agent_id == "cost"


def test_parse_plan_fallback_not_all_agents():
    agents = [{"id": "a1", "name": "A"}, {"id": "a2", "name": "B"}]
    plan = parse_plan("not json", agents=agents, user_message="问题")
    assert len(plan.tasks) == 1
