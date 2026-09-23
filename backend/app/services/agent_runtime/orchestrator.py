"""Multi-agent orchestrator: plan → execute DAG → reduce → QA."""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from sqlalchemy.orm import Session

from ...models import DataSource
from ..chat_agent import KnowledgeToolRef, McpToolRef, run_tool_chat
from .plan import (
    ExecutionPlan,
    SubTask,
    TriageDecision,
    apply_triage_to_workers,
    heuristic_triage,
    parse_plan,
    parse_qa,
    parse_triage,
    qa_prompt,
    reduce_prompt,
    select_agents_for_message,
    supervisor_prompt,
    triage_prompt,
)

ProgressCallback = Callable[[dict[str, Any]], None]


@dataclass
class WorkerSpec:
    id: str
    name: str
    description: str = ""
    tags: list[str] = field(default_factory=list)
    domain: str = ""
    knowledge_base_ids: list[int] = field(default_factory=list)
    data_source_ids: list[int] = field(default_factory=list)
    skills_context: str = ""
    tool_config: dict[str, Any] = field(default_factory=dict)
    mcp_servers: list[McpToolRef] = field(default_factory=list)


@dataclass
class MultiAgentResult:
    answer: str
    tool_traces: list[dict[str, Any]]
    flow: list[dict[str, Any]]
    plan: dict[str, Any]
    worker_results: list[dict[str, Any]]
    qa: dict[str, Any]


def _clip(text: str, limit: int = 6000) -> str:
    value = text or ""
    if len(value) <= limit:
        return value
    return value[: limit - 1] + "…"


def _worker_catalog(workers: list[WorkerSpec]) -> list[dict[str, Any]]:
    return [
        {
            "id": w.id,
            "name": w.name,
            "description": w.description,
            "tags": w.tags,
            "skills_context": (w.skills_context or "")[:800],
        }
        for w in workers
    ]


async def resolve_triage(
    *,
    db: Session,
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    message: str,
    history: list[dict[str, str]] | None,
    workers: list[WorkerSpec],
    user_id: int | None = None,
    request_id: str = "",
    is_admin: bool = False,
    use_gateway: bool = False,
) -> TriageDecision:
    """Decide plain / single / multi before entering AgentGraph.

    High-confidence heuristics skip the LLM; unclear turns ask a light triage LLM.
    """
    catalog = _worker_catalog(workers)
    hint = heuristic_triage(message, catalog, history=history)
    if hint.confidence == "high":
        return hint
    if not catalog:
        return hint

    sys_p, user_p = triage_prompt(catalog, message, history=history, hint=hint)
    try:
        text = await _llm_text(
            db=db,
            provider=provider,
            model=model,
            api_key=api_key,
            base_url=base_url,
            system=sys_p,
            message=user_p,
            user_id=user_id,
            request_id=request_id,
            is_admin=is_admin,
            use_gateway=use_gateway,
            source="agent_triage",
        )
        return parse_triage(text, catalog, fallback=hint)
    except Exception:
        return TriageDecision(
            hint.mode,
            hint.agent_ids,
            (hint.reason or "分流") + "（大模型分流失败，沿用启发式）",
            "fallback",
            "low",
        )


async def _llm_text(
    *,
    db: Session,
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    system: str,
    message: str,
    user_id: int | None,
    request_id: str,
    is_admin: bool,
    use_gateway: bool,
    source: str = "multi_agent",
) -> str:
    from ...gateway.service import chat_text as gateway_chat_text

    return await gateway_chat_text(
        db,
        provider=provider,
        model=model,
        api_key=api_key,
        base_url=base_url,
        message=message,
        history=None,
        system_context=system,
        user_id=user_id,
        source=source,
        request_id=request_id,
        is_admin=is_admin,
        use_gateway=use_gateway,
    )


def _emit(on_progress: Optional[ProgressCallback], payload: dict[str, Any]) -> None:
    if not on_progress:
        return
    try:
        on_progress(payload)
    except Exception:
        pass


def _stage(
    flow: list[dict[str, Any]],
    *,
    stage_id: str,
    name: str,
    status: str,
    started: float,
    detail: Optional[dict[str, Any]] = None,
    error: str = "",
    on_progress: Optional[ProgressCallback] = None,
) -> None:
    duration_ms = int((time.perf_counter() - started) * 1000)
    item = {
        "id": stage_id,
        "name": name,
        "status": status,
        "duration_ms": duration_ms,
        "detail": detail or {},
        "error": error or "",
    }
    flow.append(item)
    _emit(
        on_progress,
        {
            "type": "stage",
            "action": "end",
            "id": stage_id,
            "name": name,
            "running": False,
            "status": status,
            "duration_ms": duration_ms,
            "detail": detail or {},
            "error": error or "",
        },
    )


