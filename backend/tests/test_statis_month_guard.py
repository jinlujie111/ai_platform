"""Single-month user intent must not be expanded to multi-month tool params."""

from app.services.chat_agent import (
    apply_user_statis_month_guard,
    extract_explicit_single_statis_month,
)


def test_extract_single_month_from_verify_question():
    assert extract_explicit_single_statis_month("核查一下202601的总成本是多少") == "202601"
    assert extract_explicit_single_statis_month("查一下2026年1月成本") == "202601"


def test_extract_none_for_since_or_monthly():
    assert extract_explicit_single_statis_month("查看2026年以来每个月成本消耗情况") is None
    assert extract_explicit_single_statis_month("分析202601以来成本") is None
    assert extract_explicit_single_statis_month("对比202601和202602") is None


def test_guard_forces_model_range_back_to_single():
    params, forced, prev = apply_user_statis_month_guard(
        "核查一下202601的总成本是多少",
        {"statisMonth": "202601~202609", "queryType": "page"},
    )
    assert forced == "202601"
    assert prev == "202601~202609"
    assert params["statisMonth"] == "202601"


def test_guard_leaves_range_question_alone():
    params, forced, prev = apply_user_statis_month_guard(
        "查看2026年以来每个月成本消耗情况",
        {"statisMonth": "202601~202609"},
    )
    assert forced is None
    assert prev is None
    assert params["statisMonth"] == "202601~202609"
