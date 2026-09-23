from backend.app.services.sandbox import describe_usable_sandbox, run_sandbox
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


def test_sandbox_allows_import_word_in_comment_and_string():
    dataset = {"rows": [{"cost": 1}, {"cost": 2}], "columns": ["cost"], "row_count": 2}
    code = (
        "# 纯 Python，无 import\n"
        "note = 'do not import os'\n"
        "result = {'n': len(rows), 'note': note}\n"
    )
    out = run_sandbox(code, dataset, {"enabled": True, "timeoutSec": 20})
    assert out["ok"] is True
    assert out["result"]["n"] == 2
    assert out["result"]["note"] == "do not import os"


def test_sandbox_pandas_without_import():
    dataset = {"rows": [{"cost": 1}, {"cost": 2}], "columns": ["cost"], "row_count": 2}
    out = run_sandbox(
        "df = pd.DataFrame(rows)\nresult = {'n': int(len(df)), 'cost': float(df['cost'].sum())}",
        dataset,
        {"enabled": True, "timeoutSec": 30},
    )
    assert out["ok"] is True
    assert out["result"]["n"] == 2
    assert out["result"]["cost"] == 3.0


def test_sandbox_allows_import_pandas():
    dataset = {"rows": [{"statis_month": "202601", "cost": 10}], "columns": ["statis_month", "cost"], "row_count": 1}
    out = run_sandbox(
        "import pandas as pd\n"
        "df = pd.DataFrame(rows)\n"
        "result = {'month': str(df.loc[0, 'statis_month']), 'n': int(len(df))}",
        dataset,
        {"enabled": True, "timeoutSec": 30},
    )
    assert out["ok"] is True
    assert out["result"]["month"] == "202601"
    assert out["result"]["n"] == 1


def test_sandbox_rejects_import_os_beside_pandas():
    dataset = {"rows": [{"cost": 1}], "columns": ["cost"], "row_count": 1}
    try:
        run_sandbox("import pandas as pd\nimport os\nresult = os.getcwd()", dataset, {"enabled": True})
        raise AssertionError("import os should be blocked")
    except ValueError as exc:
        assert "未启用" in str(exc)


def test_sandbox_rejects_import():
    dataset = {"rows": [{"cost": 1}], "columns": ["cost"], "row_count": 1}
    try:
        run_sandbox("import os\nresult = os.getcwd()", dataset, {"enabled": True})
        raise AssertionError("import should be blocked")
    except ValueError as exc:
        assert "未启用" in str(exc)


def test_sandbox_requires_dataset():
    try:
        run_sandbox("result = 1", None, {"enabled": True})
        raise AssertionError("empty dataset should fail")
    except ValueError as exc:
        assert "查询结果" in str(exc)


def test_usable_prompt_lists_enabled_libraries_only():
    text = describe_usable_sandbox(None)
    assert "pd（pandas）" in text
    assert "defaultdict" in text
    assert "禁止" not in text
    narrowed = describe_usable_sandbox(
        {
            "libraries": [
                {"package": "pandas", "alias": "pd", "enabled": False},
                {"package": "numpy", "alias": "np", "enabled": True},
            ]
        }
    )
    assert "np（numpy）" in narrowed
    assert "pd（pandas）" not in narrowed
    assert "os" not in narrowed


def test_sandbox_rejects_library_that_is_not_enabled():
    dataset = {"rows": [{"cost": 1}], "columns": ["cost"], "row_count": 1}
    try:
        run_sandbox(
            "import pandas as pd\nresult = {'n': len(rows)}",
            dataset,
            {"enabled": True, "libraries": []},
        )
        raise AssertionError("pandas import should be blocked when the library is disabled")
    except ValueError as exc:
        assert "未启用" in str(exc)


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
