"""Shared data-tag helpers for agents and datasources."""
from __future__ import annotations

import json
from typing import Any

MAX_TAGS = 12
MAX_TAG_LEN = 20


def normalize_tags(values: Any) -> list[str]:
    if values is None:
        items: list[Any] = []
    elif isinstance(values, str):
        text = values.strip()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
                items = parsed if isinstance(parsed, list) else [text]
            except Exception:
                items = [part for part in text.replace("，", ",").split(",")]
        else:
            items = [part for part in text.replace("，", ",").split(",")]
    elif isinstance(values, (list, tuple, set)):
        items = list(values)
    else:
        items = [values]
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        name = str(item or "").strip()[:MAX_TAG_LEN]
        key = name.lower()
        if not name or key in seen:
            continue
        seen.add(key)
        out.append(name)
        if len(out) >= MAX_TAGS:
            break
    return out


def tags_to_db(values: Any) -> str:
    return json.dumps(normalize_tags(values), ensure_ascii=False)


def tags_from_db(raw: Any) -> list[str]:
    return normalize_tags(raw)
