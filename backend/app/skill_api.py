"""Skill utility APIs (prompt optimize, etc.)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .database import get_db
from .deps_auth import require_usable_user
from .models import User
from .services.skill_prompt_optimize import optimize_skill_prompt

router = APIRouter(prefix="/api/skills", tags=["skills"])


class OptimizeSkillPromptRequest(BaseModel):
    name: str = ""
    description: str = ""
    draft: str = Field(..., description="用户草稿或问题描述")


@router.post("/optimize-prompt")
async def optimize_prompt(
    body: OptimizeSkillPromptRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    """Rewrite a rough skill draft into structured execution instructions."""
    try:
        result = await optimize_skill_prompt(
            db,
            name=body.name,
            description=body.description,
            draft=body.draft,
            user_id=user.id,
            is_admin=(user.role == "admin"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"AI 优化失败：{exc}") from exc
    return {"ok": True, **result}
