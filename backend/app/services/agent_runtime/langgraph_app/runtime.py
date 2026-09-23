"""Shared runtime context for LangGraph AgentGraph nodes."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from sqlalchemy.orm import Session

from ....models import DataSource
from ...chat_agent import KnowledgeToolRef
from ..orchestrator import ProgressCallback, WorkerSpec


@dataclass
class GraphRuntime:
    db: Session
    provider: str
    model: str
    api_key: str
    base_url: str
    message: str
    history: list[dict[str, str]] | None
    system_context: str
    datasources: list[DataSource]
    knowledge_refs: list[KnowledgeToolRef]
    workers: list[WorkerSpec]
    workers_by_domain: dict[str, list[WorkerSpec]]
    enabled_tools: list[str] | None = None
    sandbox_config: dict[str, Any] = field(default_factory=dict)
    user_id: int | None = None
    request_id: str = ""
    is_admin: bool = False
    use_gateway: bool = False
    on_progress: Optional[ProgressCallback] = None
    skip_qa: bool = False
