"""Child process for sandbox execution. Invoked with python -I."""
from __future__ import annotations

import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from datetime import date, datetime
from decimal import Decimal
from io import StringIO

try:
    import pandas as _pandas
except ImportError:  # pragma: no cover - dependency is declared in requirements
    _pandas = None


SAFE_BUILTINS = {
    "abs": abs,
    "all": all,
    "any": any,
    "bool": bool,
    "dict": dict,
    "enumerate": enumerate,
    "filter": filter,
    "float": float,
    "int": int,
    "isinstance": isinstance,
    "len": len,
    "list": list,
    "map": map,
    "max": max,
    "min": min,
    "print": print,
    "range": range,
    "round": round,
    "set": set,
    "sorted": sorted,
    "str": str,
    "sum": sum,
    "tuple": tuple,
    "zip": zip,
    "True": True,
    "False": False,
    "None": None,
}


_ALLOWED_ROOTS: set[str] = set()


def _limited_import(name, globals=None, locals=None, fromlist=(), level=0):
    """Import only libraries enabled in sandbox settings."""
    if level:
        raise ImportError("不允许相对导入")
    root = (name or "").split(".", 1)[0]
    if root not in _ALLOWED_ROOTS:
        raise ImportError(f"{name} 不在已启用的沙箱库中")
    try:
        return __import__(name, globals, locals, fromlist, level)
    except ImportError as exc:
        raise ImportError(f"沙箱未能加载 {name}：{exc}") from exc


def _bind_libraries(specs: list) -> dict[str, object]:
    global _ALLOWED_ROOTS
    allowed: set[str] = set()
    bound: dict[str, object] = {}
    for item in specs or []:
        if not isinstance(item, dict) or not item.get("enabled", True):
            continue
        package = str(item.get("package") or "").strip()
        alias = str(item.get("alias") or package).strip()
        if not package:
            continue
        allowed.add(package.split(".", 1)[0])
        try:
            module = __import__(package)
        except Exception:
            module = None
        if alias:
            bound[alias] = module
        bound[package.split(".", 1)[0]] = module
    _ALLOWED_ROOTS = allowed
    return bound


SAFE_BUILTINS["__import__"] = _limited_import


def _json_default(value):
    if isinstance(value, (datetime, date, Decimal)):
        return str(value)
    if isinstance(value, (set, tuple)):
        return list(value)
    item = getattr(value, "item", None)
    if callable(item):
        try:
            return item()
        except Exception:
            pass
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def _normalize_result(result):
    if _pandas is None or result is None:
        return result
    if isinstance(result, _pandas.DataFrame):
        return result.to_dict(orient="records")
    if isinstance(result, _pandas.Series):
        return result.to_dict()
    return result


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "missing payload path"}, ensure_ascii=False))
        return 2
    try:
        with open(sys.argv[1], "r", encoding="utf-8") as handle:
            payload = json.load(handle)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"读取沙箱数据失败：{exc}"}, ensure_ascii=False))
        return 2

    code = str(payload.get("code") or "")
    rows = payload.get("rows") if isinstance(payload.get("rows"), list) else []
    columns = payload.get("columns") if isinstance(payload.get("columns"), list) else []
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
    aggregates = (
        payload.get("aggregates") if isinstance(payload.get("aggregates"), dict) else {}
    )
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    library_bindings = _bind_libraries(payload.get("libraries") or [])

    stdout = StringIO()
    orig_stdout = sys.stdout
    orig_stderr = sys.stderr
    sys.stdout = stdout
    sys.stderr = stdout
    env = {
        "__builtins__": SAFE_BUILTINS,
        "rows": rows,
        "columns": columns,
        "params": params,
        "aggregates": aggregates,
        "meta": meta,
        "result": None,
        "json": json,
        "math": math,
        "statistics": statistics,
        "Decimal": Decimal,
        "datetime": datetime,
        "date": date,
        "Counter": Counter,
        "defaultdict": defaultdict,
        **library_bindings,
    }
    try:
        exec(code, env, env)  # noqa: S102 — isolated child with restricted builtins
        result = _normalize_result(env.get("result"))
        printed = stdout.getvalue()
        if result is None and printed.strip():
            try:
                result = json.loads(printed.strip().splitlines()[-1])
            except Exception:
                result = {"stdout": printed[-4000:]}
        out = {
            "ok": True,
            "result": result,
            "stdout": printed[-4000:],
            "row_count": len(rows),
        }
        sys.stdout = orig_stdout
        print(json.dumps(out, ensure_ascii=False, default=_json_default))
        return 0
    except Exception as exc:
        sys.stdout = orig_stdout
        sys.stderr = orig_stderr
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": f"{type(exc).__name__}: {exc}",
                    "stdout": stdout.getvalue()[-2000:],
                    "row_count": len(rows),
                },
                ensure_ascii=False,
            )
        )
        return 1
    finally:
        sys.stdout = orig_stdout
        sys.stderr = orig_stderr


if __name__ == "__main__":
    raise SystemExit(main())
