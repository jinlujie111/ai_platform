"""CLI datasources: run a local command and parse tabular / JSON output."""
from __future__ import annotations

import json
import os
import shlex
import subprocess
from pathlib import Path
from typing import Any

from ..models import DataSource

CLI_DS_TYPES = {"cli", "command", "shell"}
DEFAULT_TIMEOUT = 60.0
MAX_TIMEOUT = 300.0
DEFAULT_MAX_ROWS = 5000
ALL_QUERY_CAP = 50000
MAX_STDOUT_CHARS = 2_000_000


def is_cli_datasource(ds_type: str | None) -> bool:
    return (ds_type or "").strip().lower() in CLI_DS_TYPES


def parse_extra(ds: DataSource | dict[str, Any] | None) -> dict[str, Any]:
    raw = ""
    if isinstance(ds, dict):
        raw = str(ds.get("extra") or "")
    elif ds is not None:
        raw = str(getattr(ds, "extra", "") or "")
    raw = raw.strip()
    if not raw:
        return {}
    if raw.startswith("{"):
        try:
            data = json.loads(raw)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}
    return {}


def resolve_cli_config(ds: DataSource) -> dict[str, Any]:
    extra = parse_extra(ds)
    command = str(extra.get("command") or ds.host or "").strip()
    args_raw = extra.get("args")
    if isinstance(args_raw, str):
        args_text = args_raw.strip()
        args = shlex.split(args_text, posix=os.name != "nt") if args_text else []
    elif isinstance(args_raw, list):
        args = [str(item) for item in args_raw if str(item).strip() != ""]
    else:
        args = []
    cwd = str(extra.get("cwd") or "").strip()
    env = extra.get("env") if isinstance(extra.get("env"), dict) else {}
    env_clean = {str(k): str(v) for k, v in env.items() if str(k).strip()}
    try:
        timeout = float(extra.get("timeout") or DEFAULT_TIMEOUT)
    except (TypeError, ValueError):
        timeout = DEFAULT_TIMEOUT
    timeout = max(1.0, min(timeout, MAX_TIMEOUT))
    shell = bool(extra.get("shell"))
    output_format = str(extra.get("output_format") or "json_auto").strip().lower()
    if output_format not in {"json_auto", "json_lines", "text_lines"}:
        output_format = "json_auto"
    return {
        "command": command,
        "args": args,
        "cwd": cwd,
        "env": env_clean,
        "timeout": timeout,
        "shell": shell,
        "output_format": output_format,
    }


def _build_argv(cfg: dict[str, Any]) -> list[str] | str:
    command = cfg["command"]
    if not command:
        raise ValueError("请配置 CLI 命令")
    if cfg.get("shell"):
        parts = [command, *list(cfg.get("args") or [])]
        return " ".join(shlex.quote(str(p)) for p in parts) if os.name != "nt" else subprocess.list2cmdline(parts)
    return [command, *list(cfg.get("args") or [])]


def _parse_stdout(stdout: str, *, output_format: str) -> tuple[list[dict[str, Any]], list[str]]:
    text = (stdout or "").strip()
    if not text:
        return [], []

    def as_rows(items: list[Any]) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for item in items:
            if isinstance(item, dict):
                rows.append({str(k): v for k, v in item.items()})
            else:
                rows.append({"value": item})
        return rows

    if output_format in {"json_auto", "json_lines"}:
        # whole JSON document
        try:
            payload = json.loads(text)
            if isinstance(payload, list):
                rows = as_rows(payload)
                cols: list[str] = []
                for row in rows:
                    for key in row:
                        if key not in cols:
                            cols.append(key)
                return rows, cols
            if isinstance(payload, dict):
                for key in ("data", "rows", "items", "records", "result", "list"):
                    value = payload.get(key)
                    if isinstance(value, list):
                        rows = as_rows(value)
                        cols = []
                        for row in rows:
                            for k in row:
                                if k not in cols:
                                    cols.append(k)
                        return rows, cols
                return [payload], list(payload.keys())
        except Exception:
            pass

        # JSON Lines
        rows = []
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except Exception:
                if output_format == "json_lines":
                    continue
                break
            if isinstance(item, dict):
                rows.append(item)
            else:
                rows.append({"value": item})
        else:
            if rows:
                cols = []
                for row in rows:
                    for key in row:
                        if key not in cols:
                            cols.append(key)
                return rows, cols
            if output_format == "json_lines":
                return [], []

    rows = [{"line": line} for line in text.splitlines() if line.strip()]
    return rows, ["line"]