def topo_waves(tasks: list[SubTask]) -> list[list[SubTask]]:
    """Return execution waves respecting depends_on (Kahn-style)."""
    remaining = {t.id: t for t in tasks}
    done: set[str] = set()
    waves: list[list[SubTask]] = []
    guard = 0
    while remaining and guard < len(tasks) + 2:
        guard += 1
        ready = [
            t
            for t in remaining.values()
            if all(dep in done for dep in t.depends_on)
        ]
        if not ready:
            # cycle / bad deps — run leftovers serially
            ready = list(remaining.values())
            waves.append(ready)
            break
        waves.append(ready)
        for t in ready:
            done.add(t.id)
            remaining.pop(t.id, None)
    return waves


def _filter_knowledge(all_refs: list[KnowledgeToolRef], ids: list[int]) -> list[KnowledgeToolRef]:
    if not ids:
        return list(all_refs)
    allow = {int(x) for x in ids}
    return [ref for ref in all_refs if int(ref.id) in allow]


async def run_worker(
    *,
    task: SubTask,
    worker: WorkerSpec,
    prior_notes: str,
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    history: list[dict[str, str]] | None,
    base_system_context: str,
    datasource_ids: list[int],
    knowledge_refs: list[KnowledgeToolRef],
    enabled_tools: list[str] | None,
    user_id: int | None,
    request_id: str,
    is_admin: bool,
    use_gateway: bool,
    sandbox_config: dict[str, Any],
) -> dict[str, Any]:
    """Execute one worker via run_tool_chat (RAG / SQL / MCP / sandbox stay here)."""
    from ...database import SessionLocal
    from ..chat_trace import TraceCollector

    policy = worker.tool_config or {}
    tools_enabled = policy.get("enabled", True) is not False
    max_rounds = int(policy.get("maxRounds") or policy.get("max_rounds") or 6)
    allow_pipeline = bool(policy.get("allowPipeline") or policy.get("allow_pipeline"))
    allow_mcp = bool(policy.get("allowMcp") or policy.get("allow_mcp"))
    allow_sandbox = policy.get("allowSandbox", policy.get("allow_sandbox", True)) is not False

    wanted_ds_ids = worker.data_source_ids or datasource_ids
    krefs = _filter_knowledge(knowledge_refs, worker.knowledge_base_ids)
    mcp = worker.mcp_servers if allow_mcp else []

    role_bits = [
        f"你是子 Agent「{worker.name}」。",
        f"职责：{worker.description or '完成分配给你的子任务'}。",
        "只处理与本任务相关的内容；不要越权回答其他 Agent 的职责范围。",
        "结论必须基于工具返回或给定上下文；没有证据时明确说明。",
    ]
    if worker.skills_context:
        role_bits.append(worker.skills_context)
    if prior_notes:
        role_bits.append("## 前置子任务结论（供参考）\n" + prior_notes)

    system_context = "\n\n".join(
        part for part in [base_system_context, "\n".join(role_bits)] if part
    ).strip()
    message = (
        f"【子任务 {task.id}】\n"
        f"目标：{task.goal}\n"
        f"请完成该目标并给出可核验的结论。"
    )

    started = time.perf_counter()
    worker_db = SessionLocal()
    worker_trace = TraceCollector()
    try:
        ds_rows: list[DataSource] = []
        for ds_id in wanted_ds_ids:
            row = worker_db.get(DataSource, int(ds_id))
            if row is not None:
                ds_rows.append(row)

        if tools_enabled and (ds_rows or krefs or mcp or allow_pipeline or allow_sandbox):
            answer, traces = await run_tool_chat(
                provider=provider,
                model=model,
                api_key=api_key,
                base_url=base_url,
                message=message,
                history=history,
                system_context=system_context,
                datasources=ds_rows,
                enabled_tools=enabled_tools,
                max_rounds=max_rounds,
                db=worker_db,
                knowledge_refs=krefs,
                mcp_servers=mcp,
                allow_pipeline=allow_pipeline,
                allow_mcp=allow_mcp,
                allow_sandbox=allow_sandbox,
                sandbox_config=sandbox_config,
                agent_tags=worker.tags,
                user_id=user_id,
                request_id=request_id,
                is_admin=is_admin,
                use_gateway=use_gateway,
                trace=worker_trace,
            )
        else:
            answer = await _llm_text(
                db=worker_db,
                provider=provider,
                model=model,
                api_key=api_key,
                base_url=base_url,
                system=system_context,
                message=message,
                user_id=user_id,
                request_id=request_id,
                is_admin=is_admin,
                use_gateway=use_gateway,
                source="multi_agent_worker",
            )
            traces = []
        inner_flow = []
        for stage in worker_trace.to_list():
            if not isinstance(stage, dict):
                continue
            item = dict(stage)
            sid = str(item.get("id") or "step")
            item["id"] = f"ma_worker_{task.id}__{sid}"
            detail = dict(item.get("detail") or {})
            detail.setdefault("agentName", worker.name)
            detail.setdefault("agentId", worker.id)
            detail.setdefault("taskId", task.id)
            detail["architecture"] = "agentgraph"
            item["detail"] = detail
            inner_flow.append(item)
        return {
            "task_id": task.id,
            "agent_id": worker.id,
            "agent_name": worker.name,
            "goal": task.goal,
            "answer": answer or "",
            "tool_traces": traces or [],
            "inner_flow": inner_flow,
            "status": "ok",
            "duration_ms": int((time.perf_counter() - started) * 1000),
            "error": "",
        }
    except Exception as exc:
        return {
            "task_id": task.id,
            "agent_id": worker.id,
            "agent_name": worker.name,
            "goal": task.goal,
            "answer": "",
            "tool_traces": [],
            "inner_flow": [],
            "status": "error",
            "duration_ms": int((time.perf_counter() - started) * 1000),
            "error": str(exc) or "worker failed",
        }
    finally:
        worker_db.close()


