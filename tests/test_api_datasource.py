import json

from backend.app.models import DataSource
from backend.app.services.api_datasource import (
    ALL_QUERY_CAP,
    DEFAULT_CATALOG_ID,
    extract_rows,
    invoke_api,
    list_catalogs,
    list_virtual_tables,
    describe_virtual_table,
    resolve_catalog,
)
from backend.app.services.chat_agent import (
    API_TOOL_NAMES,
    _compact_tool_result,
    filter_builtin_tools,
    build_datasource_context,
    execute_sql_tool,
)
from backend.app.services import datasource as ds_service


def _api_ds(**kwargs) -> DataSource:
    extra = kwargs.pop("extra", json.dumps({"catalog": DEFAULT_CATALOG_ID, "method": "POST"}))
    return DataSource(
        id=kwargs.pop("id", 7),
        name=kwargs.pop("name", "成本产品月表"),
        type="api",
        host=kwargs.pop("host", "http://script-govern.100credit.cn/rest/srm/costProduct"),
        extra=extra,
        password=kwargs.pop("password", "app-token"),
        query_only=1,
        **kwargs,
    )


def test_cost_product_catalog_is_published():
    catalogs = list_catalogs()
    ids = {item["id"] for item in catalogs}
    assert DEFAULT_CATALOG_ID in ids
    catalog = next(item for item in catalogs if item["id"] == DEFAULT_CATALOG_ID)
    assert catalog["method"] == "POST"
    assert catalog["default_url"].endswith("/rest/srm/costProduct")
    names = {item["name"] for item in catalog["request_params"]}
    assert {"statisMonth", "token", "queryType"} <= names


def test_list_and_describe_virtual_table():
    ds = _api_ds()
    tables = list_virtual_tables(ds)
    assert tables["row_count"] == 1
    assert tables["rows"][0]["table_name"] == DEFAULT_CATALOG_ID
    described = describe_virtual_table(ds, DEFAULT_CATALOG_ID)
    columns = {row["column_name"] for row in described["rows"]}
    assert {"cost", "price", "statisMonth", "productName"} <= columns


def test_invoke_api_injects_token_and_parses_rows(monkeypatch):
    captured = {}

    class FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {
                "code": "000000",
                "data": [
                    {"statisMonth": "202202", "compCode": "C01", "cost": 12.5, "price": 0.1},
                    {"statisMonth": "202202", "compCode": "C02", "cost": 3.0, "price": 0.2},
                ],
                "total": 2,
            }

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, method, url, headers=None, json=None):
            captured["method"] = method
            captured["url"] = url
            captured["json"] = json
            return FakeResp()

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    result = invoke_api(
        _api_ds(),
        {"statisMonth": "202202", "queryType": "page", "pageSize": 10},
        max_rows=100,
    )
    assert captured["method"] == "POST"
    assert captured["json"]["token"] == "app-token"
    assert captured["json"]["statisMonth"] == "202202"
    assert "token" not in result["params"]
    assert result["ok"] is True
    assert result["row_count"] == 2
    assert result["rows"][0]["cost"] == 12.5
    assert result["aggregates"]["cost_sum"] == 15.5
    assert result["aggregates"]["cost_by_statis_month"]["202202"] == 15.5


def test_invoke_rejects_missing_month():
    ds = _api_ds()
    try:
        invoke_api(ds, {"queryType": "page"})
        raise AssertionError("expected missing month")
    except ValueError as exc:
        assert "statisMonth" in str(exc)


def _fake_http(monkeypatch, payload):
    class FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return payload

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, *args, **kwargs):
            return FakeResp()

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)


def test_api_connection_requires_params_and_expected_fields(monkeypatch):
    ds = _api_ds()
    try:
        ds_service.test_connection(ds, params={"queryType": "page"})
        raise AssertionError("expected missing month")
    except ValueError as exc:
        assert "statisMonth" in str(exc)

    _fake_http(monkeypatch, {"code": "000000", "data": []})
    empty = ds_service.test_connection(ds, params={"statisMonth": "202202"})
    assert empty["ok"] is False
    assert "未返回业务数据" in empty["message"]
    assert empty.get("payload_preview")

    _fake_http(
        monkeypatch,
        {
            "code": "000000",
            "data": {
                "codeRecords": None,
                "currentPage": 1,
                "pageSize": 5,
                "records": [],
                "total": 0,
            },
            "message": "成功",
        },
    )
    empty_page = ds_service.test_connection(ds, params={"statisMonth": "202608,202607"})
    assert empty_page["ok"] is False
    assert "未返回业务数据" in empty_page["message"]
    assert "响应字段" not in empty_page["message"]

    _fake_http(monkeypatch, {"code": "000000", "data": {"statisMonth": "202202", "cost": 8.8}})
    as_object = ds_service.test_connection(ds, params={"statisMonth": "202202"})
    assert as_object["ok"] is True
    assert as_object["row_count"] == 1

    _fake_http(monkeypatch, {"code": "000000", "data": [{"unrelated": 1}]})
    missing = ds_service.test_connection(ds, params={"statisMonth": "202202"})
    assert missing["ok"] is False
    assert "响应字段" in missing["message"]

    _fake_http(
        monkeypatch,
        {
            "code": "000000",
            "data": [{"statisMonth": "202202", "compCode": "C01", "cost": 12.5, "price": 0.1}],
            "total": 1,
        },
    )
    result = ds_service.test_connection(ds, params={"statisMonth": "202202", "queryType": "page"})
    assert result["ok"] is True
    assert result["row_count"] == 1
    assert "cost" in result["matched_fields"]
    assert "测试通过" in result["message"]