def run_cli(
    ds: DataSource,
    *,
    extra_args: list[str] | None = None,
    max_rows: int = DEFAULT_MAX_ROWS,
    timeout: float | None = None,
) -> dict[str, Any]:
    cfg = resolve_cli_config(ds)
    if extra_args:
        cfg = dict(cfg)
        cfg["args"] = list(cfg.get("args") or []) + [str(a) for a in extra_args]
    argv = _build_argv(cfg)
    cwd = cfg["cwd"] or None
    if cwd and not Path(cwd).exists():
        raise ValueError(f"工作目录不存在：{cwd}")
    env = os.environ.copy()
    env.update(cfg["env"])
    # Prefer UTF-8 output on Windows when possible
    env.setdefault("PYTHONIOENCODING", "utf-8")
    wait = float(timeout if timeout is not None else cfg["timeout"])
    wait = max(1.0, min(wait, MAX_TIMEOUT))
    cap = max(1, min(int(max_rows or DEFAULT_MAX_ROWS), ALL_QUERY_CAP))

    try:
        completed = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=wait,
            cwd=cwd,
            env=env,
            shell=bool(cfg.get("shell")),
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError(f"CLI 执行超时（{wait:.0f} 秒）") from exc
    except FileNotFoundError as exc:
        raise ValueError(f"找不到命令：{cfg['command']}") from exc
    except OSError as exc:
        raise ValueError(f"无法执行命令：{exc}") from exc

    stdout = (completed.stdout or "")[:MAX_STDOUT_CHARS]
    stderr = (completed.stderr or "")[:4000]
    if completed.returncode != 0:
        detail = (stderr or stdout or "").strip() or f"exit={completed.returncode}"
        raise ValueError(f"CLI 退出码 {completed.returncode}：{detail[:800]}")

    rows, columns = _parse_stdout(stdout, output_format=cfg["output_format"])
    truncated = len(rows) > cap
    clipped = rows[:cap]
    if not columns:
        for row in clipped:
            for key in row.keys():
                if key not in columns:
                    columns.append(str(key))
    display_cmd = cfg["command"]
    if cfg.get("args"):
        display_cmd = f"{display_cmd} {' '.join(str(a) for a in cfg['args'])}"
    return {
        "ok": True,
        "catalog": "cli",
        "virtual_table": "cli_output",
        "command": display_cmd,
        "cwd": cfg["cwd"] or "",
        "exit_code": completed.returncode,
        "columns": columns,
        "rows": clipped,
        "row_count": len(clipped),
        "total": len(rows),
        "truncated": truncated,
        "stderr": stderr[:1000],
        "stdout_preview": stdout[:1000],
        "message": f"CLI 执行成功，返回 {len(clipped)} 行",
        "params": {
            "command": cfg["command"],
            "args": cfg["args"],
            "timeout": wait,
            "output_format": cfg["output_format"],
            "shell": bool(cfg.get("shell")),
        },
    }


def probe_cli_connection(ds: DataSource, *, max_rows: int = 20) -> dict[str, Any]:
    result = run_cli(ds, max_rows=max(1, min(int(max_rows or 20), 100)))
    return {
        "ok": True,
        "message": result.get("message") or "CLI 执行成功",
        "command": result.get("command"),
        "cwd": result.get("cwd"),
        "columns": result.get("columns") or [],
        "rows": (result.get("rows") or [])[:5],
        "row_count": result.get("row_count") or 0,
        "total": result.get("total") or 0,
        "stdout_preview": result.get("stdout_preview") or "",
        "stderr": result.get("stderr") or "",
    }


def list_cli_virtual_tables(ds: DataSource) -> dict[str, Any]:
    cfg = resolve_cli_config(ds)
    return {
        "ok": True,
        "sql": "",
        "columns": ["table_schema", "table_name", "kind", "description"],
        "rows": [
            {
                "table_schema": "cli",
                "table_name": "cli_output",
                "kind": "cli",
                "description": cfg.get("command") or ds.name or "CLI 输出",
            }
        ],
        "row_count": 1,
        "truncated": False,
        "message": "CLI 数据源以虚拟表 cli_output 暴露，请用 invoke_cli_datasource 执行。",
    }
