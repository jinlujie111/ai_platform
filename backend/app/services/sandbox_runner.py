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


def _json_default(value):
    if isinstance(value, (datetime, date, Decimal)):
        return str(value)
    if isinstance(value, (set, tuple)):
        return list(value)
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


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
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}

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
    }
    try:
        exec(code, env, env)  # noqa: S102 — isolated child with restricted builtins
        result = env.get("result")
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
