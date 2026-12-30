"""LangGraph node functions for hybrid AgentGraph."""
from __future__ import annotations

import time
from typing import Any

from langchain_core.runnables import RunnableConfig
from langgraph.types import Send

from ..domain import DEFAULT_DOMAIN, domain_catalog
from ..orchestrator import _clip, _emit, _llm_text, _stage
from ..plan import parse_top_plan, qa_prompt, reduce_prompt, top_manager_prompt
from .domain_exec import run_domain_supervisor
from .runtime import GraphRuntime
from .state import AgentGraphState


def _rt(config: RunnableConfig) -> GraphRuntime:
    return config["configurable"]["runtime"]  # type: ignore[index]


async def node_top_manager(state: AgentGraphState, config: RunnableConfig) -> dict[str, Any]:
    rt = _rt(config)
    catalog = domain_catalog(rt.workers)
    available = [str(item.get("domain") or DEFAULT_DOMAIN) for item in catalog]
    unique_domains = list(dict.fromkeys(available))

    flow: list[dict[str, Any]] = []
    stage_id = "ma_top_manager"
    _emit(
        rt.on_progress,
        {"type": "stage", "action": "start", "id": stage_id, "name": "TopManager", "running": True},
    )
    t0 = time.perf_counter()

    # Single-domain short-circuit: skip TopManager LLM
    if len(unique_domains) <= 1:
        domain = unique_domains[0] if unique_domains else DEFAULT_DOMAIN
        plan = parse_top_plan(
            "",
            available_domains=[domain],
            user_message=rt.message,
        )
        selected = [{"domain": domain, "goal": rt.message}]
        _stage(
            flow,
            stage_id=stage_id,
            name="TopManager",
            status="ok",
            started=t0,
            detail={
                "agentName": "TopManager",
                "shortcut": True,
                "domains": selected,
                "reason": "single_domain",
            },
            on_progress=rt.on_progress,
        )
        return {
            "selected_domains": selected,
            "merge_instruction": plan.merge_instruction,
            "flow": flow,
            "plan": {
                "architecture": "hierarchical",
                "backend": "langgraph",
                "top": {"domains": selected, "shortcut": True},
            },
        }

    sys_p, user_p = top_manager_prompt(catalog, rt.message, history=rt.history)
    try:
        text = await _llm_text(
            db=rt.db,
            provider=rt.provider,
            model=rt.model,
            api_key=rt.api_key,
            base_url=rt.base_url,
            system=sys_p,
            message=user_p,
            user_id=rt.user_id,
            request_id=rt.request_id,
            is_admin=rt.is_admin,
            use_gateway=rt.use_gateway,
            source="top_manager",
        )
        top = parse_top_plan(text, available_domains=unique_domains, user_message=rt.message)
    except Exception as exc:
        top = parse_top_plan("", available_domains=unique_domains, user_message=rt.message)
        top.raw = {**(top.raw or {}), "error": str(exc), "fallback": True}

    selected = [{"domain": d.domain, "goal": d.goal} for d in top.domains]
    _stage(
        flow,
        stage_id=stage_id,
        name="TopManager",
        status="ok",
        started=t0,
        detail={
            "agentName": "TopManager",
            "shortcut": False,
            "domains": selected,
            "merge_instruction": top.merge_instruction,
        },
        on_progress=rt.on_progress,
    )
    return {
        "selected_domains": selected,
        "merge_instruction": top.merge_instruction,
        "flow": flow,
        "plan": {
            "architecture": "hierarchical",
            "backend": "langgraph",
            "top": {
                "domains": selected,
                "merge_instruction": top.merge_instruction,
                "shortcut": False,
                "raw": top.raw,
            },
        },
    }


def route_domains(state: AgentGraphState) -> list[Send]:
    selected = state.get("selected_domains") or []
    if not selected:
        selected = [{"domain": DEFAULT_DOMAIN, "goal": state.get("message") or ""}]
    return [
        Send(
            "domain_supervisor",
            {
                "message": state.get("message") or "",
                "history": state.get("history") or [],
                "selected_domains": [item],
                "merge_instruction": state.get("merge_instruction") or "",
                "plan": state.get("plan") or {},
            },
        )
        for item in selected
    ]


