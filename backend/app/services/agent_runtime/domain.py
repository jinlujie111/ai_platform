"""Business-domain grouping for hybrid Hierarchical + Supervisor graphs."""
from __future__ import annotations

from typing import Any, Iterable

DEFAULT_DOMAIN = "default"
DOMAIN_TAG_PREFIX = "domain:"


def resolve_domain(
    domain: str | None = None,
    tags: Iterable[str] | None = None,
) -> str:
    """Resolve agent domain: explicit field → domain: tag → default."""
    explicit = str(domain or "").strip()
    if explicit:
        return explicit.lower()
    for raw in tags or []:
        tag = str(raw or "").strip()
        if not tag:
            continue
        lower = tag.lower()
        if lower.startswith(DOMAIN_TAG_PREFIX):
            value = tag.split(":", 1)[1].strip()
            if value:
                return value.lower()
    return DEFAULT_DOMAIN


def group_workers_by_domain(workers: list[Any]) -> dict[str, list[Any]]:
    """Bucket WorkerSpec-like objects by resolved domain (stable key order)."""
    grouped: dict[str, list[Any]] = {}
    for worker in workers or []:
        domain = resolve_domain(
            getattr(worker, "domain", None) or (worker.get("domain") if isinstance(worker, dict) else None),
            getattr(worker, "tags", None) or (worker.get("tags") if isinstance(worker, dict) else None),
        )
        grouped.setdefault(domain, []).append(worker)
    return grouped


def domain_catalog(workers: list[Any]) -> list[dict[str, Any]]:
    """Compact catalog for TopManager routing (no full RAG payloads)."""
    by_domain = group_workers_by_domain(workers)
    catalog: list[dict[str, Any]] = []
    for domain, members in by_domain.items():
        catalog.append(
            {
                "domain": domain,
                "agents": [
                    {
                        "id": getattr(w, "id", None) or (w.get("id") if isinstance(w, dict) else ""),
                        "name": getattr(w, "name", None) or (w.get("name") if isinstance(w, dict) else ""),
                        "description": (
                            getattr(w, "description", None)
                            or (w.get("description") if isinstance(w, dict) else "")
                            or ""
                        ),
                        "tags": list(
                            getattr(w, "tags", None)
                            or (w.get("tags") if isinstance(w, dict) else None)
                            or []
                        ),
                    }
                    for w in members
                ],
            }
        )
    return catalog
