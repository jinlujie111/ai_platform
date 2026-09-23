"""Per-turn chat flow tracing: stage timings for observability."""
from __future__ import annotations

import json
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Generator, Optional

from sqlalchemy.orm import Session

from ..models import ChatTurnLog

INPUT_MAX_CHARS = 8000
OUTPUT_MAX_CHARS = 50000
DETAIL_MAX_CHARS = 16000

ProgressCallback = Callable[[dict[str, Any]], None]


def _clip(text: str, limit: int) -> str:
    value = text or ""
    if len(value) <= limit:
        return value
    return value[: limit - 1] + "…"


def _safe_detail(detail: Any) -> dict[str, Any]:
    if detail is None:
        return {}
    if isinstance(detail, dict):
        raw = detail
    else:
        raw = {"value": detail}
    try:
        encoded = json.dumps(raw, ensure_ascii=False, default=str)
    except Exception:
        return {"note": "detail_serialize_failed"}
    if len(encoded) <= DETAIL_MAX_CHARS:
        return raw
    return {"truncated": True, "preview": encoded[: DETAIL_MAX_CHARS - 1] + "…"}


@dataclass
class TraceCollector:
    """Collect ordered stages with wall-clock durations."""

    stages: list[dict[str, Any]] = field(default_factory=list)
    on_event: Optional[ProgressCallback] = None
    _open: dict[str, float] = field(default_factory=dict)
    _pending_detail: dict[str, dict[str, Any]] = field(default_factory=dict)
    _pending_name: dict[str, str] = field(default_factory=dict)
    _seq: int = 0

    def _emit(self, payload: dict[str, Any]) -> None:
        if not self.on_event:
            return
        try:
            self.on_event(payload)
        except Exception:
            pass

    def start(self, stage_id: str, name: str = "", detail: Optional[dict[str, Any]] = None) -> None:
        self._open[stage_id] = time.perf_counter()
        label = (name or stage_id or "").strip() or stage_id
        self._pending_name[stage_id] = label
        if detail:
            self._pending_detail[stage_id] = dict(detail)
        self._emit(
            {
                "type": "stage",
                "action": "start",
                "id": stage_id,
                "name": label,
                "running": True,
                "detail": _safe_detail(detail),
            }
        )

    def end(
        self,
        stage_id: str,
        *,
        name: str,
        status: str = "ok",
        detail: Optional[dict[str, Any]] = None,
        error: str = "",
    ) -> dict[str, Any]:
        t0 = self._open.pop(stage_id, None)
        pending_detail = self._pending_detail.pop(stage_id, None)
        pending_name = self._pending_name.pop(stage_id, "")
        duration_ms = int((time.perf_counter() - t0) * 1000) if t0 is not None else 0
        merged: dict[str, Any] = {}
        if isinstance(pending_detail, dict):
            merged.update(pending_detail)
        if detail:
            merged.update(detail)
        label = (name or pending_name or stage_id or "").strip() or stage_id
        self._seq += 1
        stage = {
            "seq": self._seq,
            "id": stage_id,
            "name": label,
            "duration_ms": max(0, duration_ms),
            "status": status or "ok",
            "error": (error or "")[:500],
            "detail": _safe_detail(merged),
        }
        self.stages.append(stage)
        self._emit(
            {
                "type": "stage",
                "action": "end",
                "running": False,
                **stage,
            }
        )
        return stage

    @contextmanager
    def span(
        self,
        stage_id: str,
        name: str,
        detail: Optional[dict[str, Any]] = None,
    ) -> Generator[dict[str, Any], None, None]:
        bag: dict[str, Any] = {"status": "ok", "error": "", "detail": dict(detail or {})}
        self.start(stage_id, name, bag["detail"])
        try:
            yield bag
        except Exception as exc:
            bag["status"] = "error"
            bag["error"] = str(exc) or type(exc).__name__
            self.end(
                stage_id,
                name=name,
                status="error",
                detail=bag.get("detail"),
                error=bag["error"],
            )
            raise
        else:
            self.end(
                stage_id,
                name=name,
                status=str(bag.get("status") or "ok"),
                detail=bag.get("detail"),
                error=str(bag.get("error") or ""),
            )

    def total_duration_ms(self) -> int:
        return int(sum(int(s.get("duration_ms") or 0) for s in self.stages))

    def to_list(self) -> list[dict[str, Any]]:
        return list(self.stages)


def persist_chat_turn_log(
    db: Session,
    *,
    trace: TraceCollector,
    user_id: int | None,
    username: str,
    conversation_id: str,
    request_id: str,
    input_message: str,
    output_answer: str,
    status: str = "ok",
    error: str = "",
    model: str = "",
    provider: str = "",
    agent_id: str = "",
    agent_name: str = "",
    path: str = "plain",
    sources: list | None = None,
    tool_traces: list | None = None,
    total_duration_ms: int | None = None,
) -> ChatTurnLog | None:
    """Write one turn log. Never raises into the chat path."""
    try:
        wall = total_duration_ms
        if wall is None:
            wall = trace.total_duration_ms()
        flow = trace.to_list()
        row = ChatTurnLog(
            request_id=request_id or "",
            conversation_id=(conversation_id or "")[:120],
            user_id=user_id,
            username=(username or "")[:64],
            input_message=_clip(input_message, INPUT_MAX_CHARS),
            output_answer=_clip(output_answer, OUTPUT_MAX_CHARS),
            flow_json=json.dumps(flow, ensure_ascii=False, default=str),
            total_duration_ms=int(wall or 0),
            status=(status or "ok")[:32],
            error=_clip(error or "", 2000),
            model=(model or "")[:200],
            provider=(provider or "")[:64],
            agent_id=(agent_id or "")[:120],
            agent_name=(agent_name or "")[:200],
            path=(path or "plain")[:32],
            sources_json=json.dumps(
                [
                    {
                        "knowledge_base_name": s.get("knowledge_base_name"),
                        "score": s.get("score"),
                        "document": s.get("document") or s.get("filename") or "",
                    }
                    for s in (sources or [])[:20]
                    if isinstance(s, dict)
                ],
                ensure_ascii=False,
                default=str,
            ),
            tool_traces_json=json.dumps(
                [
                    {
                        "tool": t.get("tool"),
                        "ok": t.get("ok"),
                        "error": t.get("error") or "",
                        "duration_ms": t.get("duration_ms"),
                        "arguments": t.get("arguments") if isinstance(t.get("arguments"), dict) else None,
                        "api": t.get("api") if isinstance(t.get("api"), dict) else None,
                        "result": t.get("result") if isinstance(t.get("result"), (dict, list)) else None,
                        "agentName": t.get("agentName") or t.get("agent_name") or "",
                        "taskId": t.get("taskId") or t.get("task_id") or "",
                    }
                    for t in (tool_traces or [])[:50]
                    if isinstance(t, dict)
                ],
                ensure_ascii=False,
                default=str,
            ),
            created_at=datetime.now(timezone.utc),
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return row
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return None
