"""Supervisor task plan parsing helpers."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any


@dataclass
class SubTask:
    id: str
    agent_id: str
    agent_name: str
    goal: str
    depends_on: list[str] = field(default_factory=list)


@dataclass
class ExecutionPlan:
    mode_hint: str  # parallel | serial | mixed
    tasks: list[SubTask]
    merge_instruction: str
    raw: dict[str, Any] = field(default_factory=dict)


_FOLLOWUP_MARKERS = (
    "以上",
    "上述",
    "刚才",
    "这个结果",
    "这次",
    "是否走",
    "有没有走",
    "不太对",
    "不对",
    "错误",
    "有误",
    "重算",
    "再查",
    "复核",
    "再确认",
    "对吗",
    "是不是",
    "总成本",
)

_COST_MARKERS = (
    "成本",
    "消耗",
    "金额",
    "账单",
    "statismonth",
    "供应商",
    "三方",
    "测算",
    "sandbox",
    "沙箱",
    "query_api",
    "skill",
    "接口",
)

_DIM_MARKERS = (
    "客户维度",
    "dim_company",
    "公司名称",
    "apicode",
    "api_code",
    "账号类型",
    "优先级",
    "comp_id",
    "compcode",
    "客户名单",
)


def _extract_json_object(text: str) -> dict[str, Any] | None:
    raw = (text or "").strip()
    if not raw:
        return None
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, re.IGNORECASE)
    if fence:
        raw = fence.group(1).strip()
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except Exception:
        pass
    start = raw.find("{")
    end = raw.rfind("}")
    if start >= 0 and end > start:
        try:
            data = json.loads(raw[start : end + 1])
            return data if isinstance(data, dict) else None
        except Exception:
            return None
    return None


def _history_blob(history: list[dict[str, str]] | None, *, limit: int = 6) -> str:
    if not history:
        return ""
    parts: list[str] = []
    for item in history[-limit:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "")
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        parts.append(f"{role}: {content[:800]}")
    return "\n".join(parts)


def _agent_text(agent: dict[str, Any]) -> str:
    tags = agent.get("tags") or []
    tag_text = " ".join(str(t) for t in tags) if isinstance(tags, list) else str(tags)
    skills = agent.get("skills") or agent.get("skills_hint") or ""
    if isinstance(skills, list):
        skill_bits = []
        for item in skills:
            if isinstance(item, dict):
                skill_bits.append(str(item.get("name") or ""))
                skill_bits.append(str(item.get("description") or ""))
                skill_bits.append(str(item.get("prompt") or "")[:400])
            else:
                skill_bits.append(str(item))
        skills = " ".join(skill_bits)
    return " ".join(
        [
            str(agent.get("name") or ""),
            str(agent.get("description") or ""),
            tag_text,
            str(skills or ""),
            str(agent.get("skills_context") or "")[:600],
        ]
    ).lower()


def _message_intent(message: str) -> str:
    """Return cost | dim | unknown from the user utterance alone."""
    text = (message or "").lower()
    cost_hits = sum(1 for m in _COST_MARKERS if m.lower() in text)
    # Strong cost phrases even without agent match.
    if any(p in text for p in ("成本消耗", "成本情况", "成本分析", "三方成本", "账单月")):
        cost_hits += 3
    if "成本" in text and any(p in text for p in ("分析", "以来", "合计", "消耗", "统计")):
        cost_hits += 2
    dim_hits = sum(1 for m in _DIM_MARKERS if m.lower() in text)
    if any(p in text for p in ("查客户", "客户是谁", "公司名称是", "按公司查")):
        dim_hits += 2
    if cost_hits >= 2 and cost_hits > dim_hits:
        return "cost"
    if dim_hits >= 2 and dim_hits > cost_hits:
        return "dim"
    if cost_hits > 0 and dim_hits == 0:
        return "cost"
    if dim_hits > 0 and cost_hits == 0:
        return "dim"
    return "unknown"


def _agent_kind(agent: dict[str, Any]) -> str:
    blob = _agent_text(agent)
    cost_score = sum(1 for k in ("成本", "消耗", "cost", "三方", "billing", "statismonth") if k in blob)
    dim_score = sum(1 for k in ("客户维度", "dim_company", "维度", "apicode", "公司名称") if k in blob)
    # "客户维度信息查询" is clearly dim even without tags.
    name = str(agent.get("name") or "")
    if "客户维度" in name or "dim_company" in name.lower():
        dim_score += 3
    if "成本" in name or "cost" in name.lower():
        cost_score += 3
    if cost_score > dim_score:
        return "cost"
    if dim_score > cost_score:
        return "dim"
    return "unknown"


def _agents_for_intent(agents: list[dict[str, Any]], intent: str) -> list[dict[str, Any]]:
    """Prefer same-kind Agents; if none labeled, drop the opposite kind (e.g. cost Q → not 客户维度)."""
    if intent not in {"cost", "dim"} or not agents:
        return list(agents)
    matched = [a for a in agents if _agent_kind(a) == intent]
    if matched:
        return matched
    opposite = "dim" if intent == "cost" else "cost"
    filtered = [a for a in agents if _agent_kind(a) != opposite]
    return filtered or list(agents)


def _score_agent(agent: dict[str, Any], query: str) -> int:
    blob = _agent_text(agent)
    q = (query or "").lower()
    score = 0
    intent = _message_intent(q)
    kind = _agent_kind(agent)
    if intent == "cost" and kind == "cost":
        score += 20
    if intent == "dim" and kind == "dim":
        score += 20
    if intent == "cost" and kind == "dim":
        score -= 20
    if intent == "dim" and kind == "cost":
        score -= 20
    for marker in _COST_MARKERS:
        if marker.lower() in q and marker.lower() in blob:
            score += 3
        elif marker.lower() in q and any(k in blob for k in ("成本", "消耗", "cost", "三方")):
            score += 2
    for marker in _DIM_MARKERS:
        if marker.lower() in q and marker.lower() in blob:
            score += 3
        elif marker.lower() in q and any(k in blob for k in ("客户", "维度", "dim", "公司")):
            score += 2
    for token in re.findall(r"[\u4e00-\u9fff]{2,}|[a-zA-Z_]{3,}", q):
        if token.lower() in blob:
            score += 1
    return score


def _is_followup(message: str) -> bool:
    text = message or ""
    return any(m in text for m in _FOLLOWUP_MARKERS)


def select_agents_for_message(
    message: str,
    agents: list[dict[str, Any]],
    *,
    history: list[dict[str, str]] | None = None,
) -> list[dict[str, Any]]:
    """Pick the best Agent(s) for a user turn — never default to all agents."""
    if not agents:
        return []
    if len(agents) == 1:
        return list(agents)

    intent = _message_intent(message)
    hist = _history_blob(history)
    hist_intent = _message_intent(hist) if hist else "unknown"
    if intent == "unknown" and hist:
        intent = _message_intent(hist + "\n" + (message or ""))

    # Correction / follow-up about prior cost answer → stay on cost track.
    if hist_intent == "cost" and (
        _is_followup(message)
        or _message_intent(message) == "cost"
        or any(m in (message or "") for m in ("错误", "不对", "有误", "重算", "再查", "2026"))
    ):
        intent = "cost"

    agents_pool = _agents_for_intent(agents, intent)

    query = f"{hist}\n{message}".strip()
    scored = [(_score_agent(agent, query), agent) for agent in agents_pool]
    scored.sort(key=lambda item: item[0], reverse=True)
    best_score = scored[0][0]

    if (_is_followup(message) or intent == "cost") and hist:
        sticky_intent = hist_intent if hist_intent in {"cost", "dim"} else intent
        if sticky_intent in {"cost", "dim"}:
            sticky_pool = _agents_for_intent(agents, sticky_intent)
            if sticky_pool:
                return [sticky_pool[0]]
        if best_score > 0:
            return [scored[0][1]]

    if best_score <= 0:
        return [agents_pool[0]]

    return [scored[0][1]]


def parse_plan(
    text: str,
    *,
    agents: list[dict[str, Any]],
    user_message: str,
    history: list[dict[str, str]] | None = None,
) -> ExecutionPlan:
    """Parse supervisor JSON; fall back to relevance-based Agent selection (not all)."""
    agents_by_id = {str(a.get("id") or ""): a for a in agents if a.get("id")}
    agents_by_name = {
        str(a.get("name") or "").strip().lower(): a
        for a in agents
        if str(a.get("name") or "").strip()
    }
    data = _extract_json_object(text) or {}
    tasks_raw = data.get("tasks") if isinstance(data.get("tasks"), list) else []
    tasks: list[SubTask] = []
    preferred = select_agents_for_message(user_message, agents, history=history)
    preferred_ids = {str(a.get("id") or "") for a in preferred}
    intent = _message_intent(user_message)

    for idx, item in enumerate(tasks_raw):
        if not isinstance(item, dict):
            continue
        agent_id = str(item.get("agent_id") or item.get("agentId") or "").strip()
        agent_name = str(item.get("agent_name") or item.get("agentName") or "").strip()
        agent = agents_by_id.get(agent_id)
        if not agent and agent_name:
            agent = agents_by_name.get(agent_name.lower())
        if not agent and preferred:
            agent = preferred[idx % len(preferred)]
        if not agent:
            continue
        depends = item.get("depends_on") or item.get("dependsOn") or []
        if not isinstance(depends, list):
            depends = []
        goal = str(item.get("goal") or item.get("task") or user_message).strip() or user_message
        tid = str(item.get("id") or f"t{idx + 1}").strip() or f"t{idx + 1}"
        tasks.append(
            SubTask(
                id=tid,
                agent_id=str(agent.get("id") or ""),
                agent_name=str(agent.get("name") or agent_name or agent.get("id") or ""),
                goal=goal,
                depends_on=[str(x).strip() for x in depends if str(x).strip()],
            )
        )

    def _rebuild_from_preferred() -> list[SubTask]:
        return [
            SubTask(
                id=f"t{i + 1}",
                agent_id=str(agent.get("id") or ""),
                agent_name=str(agent.get("name") or agent.get("id") or f"agent-{i + 1}"),
                goal=user_message,
                depends_on=[],
            )
            for i, agent in enumerate(preferred or agents[:1])
        ]

    # Always correct clear intent mismatch (including first turn, no history).
    if preferred_ids and tasks:
        filtered = [t for t in tasks if t.agent_id in preferred_ids]
        if filtered:
            tasks = filtered
        else:
            tasks = _rebuild_from_preferred()
    elif intent in {"cost", "dim"} and tasks:
        # preferred empty/wrong: drop agents of the opposite kind.
        kept: list[SubTask] = []
        for task in tasks:
            agent = agents_by_id.get(task.agent_id)
            if agent and _agent_kind(agent) == intent:
                kept.append(task)
        tasks = kept or _rebuild_from_preferred()

    if not tasks:
        tasks = _rebuild_from_preferred()

    known = {t.id for t in tasks}
    for task in tasks:
        task.depends_on = [d for d in task.depends_on if d in known and d != task.id]

    mode = str(data.get("mode") or data.get("mode_hint") or "").strip().lower()
    if mode not in {"parallel", "serial", "mixed"}:
        if any(t.depends_on for t in tasks):
            mode = "mixed"
        elif len(tasks) > 1:
            mode = "parallel"
        else:
            mode = "serial"

    merge = str(
        data.get("merge_instruction")
        or data.get("mergeInstruction")
        or "汇总各子 Agent 结论，保留证据与分歧，给出清晰最终答复。"
    ).strip()

    return ExecutionPlan(mode_hint=mode, tasks=tasks, merge_instruction=merge, raw=data)


def supervisor_prompt(
    agents: list[dict[str, Any]],
    user_message: str,
    *,
    history: list[dict[str, str]] | None = None,
) -> tuple[str, str]:
    catalog = []
    for agent in agents:
        catalog.append(
            {
                "id": agent.get("id"),
                "name": agent.get("name"),
                "description": agent.get("description") or "",
                "tags": agent.get("tags") or [],
            }
        )
    system = (
        "你是 Multi-Agent 编排中的 Supervisor。"
        "根据用户问题与对话上下文，把工作拆给合适的子 Agent。"
        "只输出 JSON，不要 Markdown 解释。"
        "规则：\n"
        "1. 每个 task 必须绑定一个已有 agent_id；\n"
        "2. 可并行的任务 depends_on 为空；有先后依赖时填写 depends_on；\n"
        "3. 不要创造不存在的 Agent；\n"
        "4. goal 要具体、可执行，面向该 Agent 的职责；\n"
        "5. 简单问题或追问只派 1 个最相关 Agent，禁止无关 Agent 凑数；\n"
        "6. 「成本/消耗/金额/账单月/是否走接口或 Skill/数据对不对」→ 派成本类 Agent；\n"
        "7. 「客户维度/公司名称/apicode/账号类型/优先级」→ 派客户维度 Agent；\n"
        "8. 用户说「以上/刚才/这个结果」时，必须延续上一轮话题对应的 Agent，不要换到无关 Agent。"
    )
    hist = _history_blob(history)
    user = (
        "可用 Agent 列表：\n"
        + json.dumps(catalog, ensure_ascii=False)
        + ("\n\n最近对话：\n" + hist if hist else "")
        + "\n\n当前用户问题：\n"
        + user_message
        + "\n\n请输出 JSON，格式：\n"
        '{\n'
        '  "mode": "parallel|serial|mixed",\n'
        '  "tasks": [\n'
        '    {"id": "t1", "agent_id": "...", "agent_name": "...", "goal": "...", "depends_on": []}\n'
        "  ],\n"
        '  "merge_instruction": "汇总要求"\n'
        "}"
    )
    return system, user


def reduce_prompt(
    *,
    user_message: str,
    merge_instruction: str,
    worker_results: list[dict[str, Any]],
) -> tuple[str, str]:
    system = (
        "你是 Multi-Agent 编排中的汇总节点。"
        "根据各子 Agent 结果生成最终答复。"
        "要求：区分事实与推断；保留可核验的来源/数字；"
        "子结论冲突时明确指出并给出更稳妥的表述；不要编造工具未返回的数据。"
    )
    payload = {
        "user_message": user_message,
        "merge_instruction": merge_instruction,
        "worker_results": worker_results,
    }
    user = "请汇总以下子任务结果，直接输出给用户的最终中文答复：\n" + json.dumps(
        payload, ensure_ascii=False, default=str
    )
    return system, user


@dataclass
class DomainAssignment:
    domain: str
    goal: str


@dataclass
class TopPlan:
    domains: list[DomainAssignment]
    merge_instruction: str
    raw: dict[str, Any] = field(default_factory=dict)


def top_manager_prompt(
    domain_catalog: list[dict[str, Any]],
    user_message: str,
    *,
    history: list[dict[str, str]] | None = None,
) -> tuple[str, str]:
    system = (
        "你是 Hybrid Multi-Agent 编排中的 TopManager。"
        "根据用户问题，选择需要参与的业务域（domain），并为每个域给出目标。"
        "只输出 JSON，不要 Markdown 解释。"
        "规则：\n"
        "1. domain 必须来自可用域列表；\n"
        "2. 简单问题只选 1 个最相关域；跨域问题可选多个；\n"
        "3. 不要把 RAG/SQL/MCP 当作域，它们是子 Agent 的工具；\n"
        "4. goal 面向该域整体任务，具体可执行；\n"
        "5. 用户追问时延续上一轮相关域。"
    )
    hist = _history_blob(history)
    user = (
        "可用业务域与 Agent 摘要：\n"
        + json.dumps(domain_catalog, ensure_ascii=False)
        + ("\n\n最近对话：\n" + hist if hist else "")
        + "\n\n当前用户问题：\n"
        + user_message
        + "\n\n请输出 JSON，格式：\n"
        '{\n'
        '  "domains": [\n'
        '    {"domain": "cost", "goal": "..."}\n'
        "  ],\n"
        '  "merge_instruction": "跨域汇总要求"\n'
        "}"
    )
    return system, user


def parse_top_plan(
    text: str,
    *,
    available_domains: list[str],
    user_message: str,
) -> TopPlan:
    """Parse TopManager JSON; fall back to all available domains (or single default)."""
    allow = {str(d).strip().lower() for d in available_domains if str(d).strip()}
    data = _extract_json_object(text) or {}
    raw_domains = data.get("domains") if isinstance(data.get("domains"), list) else []
    assignments: list[DomainAssignment] = []
    seen: set[str] = set()
    for item in raw_domains:
        if not isinstance(item, dict):
            continue
        domain = str(item.get("domain") or "").strip().lower()
        if not domain or domain not in allow or domain in seen:
            continue
        goal = str(item.get("goal") or user_message or "").strip() or user_message
        assignments.append(DomainAssignment(domain=domain, goal=goal))
        seen.add(domain)
    if not assignments:
        # Single-domain short-circuit preference: if only one domain exists, use it;
        # otherwise pick the first available domain rather than fanning out to all.
        if allow:
            pick = sorted(allow)[0] if len(allow) > 1 else next(iter(allow))
            # Prefer non-default when multiple
            if len(allow) > 1 and "default" in allow:
                non_default = sorted(d for d in allow if d != "default")
                if non_default:
                    pick = non_default[0]
            assignments = [DomainAssignment(domain=pick, goal=user_message)]
    merge = str(
        data.get("merge_instruction")
        or data.get("mergeInstruction")
        or "汇总各业务域结论，保留证据与分歧，给出清晰最终答复。"
    ).strip()
    return TopPlan(domains=assignments, merge_instruction=merge, raw=data or {"fallback": True})


def qa_prompt(*, user_message: str, draft_answer: str, worker_results: list[dict[str, Any]]) -> tuple[str, str]:
    system = (
        "你是 Multi-Agent 编排中的质检节点。"
        "检查汇总答复是否忠实于子 Agent 结果、有无明显幻觉或遗漏。"
        "只输出 JSON："
        '{"pass": true/false, "issues": ["..."], "revised_answer": "若需修改则给出修订全文，否则为空字符串"}'
    )
    payload = {
        "user_message": user_message,
        "draft_answer": draft_answer,
        "worker_results": [
            {
                "task_id": w.get("task_id"),
                "agent_name": w.get("agent_name"),
                "goal": w.get("goal"),
                "answer_preview": str(w.get("answer") or "")[:4000],
                "status": w.get("status"),
            }
            for w in worker_results
        ],
    }
    user = json.dumps(payload, ensure_ascii=False, default=str)
    return system, user


def parse_qa(text: str, draft_answer: str) -> dict[str, Any]:
    data = _extract_json_object(text) or {}
    passed = bool(data.get("pass", True))
    issues = data.get("issues") if isinstance(data.get("issues"), list) else []
    revised = str(data.get("revised_answer") or data.get("revisedAnswer") or "").strip()
    if not passed and revised:
        answer = revised
    else:
        answer = draft_answer
        passed = True if not issues else passed
    return {
        "pass": passed,
        "issues": [str(x) for x in issues if str(x).strip()],
        "answer": answer or draft_answer,
        "raw": data,
    }


# ----- Entry triage: plain | single | multi -----

_PLAIN_MARKERS = (
    "你好",
    "您好",
    "嗨",
    "hello",
    "hi",
    "谢谢",
    "多谢",
    "你是谁",
    "你叫什么",
    "你能做什么",
    "介绍一下你",
    "什么模型",
    "再见",
)

_DATA_NEED_MARKERS = (
    "查询",
    "分析",
    "统计",
    "汇总",
    "合计",
    "明细",
    "列表",
    "多少",
    "情况",
    "消耗",
    "成本",
    "客户",
    "公司",
    "接口",
    "数据",
    "账单",
)


@dataclass
class TriageDecision:
    mode: str  # plain | single | multi
    agent_ids: list[str] = field(default_factory=list)
    reason: str = ""
    source: str = "heuristic"  # heuristic | llm | fallback
    confidence: str = "high"  # high | low

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "agentIds": list(self.agent_ids),
            "reason": self.reason,
            "source": self.source,
            "confidence": self.confidence,
        }


def _ids_of(agents: list[dict[str, Any]]) -> list[str]:
    return [str(a.get("id") or "") for a in agents if str(a.get("id") or "")]


def heuristic_triage(
    message: str,
    agents: list[dict[str, Any]],
    *,
    history: list[dict[str, str]] | None = None,
) -> TriageDecision:
    """Fast deterministic triage. confidence=low means caller should ask the LLM."""
    if not agents:
        return TriageDecision("plain", [], "无可用 Agent", "heuristic", "high")

    text = (message or "").strip()
    intent = _message_intent(text)
    hist = _history_blob(history)
    hist_intent = _message_intent(hist) if hist else "unknown"

    if hist_intent in {"cost", "dim"} and (
        _is_followup(text)
        or intent == hist_intent
        or any(m in text for m in ("错误", "不对", "有误", "重算", "再查", "总成本"))
    ):
        pool = _agents_for_intent(agents, hist_intent)
        return TriageDecision(
            "single",
            _ids_of(pool[:1]),
            f"追问延续上一轮（{hist_intent}）",
            "heuristic",
            "high",
        )

    plain_hit = any(m.lower() in text.lower() for m in _PLAIN_MARKERS)
    data_hit = any(m in text for m in _DATA_NEED_MARKERS)
    if plain_hit and not data_hit and intent == "unknown":
        return TriageDecision("plain", [], "闲聊/无需专责 Agent", "heuristic", "high")

    cost_pool = _agents_for_intent(agents, "cost")
    dim_pool = _agents_for_intent(agents, "dim")
    # Explicit dual need: cost + customer identity in one question.
    if intent == "cost" and any(m in text for m in ("客户维度", "公司名称", "apicode", "api_code")):
        seen: set[str] = set()
        uniq: list[str] = []
        for i in _ids_of(cost_pool[:1]) + _ids_of(dim_pool[:1]):
            if i and i not in seen:
                seen.add(i)
                uniq.append(i)
        if len(uniq) >= 2:
            return TriageDecision("multi", uniq, "同时需要成本与客户维度", "heuristic", "high")

    if intent in {"cost", "dim"}:
        pool = _agents_for_intent(agents, intent)
        return TriageDecision(
            "single",
            _ids_of(pool[:1]),
            f"意图明确：{intent}",
            "heuristic",
            "high",
        )

    if not data_hit and len(text) < 20 and plain_hit:
        return TriageDecision("plain", [], "短句寒暄", "heuristic", "high")

    # Unclear — prefer single best guess but ask LLM to confirm.
    picked = select_agents_for_message(text, agents, history=history)
    return TriageDecision(
        "single",
        _ids_of(picked[:1]),
        "意图不明确，待大模型分流确认",
        "heuristic",
        "low",
    )


def triage_prompt(
    agents: list[dict[str, Any]],
    user_message: str,
    *,
    history: list[dict[str, str]] | None = None,
    hint: TriageDecision | None = None,
) -> tuple[str, str]:
    catalog = [
        {
            "id": a.get("id"),
            "name": a.get("name"),
            "description": (a.get("description") or "")[:200],
            "tags": a.get("tags") or [],
        }
        for a in agents
    ]
    system = (
        "你是编排入口的分流器（Triage）。"
        "判断本轮是否需要专责 Agent，只输出 JSON，不要解释。\n"
        "mode 取值：\n"
        "- plain：闲聊、常识、与已配置 Agent 职责无关，不进入 AgentGraph；\n"
        "- single：只需 1 个专责 Agent（填 agent_ids 长度 1）；\n"
        "- multi：确实需要 ≥2 个 Agent 协作（agent_ids 长度 ≥2）。\n"
        "规则：成本/消耗/账单 → 成本类 Agent；客户维度/公司/apicode → 客户维度 Agent；"
        "追问纠错延续上一轮 Agent；不要为了凑数派无关 Agent。"
    )
    hist = _history_blob(history)
    payload: dict[str, Any] = {
        "agents": catalog,
        "user_message": user_message,
        "history": hist or None,
    }
    if hint is not None:
        payload["heuristic_hint"] = hint.to_dict()
    user = (
        json.dumps(payload, ensure_ascii=False)
        + "\n\n输出格式：\n"
        '{"mode":"plain|single|multi","agent_ids":["..."],"reason":"一句话原因"}'
    )
    return system, user


def parse_triage(
    text: str,
    agents: list[dict[str, Any]],
    *,
    fallback: TriageDecision | None = None,
) -> TriageDecision:
    data = _extract_json_object(text) or {}
    mode = str(data.get("mode") or "").strip().lower()
    if mode not in {"plain", "single", "multi"}:
        return fallback or TriageDecision(
            "single",
            _ids_of(agents[:1]),
            "分流解析失败，回退",
            "fallback",
            "low",
        )

    by_id = {str(a.get("id") or ""): a for a in agents if a.get("id")}
    raw_ids = data.get("agent_ids") or data.get("agentIds") or []
    if not isinstance(raw_ids, list):
        raw_ids = []
    ids: list[str] = []
    for item in raw_ids:
        aid = str(item or "").strip()
        if aid and aid in by_id and aid not in ids:
            ids.append(aid)

    reason = str(data.get("reason") or "").strip() or "大模型分流"

    if mode == "plain":
        return TriageDecision("plain", [], reason, "llm", "high")

    if mode == "single":
        if not ids:
            picked = select_agents_for_message(
                str(data.get("goal") or ""),
                agents,
                history=None,
            )
            ids = _ids_of(picked[:1]) or _ids_of(agents[:1])
        return TriageDecision("single", ids[:1], reason, "llm", "high")

    # multi
    if len(ids) < 2:
        # LLM said multi but only gave 0–1 ids → degrade to single/plain
        if len(ids) == 1:
            return TriageDecision("single", ids, reason + "（降为 single）", "llm", "high")
        if fallback and fallback.mode != "plain":
            return TriageDecision(
                fallback.mode,
                fallback.agent_ids,
                reason + "（沿用启发式）",
                "fallback",
                "low",
            )
        return TriageDecision("single", _ids_of(agents[:1]), reason + "（降为 single）", "llm", "low")

    return TriageDecision("multi", ids, reason, "llm", "high")


def apply_triage_to_workers(
    workers: list[Any],
    decision: TriageDecision,
) -> list[Any]:
    """Filter WorkerSpec-like objects by triage decision. plain → empty list."""
    if decision.mode == "plain":
        return []
    if not decision.agent_ids:
        return list(workers)
    by_id = {str(getattr(w, "id", "") or ""): w for w in workers}
    picked = [by_id[i] for i in decision.agent_ids if i in by_id]
    if decision.mode == "single":
        return picked[:1] or list(workers[:1])
    return picked or list(workers)