def _append_inner_flow(flow: list[dict[str, Any]], worker_result: dict[str, Any]) -> None:
    for stage in worker_result.get("inner_flow") or []:
        if isinstance(stage, dict):
            flow.append(dict(stage))


async def run_agent_graph(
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
    triage: TriageDecision | None = None,
) -> MultiAgentResult:
    """AgentGraph after triage: 1 worker → single node; 2+ → hierarchical / Supervisor DAG.

    Backend selected via AGENT_GRAPH_BACKEND=langgraph|legacy (default: langgraph).
    Callers should run `resolve_triage` first and pass filtered workers + triage meta.
    """
    if len(workers) < 1:
        raise ValueError("AgentGraph 至少需要 1 个 Agent")

    backend = _agent_graph_backend()
    if backend == "langgraph":
        try:
            from .langgraph_app import run_agent_graph_langgraph
        except ImportError:
            pass
        else:
            return await run_agent_graph_langgraph(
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
                enabled_tools=enabled_tools,
                sandbox_config=sandbox_config,
                user_id=user_id,
                request_id=request_id,
                is_admin=is_admin,
                use_gateway=use_gateway,
                on_progress=on_progress,
                triage=triage,
            )

    return await _run_agent_graph_legacy(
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
        enabled_tools=enabled_tools,
        sandbox_config=sandbox_config,
        user_id=user_id,
        request_id=request_id,
        is_admin=is_admin,
        use_gateway=use_gateway,
        on_progress=on_progress,
        triage=triage,
    )


def _agent_graph_backend() -> str:
    import os

    value = str(os.getenv("AGENT_GRAPH_BACKEND") or "langgraph").strip().lower()
    if value in {"legacy", "classic", "flat"}:
        return "legacy"
    return "langgraph"


async def _run_agent_graph_legacy(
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
    triage: TriageDecision | None = None,
) -> MultiAgentResult:
    """Flat Supervisor → DAG (pre-LangGraph path)."""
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
    else:
        result = await run_multi_agent(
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
            enabled_tools=enabled_tools,
            sandbox_config=sandbox_config,
            user_id=user_id,
            request_id=request_id,
            is_admin=is_admin,
            use_gateway=use_gateway,
            on_progress=on_progress,
            skip_qa=False,
        )

    result.plan = dict(result.plan or {})
    result.plan.setdefault("backend", "legacy")
    if triage is not None:
        result.plan["triage"] = triage.to_dict()
    return result


