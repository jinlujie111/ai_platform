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
_IDENT = r"[A-Za-z_]\w*"
_PACKAGE_RE = re.compile(rf"^{_IDENT}$")
_ALIAS_RE = re.compile(rf"^{_IDENT}$")
_BLOCKED_PACKAGES = {
    "os",
    "sys",
    "subprocess",
    "socket",
    "pathlib",
    "shutil",
    "ctypes",
    "multiprocessing",
    "httpx",
    "urllib",
    "requests",
    "builtins",
    "importlib",
}
_RESERVED_ALIASES = {
    "rows",
    "columns",
    "params",
    "meta",
    "aggregates",
    "result",
    "json",
    "math",
    "statistics",
    "Decimal",
    "datetime",
    "date",
    "Counter",
    "defaultdict",
}
# Names that are always present. The model is told only this usable set, plus enabled libraries.
SANDBOX_BUILTIN_NAMES = (
    "rows",
    "columns",
    "params",
    "meta",
    "aggregates",
    "result",
    "defaultdict",
    "Counter",
    "math",
    "statistics",
    "json",
    "Decimal",
    "datetime",
    "date",
    "sum",
    "len",
    "sorted",
    "round",
    "min",
    "max",
    "abs",
    "enumerate",
    "range",
)
DEFAULT_SANDBOX_LIBRARIES = (
    {"package": "pandas", "alias": "pd", "enabled": True},
)
DEFAULT_TIMEOUT_SEC = 30
DEFAULT_MEMORY_MB = 256
DEFAULT_MAX_OUTPUT = 20000
MAX_CODE_CHARS = 8000
# Absolute tolerance for money totals (yuan). Aggregates are rounded to 6 decimals.
COST_ABS_TOL = 0.01
_MONTH_MAP_KEYS = ("cost_by_statis_month", "by_month", "by_statis_month")
_COUNT_KEYS = ("detail_count", "row_count", "input_row_count")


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
        "libraries": normalize_sandbox_libraries(data.get("libraries", None) if "libraries" in data else None),
    }


def normalize_sandbox_libraries(raw: Any) -> list[dict[str, Any]]:
    """Keep enabled third-party libraries. None means the built-in default (pandas)."""
    if raw is None:
        raw = list(DEFAULT_SANDBOX_LIBRARIES)
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw[:20]:
        if not isinstance(item, dict):
            continue
        package = str(item.get("package") or "").strip()
        alias = str(item.get("alias") or "").strip()
        if not _PACKAGE_RE.fullmatch(package) or package in _BLOCKED_PACKAGES or package in seen:
            continue
        if not alias:
            alias = package
        if not _ALIAS_RE.fullmatch(alias) or alias in _RESERVED_ALIASES:
            continue
        seen.add(package)
        out.append(
            {
                "package": package,
                "alias": alias,
                "enabled": bool(item.get("enabled", True)),
            }
        )
    return out


def enabled_sandbox_libraries(config: dict[str, Any] | None) -> list[dict[str, Any]]:
    libraries = (config or {}).get("libraries")
    if not isinstance(libraries, list):
        libraries = normalize_sandbox_libraries(None)
    return [item for item in libraries if item.get("enabled")]


def describe_usable_sandbox(config: dict[str, Any] | None = None) -> str:
    """Capability text for the model: usable names only."""
    cfg = normalize_sandbox_config(config)
    bits = [f"{item['alias']}（{item['package']}）" for item in enabled_sandbox_libraries(cfg)]
    lines = ["沙箱里可以直接使用：" + "、".join(SANDBOX_BUILTIN_NAMES) + "。"]
    if bits:
        lines.append("已启用的库：" + "、".join(bits) + "。")
    lines.append("把结论赋给 result，类型用 dict 或 list。")
    return "".join(lines)


def _allowed_import_line(line: str, packages: set[str]) -> bool:
    body = line.split("#", 1)[0].strip()
    if not body or not packages:
        return False
    imported = re.fullmatch(
        rf"import\s+({_IDENT})(?:\s+as\s+{_IDENT})?",
        body,
    )
    if imported:
        return imported.group(1) in packages
    imported_from = re.fullmatch(
        rf"from\s+({_IDENT})(?:\.{_IDENT})*\s+import\s+\(?\s*{_IDENT}(?:\s+as\s+{_IDENT})?"
        rf"(?:\s*,\s*{_IDENT}(?:\s+as\s+{_IDENT})?)*\s*\)?",
        body,
    )
    if imported_from:
        return imported_from.group(1) in packages
    return False


