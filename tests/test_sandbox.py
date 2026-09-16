from backend.app.services.sandbox import run_sandbox
from backend.app.services.chat_agent import SANDBOX_TOOL_NAMES, filter_builtin_tools


def test_sandbox_sums_query_rows():
    dataset = {
        "source_tool": "query_api_datasource",
        "columns": ["cost"],
        "params": {"statisMonth": "202605"},
        "row_count": 2,
        "rows": [{"cost": 10}, {"cost": 2.5}],
    }
    out = run_sandbox(
        "result = {'cost_sum': round(sum(float(r.get('cost') or 0) for r in rows), 4), 'n': len(rows)}",
        dataset,
        {"enabled": True, "timeoutSec": 20},
    )
    assert out["ok"] is True
    assert out["result"]["cost_sum"] == 12.5
    assert out["result"]["n"] == 2
    assert out["input_row_count"] == 2


def test_sandbox_rejects_import():
    dataset = {"rows": [{"cost": 1}], "columns": ["cost"], "row_count": 1}
    try:
        run_sandbox("import os\nresult = os.getcwd()", dataset, {"enabled": True})
        raise AssertionError("import should be blocked")
    except ValueError as exc:
        assert "禁止" in str(exc)


def test_sandbox_requires_dataset():
    try:
        run_sandbox("result = 1", None, {"enabled": True})
        raise AssertionError("empty dataset should fail")
    except ValueError as exc:
        assert "查询结果" in str(exc)


def test_filter_tools_sandbox_flag():
    off = filter_builtin_tools(
        None,
        has_datasources=True,
        has_knowledge=False,
        allow_pipeline=False,
        has_api_datasources=True,
        allow_sandbox=False,
    )
    names_off = {(item.get("function") or {}).get("name") for item in off}
    assert SANDBOX_TOOL_NAMES.isdisjoint(names_off)

    on = filter_builtin_tools(
        None,
        has_datasources=True,
        has_knowledge=False,
        allow_pipeline=False,
        has_api_datasources=True,
        allow_sandbox=True,
    )
    names_on = {(item.get("function") or {}).get("name") for item in on}
    assert SANDBOX_TOOL_NAMES <= names_on
