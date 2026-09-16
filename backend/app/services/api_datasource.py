"""HTTP API datasources (e.g. dws_dac_cost_product_v2_m)."""
from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any
from urllib.parse import urlparse

import httpx

from ..models import DataSource

API_DS_TYPES = {"api", "http", "https"}
SUCCESS_CODES = {"000000", "0", "200", 0, 200}
DEFAULT_TIMEOUT = 30.0
ALL_QUERY_TIMEOUT = 120.0
DEFAULT_MAX_ROWS = 100
ALL_QUERY_CAP = 50000
# Safety bound when walking pages (independent of total reported by upstream).
MAX_PAGE_WALKS = 5000

COST_PRODUCT_RESPONSE_FIELDS: list[dict[str, str]] = [
    {"name": "statisMonth", "type": "string", "comment": "账单月份"},
    {"name": "source", "type": "string", "comment": "环境:1—正式环境,2—预发环境"},
    {"name": "apiType", "type": "string", "comment": "Api类型:dac_ice,dac_api"},
    {"name": "compCode", "type": "string", "comment": "供应商代码"},
    {"name": "compNameThrid", "type": "string", "comment": "供应商"},
    {"name": "productCode", "type": "string", "comment": "海纳英文名"},
    {"name": "productName", "type": "string", "comment": "海纳中文名"},
    {"name": "thirdName", "type": "string", "comment": "三方接口名称"},
    {"name": "clientType", "type": "string", "comment": "客户端类型代码"},
    {"name": "telType", "type": "string", "comment": "运营商代码"},
    {"name": "businessTypeCode1", "type": "string", "comment": "业务线"},
    {"name": "businessTypeCode2", "type": "string", "comment": ""},
    {"name": "apiCode", "type": "string", "comment": "ApiCode"},
    {"name": "cusUsername", "type": "string", "comment": "DTS账号"},
    {"name": "codeType", "type": "string", "comment": "用户类型"},
    {"name": "compZone", "type": "string", "comment": "所属大区"},
    {"name": "priority", "type": "string", "comment": "客户等级"},
    {"name": "compId", "type": "string", "comment": "公司ID"},
    {"name": "compName", "type": "string", "comment": "客户名称"},
    {"name": "dtsCompName", "type": "string", "comment": "客户名称"},
    {"name": "brproductCode", "type": "string", "comment": "百融产品英文名"},
    {"name": "brproductName", "type": "string", "comment": "百融产品"},
    {"name": "customerId", "type": "string", "comment": "整合apicode，涉及到公共账号"},
    {"name": "customerName", "type": "string", "comment": "公共公司名称"},
    {"name": "flagQa", "type": "string", "comment": "是否QA账号代码"},
    {"name": "flagQaName", "type": "string", "comment": "是否QA账号"},
    {"name": "totalCnt", "type": "int", "comment": "总请求条数"},
    {"name": "timeoutCnt", "type": "int", "comment": "超1s请求条数"},
    {"name": "checkfailCnt", "type": "int", "comment": "校验失败条数"},
    {"name": "cacheCnt", "type": "int", "comment": "命中HC条数"},
    {"name": "d3CacheCnt", "type": "int", "comment": "命中三方HC条数"},
    {"name": "d2CacheCnt", "type": "int", "comment": "命中自有二要素HC条数"},
    {"name": "d3CacheCleCnt", "type": "int", "comment": "命中自有三要素HC条数"},
    {"name": "validCnt", "type": "int", "comment": "总有效条数"},
    {"name": "d3TotalCnt", "type": "int", "comment": "三方请求总条数"},
    {"name": "d3SuccCnt", "type": "int", "comment": "三方请求成功条数"},
    {"name": "d3ExceptCnt", "type": "int", "comment": "三方请求异常条数"},
    {"name": "d3TimeoutCnt", "type": "int", "comment": "三方请求超时条数"},
    {"name": "d3ValidCnt", "type": "int", "comment": "三方付费条数"},
    {"name": "flagPrice", "type": "string", "comment": "是否存在单价"},
    {"name": "price", "type": "double", "comment": "测算单价"},
    {"name": "cost", "type": "double", "comment": "测算成本"},
    {"name": "chargeType", "type": "string", "comment": "数据类型"},
]