def _blank_allowed_import_lines(source: str, packages: set[str]) -> str:
    """Drop import lines for enabled libraries from the keyword scan."""
    return "\n".join(
        "" if _allowed_import_line(line, packages) else line for line in source.splitlines()
    )


def _mask_comments_and_strings(source: str) -> str:
    """Blank comments and string literals so keyword checks only see code tokens."""
    chars = list(source)
    i = 0
    n = len(chars)
    while i < n:
        c = chars[i]
        if c == "#":
            while i < n and chars[i] != "\n":
                chars[i] = " "
                i += 1
            continue
        if c not in {"'", '"'}:
            i += 1
            continue
        quote = c
        triple = i + 2 < n and chars[i + 1] == quote and chars[i + 2] == quote
        chars[i] = " "
        i += 1
        if triple:
            chars[i] = " "
            chars[i + 1] = " "
            i += 2
            while i < n:
                if (
                    i + 2 < n
                    and chars[i] == quote
                    and chars[i + 1] == quote
                    and chars[i + 2] == quote
                ):
                    chars[i] = chars[i + 1] = chars[i + 2] = " "
                    i += 3
                    break
                chars[i] = " "
                i += 1
            continue
        while i < n:
            if chars[i] == "\\":
                chars[i] = " "
                i += 1
                if i < n:
                    chars[i] = " "
                    i += 1
                continue
            if chars[i] == quote or chars[i] == "\n":
                if chars[i] == quote:
                    chars[i] = " "
                    i += 1
                break
            chars[i] = " "
            i += 1
    return "".join(chars)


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
    allowed = {item["package"] for item in enabled_sandbox_libraries(cfg)}
    scanned = _mask_comments_and_strings(_blank_allowed_import_lines(source, allowed))
    forbidden = FORBIDDEN.search(scanned)
    if forbidden:
        raise ValueError(f"沙箱未启用该能力：{forbidden.group(0)}")
    if not isinstance(dataset, dict) or not isinstance(dataset.get("rows"), list):
        raise ValueError("沙箱还没有可处理的查询结果，请先调用数据源查询工具")

    payload = {
        "code": source,
        "rows": dataset.get("rows") or [],
        "columns": dataset.get("columns") or [],
        "params": dataset.get("params") or {},
        "aggregates": dataset.get("aggregates")
        if isinstance(dataset.get("aggregates"), dict)
        else {},
        "meta": {
            "source_tool": dataset.get("source_tool") or "",
            "row_count": dataset.get("row_count") or len(dataset.get("rows") or []),
            "batches": dataset.get("batches") or [],
        },
        "libraries": enabled_sandbox_libraries(cfg),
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


def _money_close(left: float, right: float) -> bool:
    return abs(left - right) <= COST_ABS_TOL


def _parse_month_map(value: Any) -> dict[str, float] | None:
    """YYYYMM → number. Any other key means this dict is not a month rollup."""
    if not isinstance(value, dict) or not value:
        return None
    parsed: dict[str, float] = {}
    for key, raw in value.items():
        text = str(key).strip()
        if not re.fullmatch(r"\d{6}", text):
            return None
        try:
            parsed[text] = float(raw)
        except (TypeError, ValueError):
            return None
    return parsed


def _month_map_from_result(result: dict[str, Any]) -> dict[str, float] | None:
    for key in _MONTH_MAP_KEYS:
        parsed = _parse_month_map(result.get(key))
        if parsed is not None:
            return parsed
    return _parse_month_map(result)


def _reported_row_count(result: dict[str, Any]) -> int | None:
    for key in _COUNT_KEYS:
        if key not in result:
            continue
        try:
            return int(result.get(key))
        except (TypeError, ValueError):
            return None
    return None


def _expected_months(by_month: dict[str, Any]) -> dict[str, float] | None:
    parsed: dict[str, float] = {}
    for key, raw in by_month.items():
        text = str(key).strip()
        try:
            parsed[text] = float(raw)
        except (TypeError, ValueError):
            return None
    return parsed or None


def reconcile_sandbox_numbers(
    out: dict[str, Any],
    dataset: dict[str, Any] | None,
) -> dict[str, Any]:
    """Drop a full cost rollup that disagrees with server aggregates.

    A result is a full rollup when it has cost_sum, or a month map whose keys
    are exactly aggregates.cost_by_statis_month. Partial month maps without
    cost_sum (filters, rankings) are left unchanged.
    """
    if not isinstance(out, dict) or not isinstance(dataset, dict):
        return out
    agg = dataset.get("aggregates")
    if not isinstance(agg, dict):
        return out
    raw_months = agg.get("cost_by_statis_month")
    if not isinstance(raw_months, dict):
        return out
    expected_months = _expected_months(raw_months)
    if not expected_months:
        return out
    try:
        expected_sum = float(agg.get("cost_sum"))
    except (TypeError, ValueError):
        return out

    input_n = out.get("input_row_count")
    declared_n = dataset.get("row_count")
    if input_n is not None and declared_n is not None:
        try:
            if int(input_n) != int(declared_n):
                return _use_aggregates(
                    out,
                    dataset,
                    agg,
                    raw_months,
                    f"沙箱处理行数 {input_n} 与接口 row_count {declared_n} 不一致",
                )
        except (TypeError, ValueError):
            pass

    result = out.get("result")
    if not isinstance(result, dict):
        return out
    reason = _rollup_mismatch(result, expected_sum, expected_months, dataset)
    if reason is None:
        if _claims_full_rollup(result, expected_months):
            out["reconciled"] = True
            out["number_source"] = "sandbox"
        return out
    return _use_aggregates(out, dataset, agg, raw_months, reason)


def _claims_full_rollup(result: dict[str, Any], expected_months: dict[str, float]) -> bool:
    if "cost_sum" in result:
        return True
    month_map = _month_map_from_result(result)
    return month_map is not None and set(month_map) == set(expected_months)


def _rollup_mismatch(
    result: dict[str, Any],
    expected_sum: float,
    expected_months: dict[str, float],
    dataset: dict[str, Any],
) -> str | None:
    claimed_sum: float | None = None
    if "cost_sum" in result:
        try:
            claimed_sum = float(result.get("cost_sum"))
        except (TypeError, ValueError):
            return "cost_sum 不是数字"
    month_map = _month_map_from_result(result)
    full_months = month_map is not None and set(month_map) == set(expected_months)
    if claimed_sum is None and not full_months:
        return None

    reasons: list[str] = []
    if claimed_sum is not None and not _money_close(claimed_sum, expected_sum):
        reasons.append(f"cost_sum {claimed_sum} 与 aggregates.cost_sum {expected_sum} 不一致")
    if month_map is not None and (claimed_sum is not None or full_months):
        missing = [key for key in expected_months if key not in month_map]
        extra = [key for key in month_map if key not in expected_months]
        if missing:
            reasons.append("缺少月份 " + ",".join(missing))
        if extra:
            reasons.append("多出月份 " + ",".join(extra))
        for key, expected in expected_months.items():
            if key not in month_map:
                continue
            if not _money_close(month_map[key], expected):
                reasons.append(f"{key} 为 {month_map[key]}，aggregates 为 {expected}")
                break
    reported = _reported_row_count(result)
    declared_n = dataset.get("row_count")
    if reported is not None and declared_n is not None:
        try:
            if int(reported) != int(declared_n):
                reasons.append(f"明细条数 {reported} 与接口 row_count {declared_n} 不一致")
        except (TypeError, ValueError):
            pass
    if not reasons:
        return None
    return "；".join(reasons)


def _use_aggregates(
    out: dict[str, Any],
    dataset: dict[str, Any],
    agg: dict[str, Any],
    by_month: dict[str, Any],
    reason: str,
) -> dict[str, Any]:
    out["ok"] = True
    out["runtime"] = "aggregates_fallback"
    out["stdout"] = ""
    out["result"] = {
        "cost_sum": agg.get("cost_sum"),
        "cost_by_statis_month": by_month,
        "detail_count": dataset.get("row_count"),
    }
    out["truncated"] = False
    out["reconciled"] = False
    out["number_source"] = "aggregates"
    out["reconcile_reason"] = reason
    out["message"] = (
        f"沙箱结果与接口侧 aggregates 不一致（{reason}），"
        "已改用 aggregates.cost_sum / cost_by_statis_month。"
        "请直接使用 result 中的按月合计，不要再使用沙箱里被替换的数字。"
    )
    return out
