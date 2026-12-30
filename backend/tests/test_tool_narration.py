"""Detect plain-text fake tool calls that abort the agent loop."""

from app.services.chat_agent import (
    _live_query_satisfied,
    _looks_like_tool_narration,
    _should_require_tool_first_round,
)


def test_detects_progress_style_tool_narration():
    text = (
        "好的。我按照流程执行……\n"
        "正在调用「三方成本详情表」接口 (id=2) 拉取 2024 年数据……"
    )
    assert _looks_like_tool_narration(text) is True


def test_ignores_past_tense_real_answer():
    text = "根据接口返回结果，2024 年以来成本合计约 120 万。"
    assert _looks_like_tool_narration(text) is False


def test_detects_english_tool_names_in_prose():
    assert _looks_like_tool_narration("我会先用 query_api_datasource 拉数") is True


def _ok(tool: str) -> dict:
    return {"tool": tool, "ok": True}


def test_finished_api_and_sandbox_is_satisfied():
    traces = [_ok("query_api_datasource"), _ok("run_sandbox_code")]
    assert _live_query_satisfied(traces, allow_sandbox=True) is True


def test_api_without_sandbox_still_needs_sandbox():
    traces = [_ok("query_api_datasource")]
    assert _live_query_satisfied(traces, allow_sandbox=True) is False
    assert _live_query_satisfied(traces, allow_sandbox=False) is True


def test_first_round_requires_tool_for_cost_question():
    assert _should_require_tool_first_round(
        "看下2026年1月以来三方成本的消耗情况",
        "",
        has_query_datasource=True,
    ) is True
    assert _should_require_tool_first_round(
        "你好",
        "",
        has_query_datasource=True,
    ) is False
    assert _should_require_tool_first_round(
        "看下成本",
        "",
        has_query_datasource=False,
    ) is False