RESULT_CODES = {
    "000000": "成功",
    "100002": "内部错误",
    "100003": "参数错误",
    "100014": "访问权限受制，禁止访问！",
    "500007": "SQL模板解析异常",
    "500008": "数据查询异常",
    "500021": "IP访问受限",
    "500023": "查询数据量超限，请修改筛选条件",
    "500024": "请求路径不存在",
    "500025": "接口配置错误",
}

API_CATALOGS: dict[str, dict[str, Any]] = {
    "dws_dac_cost_product_v2_m": {
        "id": "dws_dac_cost_product_v2_m",
        "name": "成本产品月表",
        "description": "dws_dac_cost_product_v2_m 测算成本接口（V2.3）",
        "version": "V2.3",
        "method": "POST",
        "content_type": "application/json",
        "protocol": "http",
        "default_url": "http://script-govern.100credit.cn/rest/srm/costProduct",
        "virtual_table": "dws_dac_cost_product_v2_m",
        "query_modes": {
            "all": "全量查询（单次请求，上限 50000）",
            "page": "分页拉取全部（自动翻页合并，上限 50000）",
        },
        "max_all_rows": ALL_QUERY_CAP,
        "default_page_size": 10,
        "token_in": "body",
        "token_field": "token",
        "request_params": [
            {
                "name": "statisMonth",
                "type": "string",
                "required": True,
                "comment": "账单月份，按月填写：202202",
            },
            {
                "name": "compCode",
                "type": "string",
                "required": False,
                "comment": "供应商代码",
            },
            {
                "name": "source",
                "type": "string",
                "required": False,
                "comment": "环境: 正式 / 预发",
            },
            {
                "name": "token",
                "type": "string",
                "required": True,
                "comment": "应用 token（保存在数据源配置中，调用时自动带上）",
            },
            {
                "name": "queryType",
                "type": "string",
                "required": True,
                "comment": "all=单次全量；page=自动翻页拉全量",
            },
            {
                "name": "currentPage",
                "type": "int",
                "required": False,
                "comment": "起始页（分页拉全量时从 1 起翻）",
            },
            {
                "name": "pageSize",
                "type": "int",
                "required": False,
                "comment": "每页条数（分页默认 10，系统会连续请求直到取完）",
            },
        ],
        "response_fields": COST_PRODUCT_RESPONSE_FIELDS,
        "result_codes": RESULT_CODES,
    }
}

DEFAULT_CATALOG_ID = "dws_dac_cost_product_v2_m"


def is_api_datasource(ds_type: str | None) -> bool:
    return (ds_type or "").lower().strip() in API_DS_TYPES


def list_catalogs() -> list[dict[str, Any]]:
    return [public_catalog(item) for item in API_CATALOGS.values()]


def public_catalog(catalog: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": catalog["id"],
        "name": catalog["name"],
        "description": catalog.get("description") or "",
        "version": catalog.get("version") or "",
        "method": catalog.get("method") or "POST",
        "content_type": catalog.get("content_type") or "application/json",
        "default_url": catalog.get("default_url") or "",
        "virtual_table": catalog.get("virtual_table") or catalog["id"],
        "query_modes": catalog.get("query_modes") or {},
        "default_page_size": catalog.get("default_page_size") or 10,
        "request_params": catalog.get("request_params") or [],
        "response_fields": catalog.get("response_fields") or [],
        "result_codes": catalog.get("result_codes") or {},
    }


def parse_extra_config(raw: str | None) -> dict[str, Any]:
    text = (raw or "").strip()
    if not text or not text.startswith("{"):
        return {}
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


def dump_extra_config(config: dict[str, Any]) -> str:
    return json.dumps(config, ensure_ascii=False, separators=(",", ":"))


def get_catalog(catalog_id: str | None) -> dict[str, Any]:
    key = (catalog_id or "").strip() or DEFAULT_CATALOG_ID
    catalog = API_CATALOGS.get(key)
    if not catalog:
        raise ValueError(f"未知接口目录：{key}")
    return catalog