def test_extra_schema_overrides_catalog():
    extra = json.dumps(
        {
            "catalog": DEFAULT_CATALOG_ID,
            "request_params": [
                {"name": "statisMonth", "type": "string", "required": False, "comment": "月份"},
                {"name": "bizLine", "type": "string", "required": True, "comment": "业务线"},
            ],
            "response_fields": [
                {"name": "cost", "type": "double", "comment": "成本"},
            ],
        }
    )
    ds = _api_ds(extra=extra)
    catalog = resolve_catalog(ds)
    names = [item["name"] for item in catalog["request_params"]]
    assert names == ["statisMonth", "bizLine"]
    assert catalog["request_params"][1]["required"] is True
    described = describe_virtual_table(ds)
    assert {row["column_name"] for row in described["rows"]} == {"cost"}
    try:
        invoke_api(ds, {"queryType": "page"})
        raise AssertionError("expected missing bizLine")
    except ValueError as exc:
        assert "bizLine" in str(exc)


def test_sql_tools_dispatch_to_api(monkeypatch):
    ds = _api_ds(id=3)
    listed = execute_sql_tool("list_tables", {"datasource_id": 3}, [ds])
    assert listed["rows"][0]["table_name"] == DEFAULT_CATALOG_ID

    class FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {"code": "000000", "data": [{"statisMonth": "202410", "cost": 1}]}

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, *args, **kwargs):
            return FakeResp()

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    queried = execute_sql_tool(
        "query_api_datasource",
        {"datasource_id": 3, "statisMonth": "202410"},
        [ds],
    )
    assert queried["row_count"] == 1


def test_agent_honors_datasource_all_query_cap(monkeypatch):
    captured = {}
    rows = [{"statisMonth": "202605", "compCode": "qcc", "cost": i} for i in range(150)]

    class FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {"code": "000000", "data": rows, "total": 150}

    class FakeClient:
        def __init__(self, *args, **kwargs):
            captured["timeout"] = kwargs.get("timeout")

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, method, url, headers=None, json=None):
            captured["json"] = json
            return FakeResp()

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    ds = _api_ds(
        id=8,
        extra=json.dumps(
            {
                "catalog": DEFAULT_CATALOG_ID,
                "method": "POST",
                "defaults": {"queryType": "all"},
            }
        ),
    )
    result = execute_sql_tool(
        "query_api_datasource",
        {
            "datasource_id": 8,
            "statisMonth": "202605",
            "compCode": "qcc",
            "queryType": "page",
            "pageSize": 10,
        },
        [ds],
    )
    assert captured["json"]["queryType"] == "all"
    assert "pageSize" not in captured["json"]
    assert captured["timeout"] == 120.0
    assert result["row_count"] == 150
    assert result["truncated"] is False
    compact = _compact_tool_result("query_api_datasource", result)
    assert compact["row_count"] == 150
    assert len(compact["rows"]) == 20
    assert compact["truncated"] is True


def test_agent_all_query_clips_at_50000(monkeypatch):
    class FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {
                "code": "000000",
                "data": [{"cost": 1} for _ in range(ALL_QUERY_CAP + 3)],
                "total": ALL_QUERY_CAP + 3,
            }

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, *args, **kwargs):
            return FakeResp()

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    ds = _api_ds(
        extra=json.dumps(
            {
                "catalog": DEFAULT_CATALOG_ID,
                "method": "POST",
                "defaults": {"queryType": "all"},
            }
        ),
    )
    result = execute_sql_tool(
        "query_api_datasource",
        {"datasource_id": 7, "statisMonth": "202605"},
        [ds],
    )
    assert result["row_count"] == ALL_QUERY_CAP
    assert result["truncated"] is True


def test_api_datasource_is_not_writable():
    ds = _api_ds()
    try:
        ds_service.assert_writable(ds)
        raise AssertionError("api ds should not be writable")
    except ValueError as exc:
        assert "HTTP 接口" in str(exc)


def test_filter_tools_for_api_only():
    tools = filter_builtin_tools(
        None,
        has_datasources=True,
        has_knowledge=False,
        allow_pipeline=False,
        has_api_datasources=True,
        has_sql_datasources=False,
    )
    names = {(item.get("function") or {}).get("name") for item in tools}
    assert API_TOOL_NAMES <= names
    assert "list_tables" in names
    assert "describe_table" in names
    assert "run_readonly_sql" not in names


