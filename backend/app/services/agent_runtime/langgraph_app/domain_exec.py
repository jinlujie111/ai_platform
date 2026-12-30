"""DomainSupervisor execution: plan → DAG waves → workers (RAG/SQL/MCP in worker)."""
from __future__ import annotations

import asyncio
import time
from typing import Any, Optional

from ..orchestrator import (
    ProgressCallback,
    WorkerSpec,
    _append_inner_flow,
    _clip,
    _emit,
    _llm_text,
    _stage,
    run_worker,
    topo_waves,
)
from ..plan import ExecutionPlan, SubTask, parse_plan, select_agents_for_message, supervisor_prompt


async def run_domain_supervisor(
    *,
    domain: str,
    goal: str,
    workers: list[WorkerSpec],
    message: str,
    history: list[dict[str, str]] | None,
    system_context: str,
    datasources: list,
    knowledge_refs: list,
    provider: str,
    model: str,
    api_key: str,
    base_url: str,
    enabled_tools: list[str] | None,
    sandbox_config: dict[str, Any],
    user_id: int | None,
    request_id: str,
    is_admin: bool,
    use_gateway: bool,
    db,
    on_progress: Optional[ProgressCallback] = None,
    stage_prefix: str = "",
) -> dict[str, Any]:
    """Run DomainSupervisor for one business domain; workers keep RAG/SQL/MCP."""
    if not workers:
        return {
            "domain": domain,
            "goal": goal,
            "plan": {"mode": "empty", "tasks": []},
            "worker_results": [],
            "flow": [],
            "tool_traces": [],
            "status": "error",
            "error": f"domain {domain} has no workers",
        }

    flow: list[dict[str, Any]] = []
    all_traces: list[dict[str, Any]] = []
    worker_map = {w.id: w for w in workers}
    agent_catalog = [
        {
            "id": w.id,
            "name": w.name,
            "description": w.description,
            "tags": w.tags,
            "domain": domain,
            "skills_context": (w.skills_context or "")[:800],
        }
        for w in workers
    ]

    prefix = stage_prefix or f"ma_domain_supervisor_{domain}"
    stage_id = prefix
    _emit(
        on_progress,
        {
            "type": "stage",
            "action": "start",
            "id": stage_id,
            "name": f"DomainSupervisor：{domain}",
            "running": True,
        },
    )
    t0 = time.perf_counter()
    domain_message = goal or message
    sys_p, user_p = supervisor_prompt(agent_catalog, domain_message, history=history)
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
            source="domain_supervisor",
        )
        plan = parse_plan(
            plan_text,
            agents=agent_catalog,
            user_message=domain_message,
            history=history,
        )
        _stage(
            flow,
            stage_id=stage_id,
            name=f"DomainSupervisor：{domain}",
            status="ok",
            started=t0,
            detail={
                "domain": domain,
                "mode": plan.mode_hint,
                "agentName": "DomainSupervisor",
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
            name=f"DomainSupervisor：{domain}",
            status="error",
            started=t0,
            error=str(exc),
            detail={"domain": domain, "agentName": "DomainSupervisor"},
            on_progress=on_progress,
        )
        picked = select_agents_for_message(domain_message, agent_catalog, history=history)
        picked_workers = [
            worker_map[str(a.get("id"))]
            for a in picked
            if str(a.get("id") or "") in worker_map
        ] or list(workers[:1])
        plan = ExecutionPlan(
            mode_hint="serial",
            tasks=[
                SubTask(
                    id=f"{domain}_t{i + 1}",
                    agent_id=w.id,
                    agent_name=w.name,
                    goal=domain_message,
                    depends_on=[],
                )
                for i, w in enumerate(picked_workers)
            ],
            merge_instruction=f"汇总业务域 {domain} 的结论。",
            raw={"fallback": True, "error": str(exc), "domain": domain},
        )

    # Prefix task ids to avoid collisions across domains
    remapped: list[SubTask] = []
    id_map: dict[str, str] = {}
    for t in plan.tasks:
        new_id = t.id if t.id.startswith(f"{domain}_") else f"{domain}_{t.id}"
        id_map[t.id] = new_id
        remapped.append(
            SubTask(
                id=new_id,
                agent_id=t.agent_id,
                agent_name=t.agent_name,
                goal=t.goal,
                depends_on=[],
            )
        )
    for i, t in enumerate(plan.tasks):
        remapped[i].depends_on = [id_map[d] for d in t.depends_on if d in id_map]
    plan = ExecutionPlan(
        mode_hint=plan.mode_hint,
        tasks=remapped,
        merge_instruction=plan.merge_instruction,
        raw={**(plan.raw or {}), "domain": domain},
    )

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
                    "detail": {
                        "taskId": task.id,
                        "goal": task.goal,
                        "wave": wave_idx + 1,
                        "domain": domain,
                    },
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
            result = dict(result)
            result["domain"] = domain
            for tr in result.get("tool_traces") or []:
                if isinstance(tr, dict):
                    enriched = dict(tr)
                    enriched.setdefault("agentName", worker.name)
                    enriched.setdefault("taskId", task.id)
                    enriched.setdefault("domain", domain)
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
                    "domain": domain,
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
    summary = "\n\n".join(
        f"[{w.get('agent_name')}] {_clip(str(w.get('answer') or w.get('error') or ''), 2000)}"
        for w in worker_results
    )
    return {
        "domain": domain,
        "goal": goal,
        "status": "ok",
        "summary": summary,
        "plan": {
            "mode": plan.mode_hint,
            "merge_instruction": plan.merge_instruction,
            "domain": domain,
            "tasks": [
                {
                    "id": t.id,
                    "agent_id": t.agent_id,
                    "agent_name": t.agent_name,
                    "goal": t.goal,
                    "depends_on": t.depends_on,
                    "domain": domain,
                }
                for t in plan.tasks
            ],
        },
        "worker_results": worker_results,
        "flow": flow,
        "tool_traces": all_traces,
    }