async def _run_single_agent_graph(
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
    worker: WorkerSpec,
    enabled_tools: list[str] | None,
    sandbox_config: dict[str, Any] | None,
    user_id: int | None,
    request_id: str,
    is_admin: bool,
    use_gateway: bool,
    on_progress: Optional[ProgressCallback],
) -> MultiAgentResult:
    """One-node AgentGraph: plan(fixed) → worker → reduce(passthrough)."""
    flow: list[dict[str, Any]] = []
    all_traces: list[dict[str, Any]] = []
    sandbox_config = dict(sandbox_config or {})
    task = SubTask(
        id="t1",
        agent_id=worker.id,
        agent_name=worker.name,
        goal=message,
        depends_on=[],
    )

    t0 = time.perf_counter()
    _emit(
        on_progress,
        {
            "type": "stage",
            "action": "start",
            "id": "ma_supervisor",
            "name": "AgentGraph 编排",
            "running": True,
        },
    )
    _stage(
        flow,
        stage_id="ma_supervisor",
        name="AgentGraph 编排",
        status="ok",
        started=t0,
        detail={
            "mode": "single",
            "architecture": "agentgraph",
            "agentName": "Supervisor",
            "taskCount": 1,
            "tasks": [{"id": "t1", "agent": worker.name, "goal": message, "depends_on": []}],
        },
        on_progress=on_progress,
    )

    stage_worker = "ma_worker_t1"
    _emit(
        on_progress,
        {
            "type": "stage",
            "action": "start",
            "id": stage_worker,
            "name": f"Agent：{worker.name}",
            "running": True,
            "detail": {"taskId": "t1", "goal": message, "architecture": "agentgraph"},
        },
    )
    tw = time.perf_counter()
    result = await run_worker(
        task=task,
        worker=worker,
        prior_notes="",
        provider=provider,
        model=model,
        api_key=api_key,
        base_url=base_url,
        history=history,
        base_system_context=system_context,
        datasource_ids=[int(ds.id) for ds in datasources],
        knowledge_refs=knowledge_refs,
        enabled_tools=enabled_tools,
        user_id=user_id,
        request_id=request_id,
        is_admin=is_admin,
        use_gateway=use_gateway,
        sandbox_config=sandbox_config,
    )
    for tr in result.get("tool_traces") or []:
        if isinstance(tr, dict):
            enriched = dict(tr)
            enriched.setdefault("agentName", worker.name)
            enriched.setdefault("taskId", "t1")
            all_traces.append(enriched)
    _append_inner_flow(flow, result)
    _stage(
        flow,
        stage_id=stage_worker,
        name=f"Agent：{worker.name}",
        status=result.get("status") or "ok",
        started=tw,
        detail={
            "taskId": "t1",
            "goal": message,
            "agentId": worker.id,
            "agentName": worker.name,
            "architecture": "agentgraph",
            "answerPreview": _clip(str(result.get("answer") or ""), 500),
        },
        error=str(result.get("error") or ""),
        on_progress=on_progress,
    )

    answer = str(result.get("answer") or "")
    t_reduce = time.perf_counter()
    _emit(
        on_progress,
        {"type": "stage", "action": "start", "id": "ma_reduce", "name": "汇总", "running": True},
    )
    _stage(
        flow,
        stage_id="ma_reduce",
        name="汇总",
        status="ok",
        started=t_reduce,
        detail={
            "mode": "passthrough",
            "architecture": "agentgraph",
            "preview": _clip(answer, 400),
        },
        on_progress=on_progress,
    )

    return MultiAgentResult(
        answer=answer,
        tool_traces=all_traces,
        flow=flow,
        plan={
            "mode": "single",
            "architecture": "agentgraph",
            "merge_instruction": "单 Agent 直出",
            "tasks": [
                {
                    "id": "t1",
                    "agent_id": worker.id,
                    "agent_name": worker.name,
                    "goal": message,
                    "depends_on": [],
                }
            ],
        },
        worker_results=[result],
        qa={"pass": True, "issues": [], "skipped": True, "architecture": "agentgraph"},
    )