async def node_domain_supervisor(state: AgentGraphState, config: RunnableConfig) -> dict[str, Any]:
    rt = _rt(config)
    selected = state.get("selected_domains") or []
    item = selected[0] if selected else {"domain": DEFAULT_DOMAIN, "goal": rt.message}
    domain = str(item.get("domain") or DEFAULT_DOMAIN)
    goal = str(item.get("goal") or rt.message)
    workers = rt.workers_by_domain.get(domain) or []
    if not workers and domain != DEFAULT_DOMAIN:
        workers = rt.workers_by_domain.get(DEFAULT_DOMAIN) or []
    if not workers:
        workers = list(rt.workers)

    result = await run_domain_supervisor(
        domain=domain,
        goal=goal,
        workers=workers,
        message=rt.message,
        history=rt.history,
        system_context=rt.system_context,
        datasources=rt.datasources,
        knowledge_refs=rt.knowledge_refs,
        provider=rt.provider,
        model=rt.model,
        api_key=rt.api_key,
        base_url=rt.base_url,
        enabled_tools=rt.enabled_tools,
        sandbox_config=rt.sandbox_config,
        user_id=rt.user_id,
        request_id=rt.request_id,
        is_admin=rt.is_admin,
        use_gateway=rt.use_gateway,
        db=rt.db,
        on_progress=rt.on_progress,
    )
    domain_plan = result.get("plan") or {}
    return {
        "domain_results": [
            {
                "domain": domain,
                "goal": goal,
                "status": result.get("status"),
                "summary": result.get("summary") or "",
                "plan": domain_plan,
            }
        ],
        "worker_results": list(result.get("worker_results") or []),
        "flow": list(result.get("flow") or []),
        "tool_traces": list(result.get("tool_traces") or []),
        "plan": {
            "domains": {
                domain: domain_plan,
            }
        },
    }


async def node_reduce(state: AgentGraphState, config: RunnableConfig) -> dict[str, Any]:
    rt = _rt(config)
    worker_results = list(state.get("worker_results") or [])
    merge = str(state.get("merge_instruction") or "汇总各业务域与子 Agent 结论。")
    domain_results = list(state.get("domain_results") or [])
    if domain_results and len(domain_results) > 1:
        merge = merge + "\n跨域摘要：\n" + "\n".join(
            f"- [{d.get('domain')}] {_clip(str(d.get('summary') or ''), 1500)}" for d in domain_results
        )

    flow: list[dict[str, Any]] = []
    stage_id = "ma_reduce"
    _emit(
        rt.on_progress,
        {"type": "stage", "action": "start", "id": stage_id, "name": "汇总", "running": True},
    )
    t0 = time.perf_counter()
    reduce_sys, reduce_user = reduce_prompt(
        user_message=rt.message,
        merge_instruction=merge,
        worker_results=[
            {
                "task_id": w.get("task_id"),
                "agent_name": w.get("agent_name"),
                "goal": w.get("goal"),
                "status": w.get("status"),
                "answer": _clip(str(w.get("answer") or ""), 5000),
                "error": w.get("error") or "",
                "domain": w.get("domain") or "",
            }
            for w in worker_results
        ],
    )
    try:
        draft = await _llm_text(
            db=rt.db,
            provider=rt.provider,
            model=rt.model,
            api_key=rt.api_key,
            base_url=rt.base_url,
            system=reduce_sys,
            message=reduce_user,
            user_id=rt.user_id,
            request_id=rt.request_id,
            is_admin=rt.is_admin,
            use_gateway=rt.use_gateway,
            source="multi_agent_reduce",
        )
        _stage(
            flow,
            stage_id=stage_id,
            name="汇总",
            status="ok",
            started=t0,
            detail={"preview": _clip(draft, 400)},
            on_progress=rt.on_progress,
        )
    except Exception as exc:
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
            on_progress=rt.on_progress,
        )
    return {"answer": draft, "flow": flow}


async def node_qa(state: AgentGraphState, config: RunnableConfig) -> dict[str, Any]:
    rt = _rt(config)
    draft = str(state.get("answer") or "")
    worker_results = list(state.get("worker_results") or [])
    if rt.skip_qa:
        return {"qa": {"pass": True, "issues": [], "skipped": True}, "answer": draft}

    flow: list[dict[str, Any]] = []
    stage_id = "ma_qa"
    _emit(
        rt.on_progress,
        {"type": "stage", "action": "start", "id": stage_id, "name": "质检", "running": True},
    )
    t0 = time.perf_counter()
    qa_sys, qa_user = qa_prompt(
        user_message=rt.message,
        draft_answer=draft,
        worker_results=worker_results,
    )
    try:
        from ..plan import parse_qa

        qa_text = await _llm_text(
            db=rt.db,
            provider=rt.provider,
            model=rt.model,
            api_key=rt.api_key,
            base_url=rt.base_url,
            system=qa_sys,
            message=qa_user,
            user_id=rt.user_id,
            request_id=rt.request_id,
            is_admin=rt.is_admin,
            use_gateway=rt.use_gateway,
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
            on_progress=rt.on_progress,
        )
    except Exception as exc:
        qa_info = {"pass": True, "issues": [], "skipped": True, "error": str(exc)}
        final_answer = draft
        _stage(
            flow,
            stage_id=stage_id,
            name="质检",
            status="error",
            started=t0,
            error=str(exc),
            on_progress=rt.on_progress,
        )
    return {"qa": qa_info, "answer": final_answer, "flow": flow}