def resolve_catalog(ds: DataSource) -> dict[str, Any]:
    extra = parse_extra_config(ds.extra)
    catalog_id = (
        str(extra.get("catalog") or "").strip()
        or str(ds.database or "").strip()
        or DEFAULT_CATALOG_ID
    )
    if catalog_id == "custom":
        return {
            "id": "custom",
            "name": ds.name or "自定义接口",
            "description": extra.get("description") or "自定义 HTTP JSON 接口",
            "method": str(extra.get("method") or "POST").upper(),
            "content_type": extra.get("content_type") or "application/json",
            "default_url": ds.host or "",
            "virtual_table": extra.get("virtual_table") or ds.name or "api",
            "query_modes": extra.get("query_modes") or {},
            "default_page_size": int(extra.get("default_page_size") or 10),
            "token_in": extra.get("token_in") or "body",
            "token_field": extra.get("token_field") or "token",
            "request_params": normalize_schema_params(extra.get("request_params")),
            "response_fields": normalize_schema_fields(extra.get("response_fields")),
            "result_codes": extra.get("result_codes") or RESULT_CODES,
            "defaults": extra.get("defaults") or {},
        }
    catalog = dict(get_catalog(catalog_id))
    catalog["defaults"] = extra.get("defaults") or {}
    if extra.get("method"):
        catalog["method"] = str(extra["method"]).upper()
    if isinstance(extra.get("request_params"), list):
        catalog["request_params"] = normalize_schema_params(extra.get("request_params"))
    if isinstance(extra.get("response_fields"), list):
        catalog["response_fields"] = normalize_schema_fields(extra.get("response_fields"))
    return catalog


def normalize_schema_params(items: list[Any] | None) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in items or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        rows.append(
            {
                "name": name,
                "type": str(item.get("type") or "string").strip() or "string",
                "required": bool(item.get("required")),
                "comment": str(item.get("comment") or "").strip(),
            }
        )
    return rows


def normalize_schema_fields(items: list[Any] | None) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in items or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        rows.append(
            {
                "name": name,
                "type": str(item.get("type") or "string").strip() or "string",
                "comment": str(item.get("comment") or "").strip(),
            }
        )
    return rows


def normalize_api_url(url: str) -> str:
    value = (url or "").strip()
    if not value:
        raise ValueError("请填写接口地址")
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("请输入有效的 HTTP(S) 接口地址")
    return value


def _plain_token(ds: DataSource) -> str:
    try:
        from .secret_box import decrypt_secret

        return decrypt_secret(ds.password) or ""
    except Exception:
        return ds.password or ""


def current_statis_month() -> str:
    return datetime.now().strftime("%Y%m")


def _json_safe(value: Any) -> Any:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    try:
        json.dumps(value)
        return value
    except TypeError:
        return str(value)


