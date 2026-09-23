"""Temporal context injection for Agent system prompts."""

from datetime import datetime

from app.services.api_datasource import normalize_statis_month_value
from app.services.chat_agent import (
    build_temporal_context,
    format_statis_month,
    iter_statis_months,
)


def test_iter_statis_months_inclusive():
    assert iter_statis_months("202601", "202603") == ["202601", "202602", "202603"]
    assert iter_statis_months("202511", "202602") == [
        "202511",
        "202512",
        "202601",
        "202602",
    ]


def test_normalize_statis_month_multi_and_range():
    assert normalize_statis_month_value("202601") == "202601"
    assert normalize_statis_month_value("202601,202603,202602") == "202601,202603,202602"
    assert normalize_statis_month_value("202601~202603") == "202601,202602,202603"
    assert normalize_statis_month_value("202601-202603") == "202601,202602,202603"


def test_build_temporal_context_prefers_comma_multi_month():
    fixed = datetime(2026, 9, 19, 12, 0, 0)
    text = build_temporal_context(fixed)
    assert "2026-09-19" in text
    assert "当前账单月 statisMonth：202609" in text
    assert "接口传 `" in text and "202601," in text
    assert "支持多月一次查询" in text
    assert format_statis_month(fixed) == "202609"
