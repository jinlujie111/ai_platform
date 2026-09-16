"""APIs for chat turn flow logs (list + detail for sequence visualization)."""
from __future__ import annotations

import json
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import get_db
from .deps_auth import require_usable_user
from .models import ChatTurnLog, User

router = APIRouter(prefix="/api/chat-logs", tags=["chat-logs"])


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _is_admin(user: User) -> bool:
    return (user.role or "").strip().lower() == "admin"


def _serialize_summary(row: ChatTurnLog) -> dict[str, Any]:
    flow = _parse_json_list(row.flow_json)
    return {
        "id": row.id,
        "requestId": row.request_id,
        "conversationId": row.conversation_id,
        "userId": row.user_id,
        "username": row.username,
        "inputPreview": (row.input_message or "")[:160],
        "outputPreview": (row.output_answer or "")[:160],
        "totalDurationMs": int(row.total_duration_ms or 0),
        "status": row.status,
        "model": row.model,
        "provider": row.provider,
        "agentId": row.agent_id,
        "agentName": row.agent_name,
        "path": row.path,
        "stageCount": len(flow),
        "createdAt": row.created_at.isoformat() if row.created_at else None,
    }


def _serialize_detail(row: ChatTurnLog) -> dict[str, Any]:
    flow = _parse_json_list(row.flow_json)
    return {
        **_serialize_summary(row),
        "inputMessage": row.input_message or "",
        "outputAnswer": row.output_answer or "",
        "error": row.error or "",
        "flow": flow,
        "sources": _parse_json_list(row.sources_json),
        "toolTraces": _parse_json_list(row.tool_traces_json),
    }


@router.get("")
def list_chat_logs(
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    conversation_id: Optional[str] = Query(default=None, alias="conversationId"),
    username: Optional[str] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
):
    stmt = select(ChatTurnLog).order_by(ChatTurnLog.id.desc())
    if not _is_admin(user):
        stmt = stmt.where(ChatTurnLog.user_id == user.id)
    else:
        if username:
            stmt = stmt.where(ChatTurnLog.username == username.strip())
    if conversation_id:
        stmt = stmt.where(ChatTurnLog.conversation_id == conversation_id.strip())
    if status:
        stmt = stmt.where(ChatTurnLog.status == status.strip())
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            (ChatTurnLog.input_message.like(like))
            | (ChatTurnLog.output_answer.like(like))
            | (ChatTurnLog.conversation_id.like(like))
            | (ChatTurnLog.request_id.like(like))
        )
    rows = db.scalars(stmt.offset(offset).limit(limit)).all()
    return {"items": [_serialize_summary(r) for r in rows], "limit": limit, "offset": offset}


@router.get("/{log_id}")
def get_chat_log(
    log_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    row = db.get(ChatTurnLog, log_id)
    if not row:
        raise HTTPException(status_code=404, detail="日志不存在")
    if not _is_admin(user) and row.user_id != user.id:
        raise HTTPException(status_code=403, detail="无权查看该日志")
    return _serialize_detail(row)
