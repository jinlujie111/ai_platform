"""Request vs response month fields must not be mixed."""

from app.services.api_datasource import _row_cost_aggregates
from app.services.chat_agent import ToolRuntime, _capture_dataset


def test_aggregates_use_response_statis_month_not_request_name():
    rows = [
        {"statis_month": "202601", "cost": 10.5},
        {"statis_month": "202601", "cost": 1.5},
        {"statis_month": "202602", "cost": 20},
    ]
    agg = _row_cost_aggregates(rows)
    assert agg["cost_sum"] == 32.0
    assert agg["cost_by_statis_month"]["202601"] == 12.0
    assert agg["cost_by_statis_month"]["202602"] == 20.0
    assert agg["month_field"] == "statis_month"


def test_aggregates_also_accept_response_camel_case_month():
    rows = [{"statisMonth": "202603", "cost": 3}]
    agg = _row_cost_aggregates(rows)
    assert agg["cost_by_statis_month"]["202603"] == 3.0
    assert agg["month_field"] == "statisMonth"


def test_capture_does_not_stamp_request_params_onto_rows():
    runtime = ToolRuntime()
    _capture_dataset(
        "query_api_datasource",
        {
            "columns": ["statis_month", "cost"],
            "params": {"statisMonth": "202601,202602", "queryType": "page"},
            "rows": [{"statis_month": "202601", "cost": 1}],
            "row_count": 1,
            "aggregates": {"cost_sum": 1, "cost_by_statis_month": {"202601": 1}},
        },
        runtime,
    )
    row = runtime.last_dataset["rows"][0]
    assert "statis_month" in row
    assert "statisMonth" not in row