async def run_multi_agent(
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
    skip_qa: bool = False,
) -> MultiAgentResult:
    """Supervisor → DAG workers → reduce → optional QA."""
    if len(workers) < 1:
        raise ValueError("multi-agent 至少需要 1 个子 Agent")

    flow: list[dict[str, Any]] = []
    all_traces: list[dict[str, Any]] = []
    sandbox_config = dict(sandbox_config or {})
    worker_map = {w.id: w for w in workers}
    agent_catalog = [
        {
            "id": w.id,
            "name": w.name,
            "description": w.description,
            "tags": w.tags,
            # Help deterministic routing when Agent name is opaque (e.g. "ok agent").
            "skills_context": (w.skills_context or "")[:800],
        }
        for w in workers
    ]

    # ----- Supervisor -----
    stage_id = "ma_supervisor"
    _emit(
        on_progress,
        {"type": "stage", "action": "start", "id": stage_id, "name": "Supervisor 拆任务", "running": True},
    )
    t0 = time.perf_counter()
    sys_p, user_p = supervisor_prompt(agent_catalog, message, history=history)
    try:
        plan_text = await _llm_text(
            db=db,
            provider=provider,
            model=model,
            api_key=api_key,
            base_url=base_url,
            system=sys_p,
            message=user_p,
            user_id=user_id,
            request_id=request_id,
            is_admin=is_admin,
            use_gateway=use_gateway,
            source="multi_agent_supervisor",
        )
        plan = parse_plan(
            plan_text,
            agents=agent_catalog,
            user_message=message,
            history=history,
        )
        _stage(
            flow,
            stage_id=stage_id,
            name="Supervisor 拆任务",
            status="ok",
            started=t0,
            detail={
                "mode": plan.mode_hint,
                "agentName": "Supervisor",
                "taskCount": len(plan.tasks),
                "tasks": [
                    {
                        "id": t.id,
                        "agent": t.agent_name,
                        "goal": t.goal,
                        "depends_on": t.depends_on,
                    }
                    for t in plan.tasks
                ],
            },
            on_progress=on_progress,
        )
    except Exception as exc:
        _stage(
            flow,
            stage_id=stage_id,
            name="Supervisor 拆任务",
            status="error",
            started=t0,
            error=str(exc),
            detail={"agentName": "Supervisor"},
            on_progress=on_progress,
        )
        # Fallback: relevance pick — never fan-out to every Agent.
        picked = select_agents_for_message(message, agent_catalog, history=history)
        picked_workers = [
            worker_map[str(a.get("id"))]
            for a in picked
            if str(a.get("id") or "") in worker_map
        ] or list(workers[:1])
        plan = ExecutionPlan(
            mode_hint="serial",
            tasks=[
                SubTask(
                    id=f"t{i + 1}",
                    agent_id=w.id,
                    agent_name=w.name,
                    goal=message,
                    depends_on=[],
                )
                for i, w in enumerate(picked_workers)
            ],
            merge_instruction="汇总相关 Agent 结论。",
            raw={"fallback": True, "error": str(exc)},
        )

    # ----- Workers (waves) -----
    results_by_id: dict[str, dict[str, Any]] = {}
    waves = topo_waves(plan.tasks)
    for wave_idx, wave in enumerate(waves):
        async def _one(task: SubTask) -> dict[str, Any]:
            worker = worker_map.get(task.agent_id) or next(
                (w for w in workers if w.name == task.agent_name), workers[0]
            )
            prior_parts = []
            for dep in task.depends_on:
                prev = results_by_id.get(dep)
                if not prev:
                    continue
                prior_parts.append(
                    f"- [{prev.get('agent_name')}] {prev.get('goal')}\n{_clip(str(prev.get('answer') or ''), 2500)}"
                )
            stage_worker = f"ma_worker_{task.id}"
            _emit(
                on_progress,
                {
                    "type": "stage",
                    "action": "start",
                    "id": stage_worker,
                    "name": f"子 Agent：{worker.name}",
                    "running": True,
                    "detail": {"taskId": task.id, "goal": task.goal, "wave": wave_idx + 1},
                },
            )
            tw = time.perf_counter()
            result = await run_worker(
                task=task,
                worker=worker,
                prior_notes="\n\n".join(prior_parts),
                provider=provider,
                model=model,
                api_key=api_key,
                base_url=base_url,
                history=history,
                base_system_context=system_context,
                datasource_ids=[int(ds.id) for ds in datasources],
                knowledge_refs=knowledge_refs,
                enabled_tools=enabled_tools,
                user_id=user_id,
                request_id=request_id,
                is_admin=is_admin,
                use_gateway=use_gateway,
                sandbox_config=sandbox_config,
            )
            for tr in result.get("tool_traces") or []:
                if isinstance(tr, dict):
                    enriched = dict(tr)
                    enriched.setdefault("agentName", worker.name)
                    enriched.setdefault("taskId", task.id)
                    all_traces.append(enriched)
            _append_inner_flow(flow, result)
            _stage(
                flow,
                stage_id=stage_worker,
                name=f"子 Agent：{worker.name}",
                status=result.get("status") or "ok",
                started=tw,
                detail={
                    "taskId": task.id,
                    "goal": task.goal,
                    "wave": wave_idx + 1,
                    "agentId": worker.id,
                    "agentName": worker.name,
                    "answerPreview": _clip(str(result.get("answer") or ""), 500),
                },
                error=str(result.get("error") or ""),
                on_progress=on_progress,
            )
            return result

        wave_results = await asyncio.gather(*[_one(t) for t in wave])
        for item in wave_results:
            results_by_id[str(item.get("task_id"))] = item

    worker_results = [results_by_id[t.id] for t in plan.tasks if t.id in results_by_id]

    # ----- Reduce -----
    stage_id = "ma_reduce"
    _emit(
        on_progress,
        {"type": "stage", "action": "start", "id": stage_id, "name": "汇总", "running": True},
    )
    t0 = time.perf_counter()
    reduce_sys, reduce_user = reduce_prompt(
        user_message=message,
        merge_instruction=plan.merge_instruction,
        worker_results=[
            {
                "task_id": w.get("task_id"),
                "agent_name": w.get("agent_name"),
                "goal": w.get("goal"),
                "status": w.get("status"),
                "answer": _clip(str(w.get("answer") or ""), 5000),
                "error": w.get("error") or "",
            }
            for w in worker_results
        ],
    )
    try:
        draft = await _llm_text(
            db=db,
            provider=provider,
            model=model,
            api_key=api_key,
            base_url=base_url,
            system=reduce_sys,
            message=reduce_user,
            user_id=user_id,
            request_id=request_id,
            is_admin=is_admin,
            use_gateway=use_gateway,
            source="multi_agent_reduce",
        )
        _stage(
            flow,
            stage_id=stage_id,
            name="汇总",
            status="ok",
            started=t0,
            detail={"preview": _clip(draft, 400)},
            on_progress=on_progress,
        )
    except Exception as exc:
        # concatenate fallback
        draft = "\n\n".join(
            f"### {w.get('agent_name')}\n{w.get('answer') or w.get('error') or '无结果'}"
            for w in worker_results
        ) or (str(exc) or "汇总失败")
        _stage(
            flow,
            stage_id=stage_id,
            name="汇总",
            status="error",
            started=t0,
            error=str(exc),
            on_progress=on_progress,
        )

    qa_info: dict[str, Any] = {"pass": True, "issues": [], "skipped": True}
    final_answer = draft

    # ----- QA -----
    if not skip_qa:
        stage_id = "ma_qa"
        _emit(
            on_progress,
            {"type": "stage", "action": "start", "id": stage_id, "name": "质检", "running": True},
        )
        t0 = time.perf_counter()
        qa_sys, qa_user = qa_prompt(
            user_message=message,
            draft_answer=draft,
            worker_results=worker_results,
        )
        try:
            qa_text = await _llm_text(
                db=db,
                provider=provider,
                model=model,
                api_key=api_key,
                base_url=base_url,
                system=qa_sys,
                message=qa_user,
                user_id=user_id,
                request_id=request_id,
                is_admin=is_admin,
                use_gateway=use_gateway,
                source="multi_agent_qa",
            )
            qa_info = parse_qa(qa_text, draft)
            qa_info["skipped"] = False
            final_answer = str(qa_info.get("answer") or draft)
            _stage(
                flow,
                stage_id=stage_id,
                name="质检",
                status="ok" if qa_info.get("pass") else "warn",
                started=t0,
                detail={"pass": qa_info.get("pass"), "issues": qa_info.get("issues") or []},
                on_progress=on_progress,
            )
        except Exception as exc:
            qa_info = {"pass": True, "issues": [], "skipped": True, "error": str(exc)}
            _stage(
                flow,
                stage_id=stage_id,
                name="质检",
                status="error",
                started=t0,
                error=str(exc),
                on_progress=on_progress,
            )

    return MultiAgentResult(
        answer=final_answer,
        tool_traces=all_traces,
        flow=flow,
        plan={
            "mode": plan.mode_hint,
            "merge_instruction": plan.merge_instruction,
            "tasks": [
                {
                    "id": t.id,
                    "agent_id": t.agent_id,
                    "agent_name": t.agent_name,
                    "goal": t.goal,
                    "depends_on": t.depends_on,
                }
                for t in plan.tasks
            ],
        },
        worker_results=worker_results,
        qa=qa_info,
    )


# Backward-compatible aliases (tests / older imports).
_topo_waves = topo_waves
_run_worker = run_worker
