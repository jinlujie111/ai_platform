import json
import sys

from backend.app.models import DataSource
from backend.app.services.cli_datasource import (
    is_cli_datasource,
    resolve_cli_config,
    run_cli,
    probe_cli_connection,
)
from backend.app.services.chat_agent import (
    CLI_TOOL_NAMES,
    execute_sql_tool,
    filter_builtin_tools,
)


def _cli_ds(**kwargs) -> DataSource:
    command = kwargs.pop("command", sys.executable)
    args = kwargs.pop("args", ["-c", 'print("[{\\"ok\\": 1, \\"n\\": 2}]")'])
    extra = kwargs.pop(
        "extra",
        json.dumps(
            {
                "command": command,
                "args": args,
                "timeout": 30,
                "output_format": "json_auto",
                "shell": False,
            }
        ),
    )
    return DataSource(
        id=kwargs.pop("id", 21),
        name=kwargs.pop("name", "本地 CLI"),
        type="cli",
        host=command,
        extra=extra,
        query_only=1,
        **kwargs,
    )


def test_is_cli_datasource():
    assert is_cli_datasource("cli")
    assert is_cli_datasource("command")
    assert not is_cli_datasource("api")


def test_resolve_cli_config_parses_args_string():
    ds = _cli_ds(
        extra=json.dumps(
            {
                "command": "python",
                "args": '-c "print(1)"',
                "timeout": 12,
            }
        )
    )
    cfg = resolve_cli_config(ds)
    assert cfg["command"] == "python"
    assert cfg["args"][0] == "-c"
    assert cfg["timeout"] == 12


def test_run_cli_parses_json_array():
    ds = _cli_ds()
    result = run_cli(ds)
    assert result["ok"] is True
    assert result["row_count"] == 1
    assert result["rows"][0]["ok"] == 1
    assert "ok" in result["columns"]


def test_probe_cli_connection_ok():
    out = probe_cli_connection(_cli_ds())
    assert out["ok"] is True
    assert out["row_count"] == 1


def test_agent_tool_invoke_cli():
    ds = _cli_ds(id=21)
    result = execute_sql_tool(
        "invoke_cli_datasource",
        {"datasource_id": 21},
        [ds],
    )
    assert result["row_count"] == 1
    tools = filter_builtin_tools(
        None,
        has_datasources=True,
        has_knowledge=False,
        allow_pipeline=False,
        has_api_datasources=False,
        has_sql_datasources=False,
        has_cli_datasources=True,
    )
    names = {(item.get("function") or {}).get("name") for item in tools}
    assert CLI_TOOL_NAMES <= names
    assert "run_readonly_sql" not in names
    assert "query_api_datasource" not in names
