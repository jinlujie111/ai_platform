"""Restricted Python sandbox for post-processing Agent query results."""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

RUNNER_PATH = Path(__file__).with_name("sandbox_runner.py")
FORBIDDEN = re.compile(
    r"\b(import|__import__|open|exec|eval|compile|globals|locals|classmethod|"
    r"__builtins__|subprocess|socket|httpx|urllib|requests|os\.|sys\.|"
    r"pathlib|shutil|ctypes|multiprocessing)\b",
    re.IGNORECASE,
)
DEFAULT_TIMEOUT_SEC = 30
DEFAULT_MEMORY_MB = 256
DEFAULT_MAX_OUTPUT = 20000
MAX_CODE_CHARS = 8000


def normalize_sandbox_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    data = raw if isinstance(raw, dict) else {}
    timeout = int(data.get("timeoutSec") or DEFAULT_TIMEOUT_SEC)
    memory = int(data.get("memoryMb") or DEFAULT_MEMORY_MB)
    output = int(data.get("maxOutputChars") or DEFAULT_MAX_OUTPUT)
    return {
        "enabled": bool(data.get("enabled")),
        "timeoutSec": max(5, min(120, timeout)),
        "memoryMb": max(64, min(1024, memory)),
        "allowNetwork": bool(data.get("allowNetwork")),
        "maxOutputChars": max(2000, min(50000, output)),
        "pythonPath": str(data.get("pythonPath") or "").strip(),
        "runtime": "local_python",
    }


def _apply_memory_limit(memory_mb: int) -> None:
    if os.name != "posix":
        return
    try:
        import resource

        nbytes = int(memory_mb) * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (nbytes, nbytes))
    except Exception:
        return


def run_sandbox(
    code: str,
    dataset: dict[str, Any] | None,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cfg = normalize_sandbox_config(config)
    source = (code or "").strip()
    if not source:
        raise ValueError("请提供要在沙箱中执行的 Python 代码，并把结论赋给 result")
    if len(source) > MAX_CODE_CHARS:
        raise ValueError(f"沙箱代码过长，最多 {MAX_CODE_CHARS} 字符")
    if FORBIDDEN.search(source):
        raise ValueError("沙箱禁止 import / 文件 / 网络 / 动态执行相关语句")
    if not isinstance(dataset, dict) or not isinstance(dataset.get("rows"), list):
        raise ValueError("沙箱还没有可处理的查询结果，请先调用数据源查询工具")

    payload = {
        "code": source,
        "rows": dataset.get("rows") or [],
        "columns": dataset.get("columns") or [],
        "params": dataset.get("params") or {},
        "meta": {
            "source_tool": dataset.get("source_tool") or "",
            "row_count": dataset.get("row_count") or len(dataset.get("rows") or []),
        },
    }
    python = cfg["pythonPath"] or sys.executable
    env = {
        "PATH": os.environ.get("PATH", ""),
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
    }
    with tempfile.TemporaryDirectory(prefix="ai_sandbox_") as tmp:
        payload_path = Path(tmp) / "payload.json"
        payload_path.write_text(
            json.dumps(payload, ensure_ascii=False, default=str),
            encoding="utf-8",
        )
        run_kwargs: dict[str, Any] = {
            "capture_output": True,
            "text": True,
            "timeout": cfg["timeoutSec"],
            "cwd": tmp,
            "env": env,
            "check": False,
        }
        if os.name == "posix":
            run_kwargs["preexec_fn"] = lambda: _apply_memory_limit(cfg["memoryMb"])
        try:
            completed = subprocess.run(
                [python, "-I", str(RUNNER_PATH), str(payload_path)],
                **run_kwargs,
            )
        except subprocess.TimeoutExpired as exc:
            raise ValueError(f"沙箱执行超时（{cfg['timeoutSec']} 秒）") from exc
        except FileNotFoundError as exc:
            raise ValueError(f"找不到 Python 运行时：{python}") from exc

    raw = (completed.stdout or "").strip() or (completed.stderr or "").strip()
    if not raw:
        raise ValueError("沙箱没有输出")
    try:
        parsed = json.loads(raw.splitlines()[-1])
    except Exception as exc:
        snippet = raw[:800]
        raise ValueError(f"沙箱输出不是 JSON：{snippet}") from exc
    if not isinstance(parsed, dict):
        raise ValueError("沙箱输出格式不正确")
    if not parsed.get("ok"):
        raise ValueError(str(parsed.get("error") or "沙箱执行失败"))

    result = parsed.get("result")
    encoded = json.dumps(result, ensure_ascii=False, default=str)
    truncated = False
    if len(encoded) > cfg["maxOutputChars"]:
        truncated = True
        if isinstance(result, list):
            result = result[:50]
        elif isinstance(result, dict):
            result = {key: result[key] for key in list(result)[:40]}
        else:
            result = encoded[: cfg["maxOutputChars"]] + "…"
    return {
        "ok": True,
        "runtime": "local_python",
        "result": result,
        "stdout": str(parsed.get("stdout") or "")[:2000],
        "input_row_count": parsed.get("row_count") or len(payload["rows"]),
        "truncated": truncated,
        "timeout_sec": cfg["timeoutSec"],
        "allow_network": False,
        "message": "已在本地受限 Python 沙箱中处理查询结果，请用 result 中的数字作答，不要再口算明细。",
    }
