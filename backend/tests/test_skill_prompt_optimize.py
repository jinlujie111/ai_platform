"""Tests for Skill prompt optimize helpers."""
from __future__ import annotations

from app.services.skill_prompt_optimize import (
    _strip_fences,
    build_optimize_user_message,
)


def test_strip_fences_removes_markdown_wrapper():
    raw = "```markdown\n## 触发条件\n当用户询问成本时\n```"
    assert _strip_fences(raw) == "## 触发条件\n当用户询问成本时"


def test_build_optimize_user_message_includes_draft():
    msg = build_optimize_user_message(
        name="三方成本取数",
        description="取三方成本并二次计算",
        draft="只能用三方成本详情表接口，未调接口禁止给结论",
    )
    assert "三方成本取数" in msg
    assert "三方成本详情表" in msg
    assert "未调接口禁止给结论" in msg
