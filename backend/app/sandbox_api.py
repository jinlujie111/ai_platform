"""Sandbox settings probe API."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .deps_auth import require_usable_user
from .models import User
from .services.sandbox import normalize_sandbox_config, run_sandbox

router = APIRouter(prefix="/api/sandbox", tags=["sandbox"])


class SandboxTestRequest(BaseModel):
    config: dict[str, Any] = Field(default_factory=dict)
    code: str = ""


@router.post("/test")
def test_sandbox(payload: SandboxTestRequest, user: User = Depends(require_usable_user)):
    cfg = normalize_sandbox_config(payload.config)
    cfg["enabled"] = True
    code = (payload.code or "").strip() or (
        "result = {\n"
        "  'cost_sum': round(sum(float(r.get('cost') or 0) for r in rows), 4),\n"
        "  'detail_count': len(rows),\n"
        "}"
    )
    dataset = {
        "source_tool": "sandbox_probe",
        "columns": ["statisMonth", "compCode", "cost"],
        "params": {"statisMonth": "202605", "compCode": "qcc"},
        "row_count": 3,
        "rows": [
            {"statisMonth": "202605", "compCode": "qcc", "cost": 10},
            {"statisMonth": "202605", "compCode": "qcc", "cost": 2.5},
            {"statisMonth": "202605", "compCode": "qcc", "cost": 0.5},
        ],
    }
    try:
        result = run_sandbox(code, dataset, cfg)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    result["message"] = "沙箱探测成功，Agent 查询后可用同一环境做二次计算"
    result["user"] = user.username
    return result
