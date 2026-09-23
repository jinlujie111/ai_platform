"""Compile and run the hybrid Hierarchical LangGraph AgentGraph."""
from __future__ import annotations

from typing import Any, Optional

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from ....models import DataSource
from ...chat_agent import KnowledgeToolRef
from ..domain import group_workers_by_domain, resolve_domain
from ..orchestrator import (
    MultiAgentResult,
    ProgressCallback,
    WorkerSpec,
    _run_single_agent_graph,
)
from .nodes import (
    node_domain_supervisor,
    node_qa,
    node_reduce,
    node_top_manager,
    route_domains,
)
from .runtime import GraphRuntime
from .state import AgentGraphState

_COMPILED = None


def _ensure_worker_domains(workers: list[WorkerSpec]) -> list[WorkerSpec]:
    out: list[WorkerSpec] = []
    for w in workers:
        domain = (w.domain or "").strip() or resolve_domain(None, w.tags)
        if domain != w.domain:
            w = WorkerSpec(
                id=w.id,
                name=w.name,
                description=w.description,
                tags=list(w.tags or []),
                domain=domain,
                knowledge_base_ids=list(w.knowledge_base_ids or []),
                data_source_ids=list(w.data_source_ids or []),
                skills_context=w.skills_context or "",
                tool_config=dict(w.tool_config or {}),
                mcp_servers=list(w.mcp_servers or []),
            )
        out.append(w)
    return out


def build_graph(checkpointer: MemorySaver | None = None):
    builder = StateGraph(AgentGraphState)
    builder.add_node("top_manager", node_top_manager)
    builder.add_node("domain_supervisor", node_domain_supervisor)
    builder.add_node("reduce", node_reduce)
    builder.add_node("qa", node_qa)

    builder.add_edge(START, "top_manager")
    builder.add_conditional_edges("top_manager", route_domains, ["domain_supervisor"])
    builder.add_edge("domain_supervisor", "reduce")
    builder.add_edge("reduce", "qa")
    builder.add_edge("qa", END)

    return builder.compile(checkpointer=checkpointer or MemorySaver())


def get_compiled_graph():
    global _COMPILED
    if _COMPILED is None:
        _COMPILED = build_graph()
    return _COMPILED


async def run_agent_graph_langgraph(
    *,
    db: Session,
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    message: str,
    history: list[dict[str, str]] | None,
    system_context: str,
    datasources: list[DataSource],
    knowledge_refs: list[KnowledgeToolRef],
    workers: list[WorkerSpec],
    enabled_tools: list[str] | None = None,
    sandbox_config: dict[str, Any] | None = None,
    user_id: int | None = None,
    request_id: str = "",
    is_admin: bool = False,
    use_gateway: bool = False,
    on_progress: Optional[ProgressCallback] = None,
    triage=None,
    skip_qa: bool = False,
) -> MultiAgentResult:
    """Hierarchical TopManager → DomainSupervisor(s) → Reduce → QA via LangGraph."""
    if len(workers) < 1:
        raise ValueError("AgentGraph 至少需要 1 个 Agent")

    workers = _ensure_worker_domains(workers)

    # Keep single-agent latency path identical to legacy one-node graph.
    if len(workers) == 1:
        result = await _run_single_agent_graph(
            db=db,
            provider=provider,
            model=model,
            api_key=api_key,
            base_url=base_url,
            message=message,
            history=history,
            system_context=system_context,
            datasources=datasources,
            knowledge_refs=knowledge_refs,
            worker=workers[0],
            enabled_tools=enabled_tools,
            sandbox_config=sandbox_config,
            user_id=user_id,
            request_id=request_id,
            is_admin=is_admin,
            use_gateway=use_gateway,
            on_progress=on_progress,
        )
        result.plan = dict(result.plan or {})
        result.plan["backend"] = "langgraph"
        # Keep single-node architecture label for API compatibility.
        result.plan.setdefault("architecture", "agentgraph")
        if triage is not None:
            result.plan["triage"] = triage.to_dict()
        return result

    by_domain = group_workers_by_domain(workers)
    runtime = GraphRuntime(
        db=db,
        provider=provider,
        model=model,
        api_key=api_key,
        base_url=base_url,
        message=message,
        history=history,
        system_context=system_context,
        datasources=datasources,
        knowledge_refs=knowledge_refs,
        workers=workers,
        workers_by_domain=by_domain,
        enabled_tools=enabled_tools,
        sandbox_config=dict(sandbox_config or {}),
        user_id=user_id,
        request_id=request_id,
        is_admin=is_admin,
        use_gateway=use_gateway,
        on_progress=on_progress,
        skip_qa=skip_qa,
    )

    graph = get_compiled_graph()
    thread_id = request_id or f"agent-graph-{id(runtime)}"
    final_state = await graph.ainvoke(
        {
            "message": message,
            "history": list(history or []),
            "selected_domains": [],
            "merge_instruction": "",
            "domain_results": [],
            "worker_results": [],
            "flow": [],
            "tool_traces": [],
            "answer": "",
            "qa": {},
            "plan": {},
        },
        config={
            "configurable": {
                "runtime": runtime,
                "thread_id": thread_id,
            }
        },
    )

    plan = dict(final_state.get("plan") or {})
    plan.setdefault("architecture", "hierarchical")
    plan.setdefault("backend", "langgraph")
    plan["mode"] = "hierarchical"
    plan["merge_instruction"] = final_state.get("merge_instruction") or plan.get("merge_instruction") or ""
    # Flatten domain tasks for UI compatibility
    tasks: list[dict[str, Any]] = []
    domains_plan = plan.get("domains") if isinstance(plan.get("domains"), dict) else {}
    for domain, dplan in domains_plan.items():
        if isinstance(dplan, dict):
            for t in dplan.get("tasks") or []:
                if isinstance(t, dict):
                    item = dict(t)
                    item.setdefault("domain", domain)
                    tasks.append(item)
    if tasks:
        plan["tasks"] = tasks
    if triage is not None:
        plan["triage"] = triage.to_dict()

    return MultiAgentResult(
        answer=str(final_state.get("answer") or ""),
        tool_traces=list(final_state.get("tool_traces") or []),
        flow=list(final_state.get("flow") or []),
        plan=plan,
        worker_results=list(final_state.get("worker_results") or []),
        qa=dict(final_state.get("qa") or {"pass": True, "issues": [], "skipped": True}),
    )
