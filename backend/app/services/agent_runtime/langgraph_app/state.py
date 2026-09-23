"""LangGraph state schema for hybrid AgentGraph."""
from __future__ import annotations

import operator
from typing import Annotated, Any, TypedDict


def _merge_dicts(left: dict[str, Any] | None, right: dict[str, Any] | None) -> dict[str, Any]:
    """Shallow merge with deep merge for nested domain plans / top metadata."""
    out = dict(left or {})
    for key, value in (right or {}).items():
        if key in {"domains", "top"} and isinstance(value, dict) and isinstance(out.get(key), dict):
            nested = dict(out[key])
            nested.update(value)
            out[key] = nested
        else:
            out[key] = value
    return out


class AgentGraphState(TypedDict, total=False):
    message: str
    history: list[dict[str, str]]
    triage_mode: str
    selected_domains: list[dict[str, str]]  # {domain, goal}
    merge_instruction: str
    domain_results: Annotated[list[dict[str, Any]], operator.add]
    worker_results: Annotated[list[dict[str, Any]], operator.add]
    flow: Annotated[list[dict[str, Any]], operator.add]
    tool_traces: Annotated[list[dict[str, Any]], operator.add]
    answer: str
    qa: dict[str, Any]
    plan: Annotated[dict[str, Any], _merge_dicts]
