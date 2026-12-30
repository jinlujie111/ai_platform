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


def _extract_api_calls(flow: list[Any], tool_traces: list[Any]) -> list[dict[str, Any]]:
    """API / datasource calls for list & detail panels (keep each distinct request)."""
    calls: list[dict[str, Any]] = []
    seen: set[str] = set()

    def _push(item: dict[str, Any]) -> None:
        name = str(item.get("datasourceName") or item.get("virtualTable") or item.get("tool") or "").strip()
        url = str(item.get("url") or "").strip()
        ds_id = item.get("datasourceId")
        req = item.get("request") if isinstance(item.get("request"), dict) else {}
        params = item.get("params") if isinstance(item.get("params"), dict) else {}
        try:
            req_key = json.dumps(req or params, ensure_ascii=False, sort_keys=True, default=str)[:240]
        except Exception:
            req_key = str(req or params)[:240]
        key = f"{ds_id}|{name}|{url}|{item.get('tool')}|{req_key}"
        if not name and not url and not req and not params:
            return
        if key in seen:
            return
        seen.add(key)
        calls.append(item)

    for trace in tool_traces:
        if not isinstance(trace, dict):
            continue
        api = trace.get("api") if isinstance(trace.get("api"), dict) else {}
        tool = str(trace.get("tool") or "")
        if not api and tool not in {
            "query_api_datasource",
            "invoke_cli_datasource",
            "run_readonly_sql",
            "list_tables",
            "describe_table",
        }:
            continue
        request = api.get("request") if isinstance(api.get("request"), dict) else {}
        if not request and isinstance(trace.get("arguments"), dict):
            request = {
                k: v
                for k, v in trace["arguments"].items()
                if str(k).lower()
                not in {"token", "password", "api_key", "apikey", "authorization"}
            }
        response = api.get("response") if isinstance(api.get("response"), dict) else None
        if response is None and isinstance(trace.get("result"), dict):
            response = {
                "rowCount": trace["result"].get("row_count"),
                "sampleRows": (trace["result"].get("rows") or [])[:3]
                if isinstance(trace["result"].get("rows"), list)
                else None,
                "message": trace["result"].get("message") or "",
                "code": trace["result"].get("code"),
            }
        _push(
            {
                "tool": tool,
                "ok": bool(trace.get("ok")),
                "durationMs": trace.get("duration_ms"),
                "error": trace.get("error") or "",
                "agentName": trace.get("agentName") or "",
                "datasourceId": api.get("datasourceId"),
                "datasourceName": api.get("datasourceName") or "",
                "datasourceType": api.get("datasourceType") or "",
                "url": api.get("url") or "",
                "method": api.get("method") or "",
                "virtualTable": api.get("virtualTable") or "",
                "rowCount": api.get("rowCount"),
                "params": api.get("params") if isinstance(api.get("params"), dict) else {},
                "request": request,
                "response": response or {},
                "sql": api.get("sql") or "",
                "table": api.get("table") or "",
            }
        )

    for stage in flow:
        if not isinstance(stage, dict):
            continue
        detail = stage.get("detail") if isinstance(stage.get("detail"), dict) else {}
        api = detail.get("api") if isinstance(detail.get("api"), dict) else {}
        if not api:
            continue
        request = api.get("request") if isinstance(api.get("request"), dict) else (
            api.get("params") if isinstance(api.get("params"), dict) else {}
        )
        response = api.get("response") if isinstance(api.get("response"), dict) else {}
        _push(
            {
                "tool": detail.get("tool") or api.get("tool") or "query_api_datasource",
                "ok": (stage.get("status") or "ok") == "ok",
                "durationMs": stage.get("duration_ms"),
                "error": stage.get("error") or "",
                "agentName": detail.get("agentName") or "",
                "datasourceId": api.get("datasourceId"),
                "datasourceName": api.get("datasourceName") or "",
                "datasourceType": api.get("datasourceType") or "",
                "url": api.get("url") or "",
                "method": api.get("method") or "",
                "virtualTable": api.get("virtualTable") or "",
                "rowCount": api.get("rowCount"),
                "params": api.get("params") if isinstance(api.get("params"), dict) else {},
                "request": request,
                "response": response,
            }
        )
    return calls[:50]


def _extract_agents(row: ChatTurnLog, flow: list[Any], tool_traces: list[Any]) -> list[dict[str, Any]]:
    agents: list[dict[str, Any]] = []
    seen: set[str] = set()

    def _push(agent_id: str = "", agent_name: str = "", role: str = "") -> None:
        aid = (agent_id or "").strip()
        name = (agent_name or "").strip() or aid
        if not name:
            return
        key = f"{aid}|{name}|{role}"
        if key in seen:
            return
        seen.add(key)
        agents.append({"id": aid, "name": name, "role": role})

    if row.agent_id or row.agent_name:
        _push(str(row.agent_id or ""), str(row.agent_name or ""), "primary")

    for stage in flow:
        if not isinstance(stage, dict):
            continue
        sid = str(stage.get("id") or "")
        detail = stage.get("detail") if isinstance(stage.get("detail"), dict) else {}
        name = str(detail.get("agentName") or detail.get("agent_name") or "").strip()
        aid = str(detail.get("agentId") or detail.get("agent_id") or "").strip()
        stage_name = str(stage.get("name") or "")
        if sid.startswith("ma_top_manager") or stage_name == "TopManager":
            _push(aid, name or "TopManager", "top_manager")
        elif sid.startswith("ma_domain_supervisor") or stage_name.startswith("DomainSupervisor"):
            _push(aid, name or stage_name or "DomainSupervisor", "domain_supervisor")
        elif sid.startswith("ma_supervisor") or "Supervisor" in stage_name:
            _push(aid, name or stage_name or "Supervisor", "supervisor")
        elif (
            sid.startswith("ma_worker")
            or stage_name.startswith("子 Agent")
            or stage_name.startswith("Agent：")
            or stage_name.startswith("Agent:")
        ):
            label = name
            if not label and "：" in stage_name:
                label = stage_name.split("：", 1)[-1].strip()
            elif not label and ":" in stage_name:
                label = stage_name.split(":", 1)[-1].strip()
            _push(aid, label or stage_name, "worker")
        elif sid.startswith("ma_reduce"):
            _push("", "汇总", "reduce")
        elif sid.startswith("ma_qa"):
            _push("", "质检", "qa")
        elif aid or name:
            _push(aid, name, "worker")

    for trace in tool_traces:
        if not isinstance(trace, dict):
            continue
        aname = str(trace.get("agentName") or trace.get("agent_name") or "").strip()
        if aname:
            _push("", aname, "worker")

    return agents[:20]


def _serialize_summary(row: ChatTurnLog) -> dict[str, Any]:
    flow = _parse_json_list(row.flow_json)
    tool_traces = _parse_json_list(row.tool_traces_json)
    api_calls = _extract_api_calls(flow, tool_traces)
    agents = _extract_agents(row, flow, tool_traces)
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
        "apiCalls": api_calls,
        "agents": agents,
        "createdAt": row.created_at.isoformat() if row.created_at else None,
    }


def _serialize_detail(row: ChatTurnLog) -> dict[str, Any]:
    flow = _parse_json_list(row.flow_json)
    tool_traces = _parse_json_list(row.tool_traces_json)
    summary = _serialize_summary(row)
    return {
        **summary,
        "inputMessage": row.input_message or "",
        "outputAnswer": row.output_answer or "",
        "error": row.error or "",
        "flow": flow,
        "sources": _parse_json_list(row.sources_json),
        "toolTraces": tool_traces,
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
            | (ChatTurnLog.agent_name.like(like))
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
