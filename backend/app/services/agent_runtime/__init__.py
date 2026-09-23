"""AgentGraph runtime: Triage → TopManager → DomainSupervisor DAG → reduce (+ QA).

Canonical entry: `run_agent_graph` (LangGraph hierarchical by default;
`AGENT_GRAPH_BACKEND=legacy` for flat Supervisor).
"""

from .orchestrator import (
    MultiAgentResult,
    WorkerSpec,
    resolve_triage,
    run_agent_graph,
    run_multi_agent,
    run_worker,
    topo_waves,
)
from .plan import TriageDecision, heuristic_triage
from .domain import DEFAULT_DOMAIN, group_workers_by_domain, resolve_domain

__all__ = [
    "DEFAULT_DOMAIN",
    "MultiAgentResult",
    "TriageDecision",
    "WorkerSpec",
    "group_workers_by_domain",
    "heuristic_triage",
    "resolve_domain",
    "resolve_triage",
    "run_agent_graph",
    "run_multi_agent",
    "run_worker",
    "topo_waves",
]