def test_datasource_context_mentions_http_api():
    text = build_datasource_context([_api_ds()])
    assert "HTTP接口" in text
    assert "query_api_datasource" in text
    assert DEFAULT_CATALOG_ID in text
    all_ds = _api_ds(
        extra=json.dumps(
            {
                "catalog": DEFAULT_CATALOG_ID,
                "method": "POST",
                "defaults": {"queryType": "all"},
            }
        )
    )
    all_text = build_datasource_context([all_ds])
    assert "查询方式=all" in all_text
    assert "单次全量上限 50000" in all_text


def test_page_mode_walks_all_pages(monkeypatch):
    calls = []

    class FakeResp:
        def __init__(self, payload):
            self.status_code = 200
            self.text = ""
            self._payload = payload

        def json(self):
            return self._payload

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, method, url, headers=None, json=None):
            page = int((json or {}).get("currentPage") or 1)
            calls.append(page)
            if page == 1:
                data = [{"id": i, "cost": i} for i in range(1, 4)]
            elif page == 2:
                data = [{"id": i, "cost": i} for i in range(4, 7)]
            else:
                data = [{"id": 7, "cost": 7}]
            return FakeResp({"code": "000000", "data": data, "total": 7})

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    ds = _api_ds(
        extra=json.dumps(
            {
                "catalog": DEFAULT_CATALOG_ID,
                "method": "POST",
                "defaults": {"queryType": "page"},
            }
        )
    )
    result = execute_sql_tool(
        "query_api_datasource",
        {"datasource_id": 7, "statisMonth": "202605", "pageSize": 3},
        [ds],
    )
    assert calls == [1, 2, 3]
    assert result["row_count"] == 7
    assert result["pages_fetched"] == 3
    assert result["truncated"] is False
    assert [row["id"] for row in result["rows"]] == [1, 2, 3, 4, 5, 6, 7]


def test_page_mode_stops_at_cap(monkeypatch):
    class FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {
                "code": "000000",
                "data": [{"cost": 1} for _ in range(10)],
                "total": 100000,
            }

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, *args, **kwargs):
            return FakeResp()

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    ds = _api_ds(
        extra=json.dumps(
            {
                "catalog": DEFAULT_CATALOG_ID,
                "method": "POST",
                "defaults": {"queryType": "page"},
            }
        )
    )
    result = invoke_api(
        ds,
        {"statisMonth": "202605", "queryType": "page", "pageSize": 10},
        max_rows=25,
    )
    assert result["row_count"] == 25
    assert result["pages_fetched"] == 3
    assert result["truncated"] is True


def test_multi_month_passed_through_without_split(monkeypatch):
    """Multi-month statisMonth must stay one upstream call (honor all/page config)."""
    calls = []

    class FakeResp:
        def __init__(self, payload):
            self.status_code = 200
            self.text = ""
            self._payload = payload

        def json(self):
            return self._payload

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def request(self, method, url, headers=None, json=None):
            month = str((json or {}).get("statisMonth") or "")
            calls.append(month)
            rows = [
                {"statisMonth": "202601", "cost": 10.0},
                {"statisMonth": "202602", "cost": 20.0},
            ]
            return FakeResp({"code": "000000", "data": rows, "total": 2})

    monkeypatch.setattr("backend.app.services.api_datasource.httpx.Client", FakeClient)
    result = invoke_api(
        _api_ds(),
        {"statisMonth": "202601,202602", "queryType": "page", "pageSize": 10},
        max_rows=100,
    )
    assert calls == ["202601,202602"]
    assert result["params"].get("monthSplit") is not True
    assert result["aggregates"]["cost_by_statis_month"]["202601"] == 10.0
    assert result["aggregates"]["cost_by_statis_month"]["202602"] == 20.0
    assert result["aggregates"]["cost_sum"] == 30.0
    assert result["row_count"] == 2


def test_http_catalogs_and_create_api_datasource(client):
    registered = client.post(
        "/api/auth/register",
        json={"username": "api_ds_user", "password": "TestPass!234", "display_name": "API DS"},
    )
    assert registered.status_code in (200, 201), registered.text
    token = registered.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}

    catalogs = client.get("/api/datasources/catalogs", headers=headers)
    assert catalogs.status_code == 200
    assert any(item["id"] == DEFAULT_CATALOG_ID for item in catalogs.json()["catalogs"])

    created = client.post(
        "/api/datasources",
        headers=headers,
        json={
            "name": "成本产品月表-测试",
            "type": "api",
            "host": "http://script-govern.100credit.cn/rest/srm/costProduct",
            "database": DEFAULT_CATALOG_ID,
            "password": "secret-token",
            "extra": json.dumps({"catalog": DEFAULT_CATALOG_ID, "method": "POST"}),
            "query_only": False,
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["type"] == "api"
    assert body["query_only"] is True
    assert "password" not in body
    assert body["has_password"] is True
    assert DEFAULT_CATALOG_ID in (body.get("extra") or "")

