"""API meta for chat-trace request/response display."""

from app.services.chat_agent import ToolRuntime, _tool_api_meta
from app.models import DataSource


def _ds():
    return DataSource(
        id=2,
        name="三方成本详情表",
        type="api",
        host="http://example.com/cost",
        query_only=1,
    )


def test_tool_api_meta_includes_request_and_response():
    args = {"datasource_id": 2, "statisMonth": "202601,202602", "source": "正式"}
    result = {
        "ok": True,
        "url": "http://example.com/cost",
        "method": "POST",
        "params": {"statisMonth": "202601,202602", "source": "正式", "queryType": "page"},
        "code": "000000",
        "message": "成功",
        "columns": ["statisMonth", "cost"],
        "rows": [{"statisMonth": "202601", "cost": 1.2}, {"statisMonth": "202602", "cost": 3.4}],
        "row_count": 2,
        "total": 2,
        "raw_preview": '{"code":"000000"}',
    }
    meta = _tool_api_meta("query_api_datasource", args, result, [_ds()])
    assert meta is not None
    assert meta["request"]["statisMonth"] == "202601,202602"
    assert meta["response"]["rowCount"] == 2
    assert meta["response"]["sampleRows"][0]["cost"] == 1.2
    assert "token" not in meta["request"]


def test_tool_api_meta_request_before_result():
    meta = _tool_api_meta(
        "query_api_datasource",
        {"datasource_id": 2, "statisMonth": "202609"},
        None,
        [_ds()],
    )
    assert meta is not None
    assert meta["request"]["statisMonth"] == "202609"
    assert "response" not in meta
