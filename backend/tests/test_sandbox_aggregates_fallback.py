"""Sandbox prefers aggregates; falls back when LLM code TypeErrors."""

from app.services.chat_agent import ToolRuntime, _capture_dataset, _run_sandbox_tool


def test_sandbox_import_uses_aggregates_without_rewrite():
    runtime = _runtime_with_two_months()
    out = _run_sandbox_tool(
        runtime,
        {
            "code": "from collections import defaultdict\nmonthly = defaultdict(int)\nresult = monthly",
            "purpose": "按月合计",
        },
    )
    assert out["ok"] is True
    assert out.get("runtime") == "aggregates_fallback"
    assert out["result"]["cost_by_statis_month"]["202601"] == 10.0
    assert out["result"]["cost_sum"] == 30.0


def test_sandbox_fallback_uses_aggregates_on_typeerror():
    runtime = ToolRuntime(allow_sandbox=True, sandbox_config={"enabled": True, "timeoutSec": 10})
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["statisMonth", "cost"],
            "params": {"statisMonth": "202601,202602"},
            "rows": [
                {"statisMonth": "202601", "cost": 10},
                {"statisMonth": "202602", "cost": 20},
            ],
            "row_count": 2,
            "aggregates": {
                "cost_sum": 30.0,
                "cost_by_statis_month": {"202601": 10.0, "202602": 20.0},
            },
        },
        runtime,
    )
    # Classic LLM bug: treat int as sequence → TypeError: 'int' object is not subscriptable
    out = _run_sandbox_tool(
        runtime,
        {"code": "x = 1\nresult = x[0]", "purpose": "按月合计"},
    )
    assert out["ok"] is True
    assert out.get("runtime") == "aggregates_fallback"
    assert out["result"]["cost_by_statis_month"]["202601"] == 10.0
    assert out["result"]["cost_sum"] == 30.0


def test_sandbox_prefers_aggregates_variable():
    runtime = ToolRuntime(allow_sandbox=True, sandbox_config={"enabled": True, "timeoutSec": 15})
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["cost"],
            "params": {"statisMonth": "202601"},
            "rows": [{"statisMonth": "202601", "cost": 7}],
            "row_count": 1,
            "aggregates": {
                "cost_sum": 7.0,
                "cost_by_statis_month": {"202601": 7.0},
            },
        },
        runtime,
    )
    out = _run_sandbox_tool(
        runtime,
        {
            "code": (
                "result={'cost_sum': aggregates.get('cost_sum'),"
                "'by_month': aggregates.get('cost_by_statis_month')}"
            )
        },
    )
    assert out["ok"] is True
    assert out.get("runtime") == "local_python"
    assert out.get("number_source") == "sandbox"
    assert out.get("reconciled") is True
    assert out["result"]["by_month"]["202601"] == 7.0


def _runtime_with_two_months() -> ToolRuntime:
    runtime = ToolRuntime(allow_sandbox=True, sandbox_config={"enabled": True, "timeoutSec": 15})
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["statisMonth", "cost"],
            "params": {"statisMonth": "202601,202602"},
            "rows": [
                {"statisMonth": "202601", "cost": 10},
                {"statisMonth": "202602", "cost": 20},
            ],
            "row_count": 2,
            "aggregates": {
                "cost_sum": 30.0,
                "cost_by_statis_month": {"202601": 10.0, "202602": 20.0},
            },
        },
        runtime,
    )
    return runtime


def test_sandbox_cost_sum_mismatch_uses_aggregates():
    runtime = _runtime_with_two_months()
    out = _run_sandbox_tool(
        runtime,
        {"code": "result={'cost_sum': 1, 'by_month': {'202601': 10, '202602': 20}}"},
    )
    assert out["runtime"] == "aggregates_fallback"
    assert out["number_source"] == "aggregates"
    assert out["reconciled"] is False
    assert out["result"]["cost_sum"] == 30.0
    assert out["result"]["cost_by_statis_month"]["202602"] == 20.0
    assert "cost_sum" in out["reconcile_reason"]


def test_sandbox_month_value_mismatch_uses_aggregates():
    runtime = _runtime_with_two_months()
    out = _run_sandbox_tool(
        runtime,
        {
            "code": (
                "result={'cost_sum': 30, 'by_month': {'202601': 10, '202602': 99}}"
            )
        },
    )
    assert out["number_source"] == "aggregates"
    assert out["result"]["cost_by_statis_month"]["202602"] == 20.0


def test_sandbox_partial_month_map_without_total_is_kept():
    runtime = _runtime_with_two_months()
    out = _run_sandbox_tool(
        runtime,
        {"code": "result={'by_month': {'202601': 10}, 'note': '仅看1月'}"},
    )
    assert out.get("runtime") == "local_python"
    assert "number_source" not in out
    assert out["result"]["by_month"] == {"202601": 10}
