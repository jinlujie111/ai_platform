"""Sandbox dataset: latest query replaces prior rows (no cross-query merge)."""

from app.services.chat_agent import ToolRuntime, _capture_dataset, _looks_like_tool_narration


def test_capture_different_params_replaces_not_accumulates():
    """A later range query must not keep rows from an earlier single-month call."""
    runtime = ToolRuntime()
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["statis_month", "cost"],
            "params": {"statisMonth": "202601"},
            "rows": [{"statis_month": "202601", "cost": 10} for _ in range(3)],
            "row_count": 3,
            "aggregates": {
                "cost_sum": 30.0,
                "cost_by_statis_month": {"202601": 30.0},
            },
        },
        runtime,
    )
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["statis_month", "cost"],
            "params": {
                "statisMonth": "202601,202602,202603,202604,202605,202606,202607,202608,202609"
            },
            "rows": [
                {"statis_month": "202601", "cost": 1},
                {"statis_month": "202602", "cost": 2},
            ],
            "row_count": 2,
            "aggregates": {
                "cost_sum": 3.0,
                "cost_by_statis_month": {"202601": 1.0, "202602": 2.0},
            },
        },
        runtime,
    )
    ds = runtime.last_dataset
    assert ds is not None
    assert ds["row_count"] == 2
    assert len(ds["rows"]) == 2
    assert ds["aggregates"]["cost_sum"] == 3.0
    assert ds["aggregates"]["cost_by_statis_month"]["202601"] == 1.0
    assert len(ds["batches"]) == 1


def test_capture_same_params_replaces_batch():
    runtime = ToolRuntime()
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["cost"],
            "params": {"statisMonth": "202601"},
            "rows": [{"cost": 1}],
            "row_count": 1,
        },
        runtime,
    )
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["cost"],
            "params": {"statisMonth": "202601"},
            "rows": [{"cost": 99}],
            "row_count": 1,
        },
        runtime,
    )
    ds = runtime.last_dataset
    assert ds is not None
    assert ds["row_count"] == 1
    assert ds["rows"][0]["cost"] == 99
    assert len(ds["batches"]) == 1


def test_stuck_planning_detected_as_narration():
    text = "每次调用会覆盖 rows，所以我需要重新规划：逐月查询再沙箱。"
    assert _looks_like_tool_narration(text) is True