def extract_rows(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [item if isinstance(item, dict) else {"value": item} for item in payload]
    if not isinstance(payload, dict):
        return []
    meta_keys = {
        "total", "totalCount", "total_count", "count", "rowCount",
        "page", "pageSize", "currentPage", "code", "msg", "message",
        "success", "ok", "status",
    }
    list_keys = (
        "data", "rows", "list", "records", "result", "content", "items",
        "dataList", "pageData", "datas",
    )
    for key in list_keys:
        value = payload.get(key)
        if isinstance(value, list):
            return [item if isinstance(item, dict) else {"value": item} for item in value]
        if isinstance(value, dict):
            nested = extract_rows(value)
            if nested:
                return nested
            if any(item not in meta_keys for item in value.keys()):
                return [value]
    return []


def extract_total(payload: Any, rows: list[dict[str, Any]]) -> int:
    if isinstance(payload, dict):
        for key in ("total", "totalCount", "total_count", "count", "rowCount"):
            if key in payload:
                try:
                    return int(payload[key])
                except (TypeError, ValueError):
                    pass
        data = payload.get("data")
        if isinstance(data, dict):
            return extract_total(data, rows)
    return len(rows)


def extract_code(payload: Any) -> Any:
    if not isinstance(payload, dict):
        return None
    for key in ("code", "respCode", "resultCode", "status"):
        if key in payload:
            return payload[key]
    return None


def extract_message(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    for key in ("msg", "message", "error", "detail", "errMsg"):
        value = payload.get(key)
        if value:
            return str(value)
    return ""


def code_ok(code: Any) -> bool:
    if code is None:
        return True
    return code in SUCCESS_CODES or str(code) in {str(item) for item in SUCCESS_CODES}


def _preview_payload(payload: Any, limit: int = 2500) -> str:
    try:
        text = json.dumps(payload, ensure_ascii=False, default=str)
    except Exception:
        text = str(payload)
    text = text.strip()
    if len(text) > limit:
        return text[:limit] + "…"
    return text


def _looks_like_hint(value: Any) -> bool:
    text = str(value or "").strip()
    if not text or text in {"undefined", "null"}:
        return True
    if re.fullmatch(r"\d+", text):
        return False
    if re.search(r"(可选|必填|填写|例如|placeholder)", text, re.I):
        return True
    if ("：" in text or ":" in text) and any(token in text for token in ("环境", "正式", "测试", "预发", "供应商", "客户")):
        return True
    return False


def _coerce_params(catalog: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    types = {
        str(item.get("name") or ""): str(item.get("type") or "string")
        for item in (catalog.get("request_params") or [])
        if item.get("name")
    }
    cleaned: dict[str, Any] = {}
    for key, value in (params or {}).items():
        if value is None or value == "" or _looks_like_hint(value):
            continue
        kind = types.get(key, "string")
        if kind in {"int", "integer"}:
            try:
                cleaned[key] = int(value)
                continue
            except (TypeError, ValueError):
                pass
        cleaned[key] = value
    return cleaned


def _apply_defaults(catalog: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    defaults = catalog.get("defaults") or {}
    if isinstance(defaults, dict):
        merged.update(_coerce_params(catalog, defaults))
    merged.update(_coerce_params(catalog, params or {}))
    query_type = str(merged.get("queryType") or "page").strip() or "page"
    merged["queryType"] = query_type
    if query_type != "all":
        merged.setdefault("currentPage", 1)
        merged.setdefault("pageSize", catalog.get("default_page_size") or 10)
    return merged


def configured_query_type(ds: DataSource) -> str:
    """Datasource UI 上保存的查询方式：all / page / 空。"""
    catalog = resolve_catalog(ds)
    value = str((catalog.get("defaults") or {}).get("queryType") or "").strip().lower()
    return value if value in {"all", "page"} else ""


def prepare_agent_api_query(
    ds: DataSource,
    params: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], int, float]:
    """Agent 调用时以数据源「查询方式」为准。

    - all：单次上游全量，本地最多 50000
    - page：自动翻页合并全部，本地最多 50000
    """
    catalog = resolve_catalog(ds)
    merged = dict(params or {})
    mode = configured_query_type(ds)
    if mode == "all":
        merged["queryType"] = "all"
        merged.pop("currentPage", None)
        merged.pop("pageSize", None)
        return merged, ALL_QUERY_CAP, ALL_QUERY_TIMEOUT
    if mode == "page":
        merged["queryType"] = "page"
        merged["currentPage"] = 1
        merged.setdefault("pageSize", catalog.get("default_page_size") or 10)
        return merged, ALL_QUERY_CAP, ALL_QUERY_TIMEOUT
    return merged, DEFAULT_MAX_ROWS, DEFAULT_TIMEOUT


def _inject_token(catalog: dict[str, Any], body: dict[str, Any], token: str) -> dict[str, Any]:
    field = str(catalog.get("token_field") or "token")
    if (catalog.get("token_in") or "body") == "body":
        body[field] = token
    return body


def _validate_required(catalog: dict[str, Any], body: dict[str, Any], *, skip_token: bool = True) -> None:
    missing: list[str] = []
    for item in catalog.get("request_params") or []:
        name = str(item.get("name") or "")
        if not name or not item.get("required"):
            continue
        if skip_token and name == (catalog.get("token_field") or "token"):
            continue
        if body.get(name) in (None, ""):
            missing.append(name)
    if missing:
        raise ValueError("缺少必填参数：" + "、".join(missing))


def _request_headers(catalog: dict[str, Any], token: str) -> dict[str, str]:
    headers = {
        "Accept": "application/json",
        "Content-Type": catalog.get("content_type") or "application/json",
    }
    if (catalog.get("token_in") or "body") == "header" and token:
        field = str(catalog.get("token_field") or "token")
        if field.lower() == "authorization":
            headers["Authorization"] = token if " " in token else f"Bearer {token}"
        else:
            headers[field] = token
    return headers


def _http_json(
    *,
    method: str,
    url: str,
    headers: dict[str, str],
    body: dict[str, Any],
    timeout: float,
) -> tuple[int, Any, str]:
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            response = client.request(method, url, headers=headers, json=body)
    except httpx.TimeoutException as exc:
        raise ValueError(f"接口超时：{url}") from exc
    except httpx.RequestError as exc:
        raise ValueError(f"无法连接接口：{exc}") from exc

    text = response.text or ""
    try:
        payload = response.json()
    except Exception:
        payload = {"raw": text[:1000]}
    return response.status_code, payload, text


def _raise_for_api_error(status_code: int, payload: Any) -> tuple[Any, str]:
    code = extract_code(payload)
    message = extract_message(payload) or RESULT_CODES.get(str(code or ""), "")
    if status_code in {401, 403} or str(code) == "100014":
        raise ValueError(message or f"鉴权失败（HTTP {status_code}），请检查 token")
    if str(code) == "500021":
        raise ValueError("IP 访问受限，请确认调用出口 IP 已加白")
    if not (200 <= status_code < 300):
        raise ValueError(message or f"接口 HTTP {status_code}")
    if code is not None and not code_ok(code):
        raise ValueError(message or f"接口返回失败码 {code}")
    return code, message or "成功"


def _columns_from_rows(rows: list[dict[str, Any]], catalog: dict[str, Any]) -> list[str]:
    columns: list[str] = []
    for row in rows:
        for key in row.keys():
            if key not in columns:
                columns.append(str(key))
    if not columns:
        columns = [item["name"] for item in (catalog.get("response_fields") or []) if item.get("name")]
    return columns


def invoke_api(
    ds: DataSource,
    params: dict[str, Any] | None = None,
    *,
    max_rows: int = DEFAULT_MAX_ROWS,
    timeout: float = DEFAULT_TIMEOUT,
    paginate_all: bool = True,
) -> dict[str, Any]:
    """Invoke upstream API.

    When queryType=page and paginate_all=True (default), walk currentPage=1..N
    until empty/short page, total reached, or ALL_QUERY_CAP.
    Connection tests should pass paginate_all=False.
    """
    catalog = resolve_catalog(ds)
    url = normalize_api_url(ds.host or catalog.get("default_url") or "")
    token = _plain_token(ds)
    if not token:
        raise ValueError("请配置应用 token")
    body = _apply_defaults(catalog, params or {})
    _validate_required(catalog, body)
    method = str(catalog.get("method") or "POST").upper()
    headers = _request_headers(catalog, token)
    cap = max(1, min(int(max_rows or DEFAULT_MAX_ROWS), ALL_QUERY_CAP))
    query_type = str(body.get("queryType") or "page").strip() or "page"
    token_field = str(catalog.get("token_field") or "token")

    walk_pages = paginate_all and query_type != "all"
    if not walk_pages:
        req_body = _inject_token(catalog, dict(body), token)
        status_code, payload, _text = _http_json(
            method=method, url=url, headers=headers, body=req_body, timeout=timeout
        )
        code, message = _raise_for_api_error(status_code, payload)
        rows = [_json_safe(item) for item in extract_rows(payload)]
        total = extract_total(payload, rows)
        truncated = len(rows) > cap
        clipped = rows[:cap]
        public_params = {k: v for k, v in body.items() if k != token_field}
        return {
            "ok": True,
            "catalog": catalog.get("id"),
            "virtual_table": catalog.get("virtual_table") or catalog.get("id"),
            "url": url,
            "method": method,
            "params": public_params,
            "code": code if code is not None else "000000",
            "message": message or "成功",
            "columns": _columns_from_rows(clipped, catalog),
            "rows": clipped,
            "row_count": len(clipped),
            "total": total,
            "truncated": truncated or (total > len(clipped)),
            "pages_fetched": 1,
            "raw_preview": _preview_payload(payload),
        }

    try:
        page_size = int(body.get("pageSize") or catalog.get("default_page_size") or 10)
    except (TypeError, ValueError):
        page_size = 10
    page_size = max(1, min(page_size, ALL_QUERY_CAP))

    try:
        start_page = int(body.get("currentPage") or 1)
    except (TypeError, ValueError):
        start_page = 1
    start_page = max(1, start_page)

    all_rows: list[dict[str, Any]] = []
    total: int | None = None
    last_payload: Any = None
    last_code: Any = "000000"
    last_message = "成功"
    pages_fetched = 0
    page = start_page
    max_walks = min(MAX_PAGE_WALKS, (cap // page_size) + 2)

    while pages_fetched < max_walks and len(all_rows) < cap:
        page_body = dict(body)
        page_body["queryType"] = "page"
        page_body["currentPage"] = page
        page_body["pageSize"] = page_size
        req_body = _inject_token(catalog, page_body, token)
        status_code, payload, _text = _http_json(
            method=method, url=url, headers=headers, body=req_body, timeout=timeout
        )
        code, message = _raise_for_api_error(status_code, payload)
        last_payload = payload
        last_code = code if code is not None else "000000"
        last_message = message or "成功"
        page_rows = [_json_safe(item) for item in extract_rows(payload)]
        pages_fetched += 1
        if total is None:
            total = extract_total(payload, page_rows)
        if not page_rows:
            break
        remaining = cap - len(all_rows)
        all_rows.extend(page_rows[:remaining])
        if len(page_rows) < page_size:
            break
        if total is not None and len(all_rows) >= int(total):
            break
        if len(all_rows) >= cap:
            break
        page += 1

    clipped = all_rows[:cap]
    reported_total = int(total) if total is not None else len(clipped)
    truncated = len(all_rows) > cap or reported_total > len(clipped)
    public_params = {
        k: v for k, v in body.items() if k != token_field
    }
    public_params["queryType"] = "page"
    public_params["currentPage"] = start_page
    public_params["pageSize"] = page_size
    public_params["pagesFetched"] = pages_fetched
    return {
        "ok": True,
        "catalog": catalog.get("id"),
        "virtual_table": catalog.get("virtual_table") or catalog.get("id"),
        "url": url,
        "method": method,
        "params": public_params,
        "code": last_code,
        "message": last_message,
        "columns": _columns_from_rows(clipped, catalog),
        "rows": clipped,
        "row_count": len(clipped),
        "total": reported_total,
        "truncated": truncated,
        "pages_fetched": pages_fetched,
        "raw_preview": _preview_payload(last_payload),
    }


def test_api_connection(
    ds: DataSource,
    params: dict[str, Any] | None = None,
    *,
    max_rows: int = 5,
) -> dict[str, Any]:
    catalog = resolve_catalog(ds)
    extra = parse_extra_config(ds.extra)
    defaults = extra.get("defaults") if isinstance(extra.get("defaults"), dict) else {}
    merged: dict[str, Any] = {}
    if isinstance(defaults, dict):
        merged.update(_coerce_params(catalog, defaults))
    merged.update(_coerce_params(catalog, params or {}))
    merged.setdefault("queryType", "page")
    if str(merged.get("queryType") or "page") != "all":
        merged.setdefault("currentPage", 1)
        merged.setdefault("pageSize", min(5, int(catalog.get("default_page_size") or 10)))

    result = invoke_api(
        ds,
        merged,
        max_rows=max(1, min(int(max_rows or 5), 50)),
        timeout=20.0,
        paginate_all=False,
    )
    rows = result.get("rows") or []
    fail = {
        "ok": False,
        "catalog": result.get("catalog"),
        "probed_url": result.get("url"),
        "code": result.get("code"),
        "params": result.get("params"),
        "payload_preview": result.get("raw_preview") or "",
        "columns": result.get("columns") or [],
        "rows": rows[:5],
        "row_count": result.get("row_count") or 0,
        "total": result.get("total") or 0,
    }
    if not rows:
        fail["message"] = "接口已连通，但未返回业务数据。请调整参数后再测。"
        return fail

    columns = [str(item) for item in (result.get("columns") or [])]
    if not columns and rows:
        columns = [str(key) for key in rows[0].keys()]
    column_set = set(columns)
    expected = [
        str(item.get("name"))
        for item in (catalog.get("response_fields") or [])
        if item.get("name")
    ]
    matched = [name for name in expected if name in column_set]
    missing = [name for name in expected if name not in column_set]
    if expected and not matched:
        preview = "、".join(expected[:8])
        fail["message"] = f"返回数据中没有配置的响应字段（期望 {preview}），测试不通过"
        fail["matched_fields"] = matched
        fail["missing_fields"] = missing
        fail["columns"] = columns
        return fail

    hit = len(matched) if expected else len(columns)
    return {
        "ok": True,
        "message": (
            f"测试通过，返回 {result.get('row_count')} 条"
            + (f"，命中 {hit} 个响应字段" if expected else "")
        ),
        "catalog": result.get("catalog"),
        "probed_url": result.get("url"),
        "code": result.get("code"),
        "params": result.get("params"),
        "matched_fields": matched,
        "missing_fields": missing,
        "columns": columns,
        "rows": rows[:5],
        "row_count": result.get("row_count"),
        "total": result.get("total"),
        "payload_preview": result.get("raw_preview") or "",
    }


def list_virtual_tables(ds: DataSource) -> dict[str, Any]:
    catalog = resolve_catalog(ds)
    table = str(catalog.get("virtual_table") or catalog.get("id") or "api")
    return {
        "ok": True,
        "sql": "",
        "columns": ["table_schema", "table_name", "kind", "description"],
        "rows": [
            {
                "table_schema": "api",
                "table_name": table,
                "kind": "http_api",
                "description": catalog.get("description") or catalog.get("name") or "",
            }
        ],
        "row_count": 1,
        "truncated": False,
        "catalog": catalog.get("id"),
        "message": "接口数据源以虚拟表形式暴露，请用 query_api_datasource 查询。",
    }


def describe_virtual_table(ds: DataSource, table_name: str | None = None) -> dict[str, Any]:
    catalog = resolve_catalog(ds)
    expected = str(catalog.get("virtual_table") or catalog.get("id") or "")
    given = (table_name or "").strip()
    if given and expected and given.lower() not in {expected.lower(), expected.lower().split(".")[-1]}:
        if not re.match(r"^[A-Za-z0-9_\.]+$", given):
            raise ValueError("表名不合法")
        raise ValueError(f"接口数据源仅有虚拟表 {expected}")
    rows = []
    for item in catalog.get("response_fields") or []:
        rows.append(
            {
                "column_name": item.get("name"),
                "data_type": item.get("type"),
                "is_nullable": "YES",
                "column_comment": item.get("comment") or "",
            }
        )
    request_rows = []
    for item in catalog.get("request_params") or []:
        if item.get("name") == (catalog.get("token_field") or "token"):
            continue
        request_rows.append(
            {
                "name": item.get("name"),
                "type": item.get("type"),
                "required": bool(item.get("required")),
                "comment": item.get("comment") or "",
            }
        )
    return {
        "ok": True,
        "sql": "",
        "columns": ["column_name", "data_type", "is_nullable", "column_comment"],
        "rows": rows,
        "row_count": len(rows),
        "truncated": False,
        "catalog": catalog.get("id"),
        "virtual_table": expected,
        "request_params": request_rows,
        "message": "以上为接口响应字段；查询请调用 query_api_datasource。",
    }
