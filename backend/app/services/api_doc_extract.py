"""Extract HTTP API datasource catalog drafts from vendor interface documents."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from .parsers import API_DOC_EXTENSIONS, document_plain_text

EXTRACT_SYSTEM_PROMPT = """
你是接口文档结构化助手。根据用户提供的 HTTP/JSON 接口说明文档，抽取接入配置。
只输出一个 JSON 对象，不要 Markdown，不要解释。字段必须符合下列 schema：

{
  "name": "接口中文名",
  "description": "一句话描述",
  "version": "版本号，可空",
  "method": "GET|POST|PUT|DELETE",
  "content_type": "application/json",
  "default_url": "完整 URL，没有则空字符串",
  "virtual_table": "英文标识，可用路径末段或文档标题拼音缩写",
  "default_query_type": "page 或 all",
  "default_page_size": 10,
  "max_all_rows": 50000,
  "token_in": "body 或 header",
  "token_field": "token",
  "request_params": [
    {"name":"字段名","type":"string|int|double|bool","required":true,"comment":"备注"}
  ],
  "response_fields": [
    {"name":"字段名","type":"string|int|double|bool","comment":"备注"}
  ],
  "result_codes": {"000000":"成功"}
}

规则：
1. 只依据文档内容，不要编造 URL 或字段。
2. response_fields 取 records/data 列表元素字段，不要把 code/message/total 当业务字段。
3. token / queryType / currentPage / pageSize 若文档出现，保留在 request_params。
4. 查询方式含“分页”则 default_query_type=page，否则 all。
5. type 只能是 string/int/double/bool；必填看文档“是/否/Y/N/必填”。
""".strip()

_PARAM_TYPES = {"string", "int", "integer", "double", "float", "number", "bool", "boolean"}


def _norm_type(raw: Any) -> str:
    value = str(raw or "string").strip().lower()
    if value in {"integer", "int"}:
        return "int"
    if value in {"float", "number", "double"}:
        return "double"
    if value in {"bool", "boolean"}:
        return "bool"
    if value in _PARAM_TYPES:
        return "string" if value == "string" else value
    return "string"


def _truthy_required(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    text = str(raw or "").strip().lower()
    return text in {"1", "true", "yes", "y", "是", "必填", "required"}


def _slug_virtual_table(name: str, url: str) -> str:
    if url:
        path = url.rstrip("/").split("/")[-1]
        slug = re.sub(r"[^A-Za-z0-9_]+", "_", path).strip("_")
        if slug:
            return slug[:64]
    base = re.sub(r"[^A-Za-z0-9_]+", "_", name).strip("_")
    return (base or "api_table")[:64]


def normalize_catalog_draft(data: dict[str, Any], *, filename: str = "") -> dict[str, Any]:
    """Normalize LLM / heuristic output into custom catalog shape for the UI."""
    name = str(data.get("name") or "").strip() or Path(filename).stem or "未命名接口"
    url = str(data.get("default_url") or data.get("url") or "").strip()
    method = str(data.get("method") or "POST").strip().upper() or "POST"
    if method not in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
        method = "POST"
    query_type = str(data.get("default_query_type") or data.get("queryType") or "page").strip().lower()
    if query_type not in {"page", "all"}:
        query_type = "page"
    try:
        page_size = int(data.get("default_page_size") or 10)
    except (TypeError, ValueError):
        page_size = 10
    page_size = max(1, min(page_size, 5000))
    try:
        max_rows = int(data.get("max_all_rows") or 50000)
    except (TypeError, ValueError):
        max_rows = 50000
    max_rows = max(1, min(max_rows, 50000))

    request_params: list[dict[str, Any]] = []
    for item in data.get("request_params") or []:
        if not isinstance(item, dict):
            continue
        pname = str(item.get("name") or "").strip()
        if not pname:
            continue
        request_params.append(
            {
                "name": pname,
                "type": _norm_type(item.get("type")),
                "required": _truthy_required(item.get("required")),
                "comment": str(item.get("comment") or item.get("备注") or "").strip(),
            }
        )

    response_fields: list[dict[str, Any]] = []
    for item in data.get("response_fields") or []:
        if not isinstance(item, dict):
            continue
        fname = str(item.get("name") or "").strip()
        if not fname:
            continue
        response_fields.append(
            {
                "name": fname,
                "type": _norm_type(item.get("type")),
                "comment": str(item.get("comment") or item.get("备注") or "").strip(),
            }
        )

    result_codes: dict[str, str] = {}
    raw_codes = data.get("result_codes") or {}
    if isinstance(raw_codes, dict):
        for key, value in raw_codes.items():
            result_codes[str(key)] = str(value)

    token_in = str(data.get("token_in") or "body").strip().lower()
    if token_in not in {"body", "header"}:
        token_in = "body"
    token_field = str(data.get("token_field") or "token").strip() or "token"
    virtual = str(data.get("virtual_table") or "").strip() or _slug_virtual_table(name, url)

    return {
        "catalog": "custom",
        "name": name,
        "description": str(data.get("description") or "").strip(),
        "version": str(data.get("version") or "").strip(),
        "method": method,
        "content_type": str(data.get("content_type") or "application/json").strip()
        or "application/json",
        "default_url": url,
        "virtual_table": virtual,
        "default_query_type": query_type,
        "default_page_size": page_size,
        "max_all_rows": max_rows,
        "token_in": token_in,
        "token_field": token_field,
        "request_params": request_params,
        "response_fields": response_fields,
        "result_codes": result_codes,
        "query_modes": {
            "all": f"全量查询（单次请求，上限 {max_rows}）",
            "page": f"分页拉取全部（自动翻页合并，上限 {max_rows}）",
        },
    }


def _extract_json_object(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    if not raw:
        raise ValueError("模型未返回内容")
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, re.IGNORECASE)
    if fence:
        raw = fence.group(1).strip()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        start = raw.find("{")
        end = raw.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("模型返回不是合法 JSON") from None
        data = json.loads(raw[start : end + 1])
    if not isinstance(data, dict):
        raise ValueError("模型返回 JSON 根节点必须是对象")
    return data


def heuristic_extract(text: str, *, filename: str = "") -> dict[str, Any]:
    """Best-effort parse for common Chinese API doc layouts (fallback when LLM unavailable)."""
    cleaned = text.replace("\u0007", "\t")
    # Soft-wrap mashed Word XML: insert breaks before known section headers.
    cleaned = re.sub(
        r"(基本信息|请求方式|请求类型|返回类型|协议|描述|版本|API路径|查询设置|"
        r"查询方式|请求参数|响应设置|响应参数|响应样例|code码说明|错误码)",
        r"\n\1",
        cleaned,
    )
    draft: dict[str, Any] = {
        "name": Path(filename).stem if filename else "接口文档识别",
        "method": "POST",
        "content_type": "application/json",
        "default_url": "",
        "default_query_type": "page",
        "default_page_size": 10,
        "max_all_rows": 50000,
        "token_in": "body",
        "token_field": "token",
        "request_params": [],
        "response_fields": [],
        "result_codes": {},
    }

    title_m = re.search(r"^([^\n]{4,80})", cleaned.strip())
    if title_m:
        draft["name"] = title_m.group(1).strip()[:80]

    for key, pattern in (
        ("method", r"请求方式[:：]\s*([A-Za-z]+)"),
        ("version", r"版本[:：]\s*([^\n]+)"),
        ("description", r"描述[:：]\s*([^\n]+)"),
    ):
        m = re.search(pattern, cleaned)
        if m:
            draft[key] = m.group(1).strip()

    url_m = re.search(r"https?://[^\s\u0007\"'<>]+", cleaned)
    if url_m:
        draft["default_url"] = url_m.group(0).rstrip("，。；;）)")

    if re.search(r"分页", cleaned):
        draft["default_query_type"] = "page"
    elif re.search(r"全量", cleaned):
        draft["default_query_type"] = "all"

    page_m = re.search(r"(?:分页)?每页条数[:：]?\s*(\d+)", cleaned)
    if page_m:
        draft["default_page_size"] = int(page_m.group(1))
    cap_m = re.search(r"(?:全量查询)?条数上限[:：]?\s*(\d+)", cleaned)
    if cap_m:
        draft["max_all_rows"] = int(cap_m.group(1))

    # Request params: name + type (+ required) patterns even without clean tables
    known_req = [
        ("statisMonth", "string", True, "账单月份"),
        ("compCode", "string", False, "供应商代码"),
        ("product_code", "string", False, ""),
        ("productCode", "string", False, ""),
        ("source", "string", False, "环境"),
        ("token", "string", True, "应用token"),
        ("queryType", "string", True, "all=全量；page=分页"),
        ("currentPage", "int", False, "当前页数"),
        ("pageSize", "int", False, "每页条数"),
    ]
    param_names: set[str] = set()
    for name, typ, required, comment in known_req:
        if re.search(rf"\b{re.escape(name)}\b", cleaned):
            param_names.add(name)
            # required override from nearby 是/否 when possible
            near = re.search(
                rf"{re.escape(name)}\s+(?:string|String|int|double)\s+(是|否|Y|N|必填|选填)",
                cleaned,
                re.IGNORECASE,
            )
            req = required
            if near and near.group(1):
                req = _truthy_required(near.group(1))
            draft["request_params"].append(
                {"name": name, "type": typ, "required": req, "comment": comment}
            )

    # Generic camel/snake param scan in request section
    req_section = re.split(r"请求参数[:：]?", cleaned, maxsplit=1)
    resp_section = ""
    req_body = cleaned
    if len(req_section) > 1:
        rest = req_section[1]
        parts = re.split(r"响应设置|响应参数|响应样例|code码说明", rest, maxsplit=1)
        req_body = parts[0]
        if len(parts) > 1:
            resp_section = parts[1]

    for m in re.finditer(
        r"\b([A-Za-z_][\w]*)\b\s*(string|String|int|double|bool|boolean)\b\s*(是|否)?",
        req_body,
    ):
        name, typ, req_flag = m.group(1), m.group(2), m.group(3)
        if name.lower() in {"string", "int", "double", "bool", "boolean"}:
            continue
        if name in param_names:
            continue
        param_names.add(name)
        draft["request_params"].append(
            {
                "name": name,
                "type": _norm_type(typ),
                "required": _truthy_required(req_flag) if req_flag else False,
                "comment": "",
            }
        )

    # Response fields from sample JSON records[0]
    sample = re.search(r"\{\s*\"code\"\s*:\s*\"[^\"]+\"[\s\S]{20,12000}", cleaned)
    if sample:
        sample_text = sample.group(0)
        end = sample_text.rfind("}")
        if end > 0:
            try:
                payload = json.loads(sample_text[: end + 1])
                data_obj = payload.get("data") if isinstance(payload, dict) else None
                records = (data_obj or {}).get("records") if isinstance(data_obj, dict) else None
                if isinstance(records, list) and records and isinstance(records[0], dict):
                    for key, value in records[0].items():
                        typ = "string"
                        if isinstance(value, bool):
                            typ = "bool"
                        elif isinstance(value, int) and not isinstance(value, bool):
                            typ = "int"
                        elif isinstance(value, float):
                            typ = "double"
                        draft["response_fields"].append(
                            {"name": key, "type": typ, "comment": ""}
                        )
            except Exception:
                pass

    if not draft["response_fields"]:
        for m in re.finditer(
            r"\b([A-Za-z_][\w]*)\b\s*(string|String|int|double|bool)\b",
            resp_section or "",
        ):
            name, typ = m.group(1), m.group(2)
            if name.lower() in {"string", "int", "double", "bool"}:
                continue
            draft["response_fields"].append(
                {"name": name, "type": _norm_type(typ), "comment": ""}
            )

    code_block = re.split(r"code码说明|返回码|错误码", cleaned, maxsplit=1)
    if len(code_block) > 1:
        for m in re.finditer(r"\b(\d{3,6})\b\s*([^\n\d]{2,40})", code_block[1]):
            draft["result_codes"][m.group(1)] = m.group(2).strip(" \t|")

    return normalize_catalog_draft(draft, filename=filename)


async def extract_catalog_from_text(
    db: Session,
    *,
    text: str,
    filename: str = "",
    user_id: int | None = None,
    is_admin: bool = False,
    use_ai: bool = True,
) -> dict[str, Any]:
    """Extract catalog draft; prefer Gateway LLM, fall back to heuristics."""
    if not (text or "").strip():
        raise ValueError("文档内容为空，无法识别")

    ai_error = ""
    if use_ai:
        try:
            from ..gateway.service import chat_completion

            messages = [
                {"role": "system", "content": EXTRACT_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"文件名：{filename or 'unknown'}\n\n"
                        f"接口文档正文：\n{text}"
                    ),
                },
            ]
            result = await chat_completion(
                db,
                model="default",
                messages=messages,
                temperature=0.1,
                timeout=90.0,
                user_id=user_id,
                is_admin=is_admin,
                source="api_doc_extract",
            )
            parsed = _extract_json_object(result.text)
            draft = normalize_catalog_draft(parsed, filename=filename)
            draft["extract_mode"] = "ai"
            return draft
        except Exception as exc:  # noqa: BLE001 — fall back for offline / unconfigured gateway
            ai_error = str(exc)

    draft = heuristic_extract(text, filename=filename)
    draft["extract_mode"] = "heuristic"
    if ai_error:
        draft["ai_warning"] = f"AI 识别不可用，已用规则解析：{ai_error}"
    return draft


async def extract_catalog_from_file(
    db: Session,
    *,
    path: Path,
    user_id: int | None = None,
    is_admin: bool = False,
    use_ai: bool = True,
) -> dict[str, Any]:
    ext = path.suffix.lower()
    if ext not in API_DOC_EXTENSIONS:
        raise ValueError(
            f"不支持的文档类型：{ext or '未知'}。请上传 "
            + " / ".join(sorted(API_DOC_EXTENSIONS))
        )
    text = document_plain_text(path)
    return await extract_catalog_from_text(
        db,
        text=text,
        filename=path.name,
        user_id=user_id,
        is_admin=is_admin,
        use_ai=use_ai,
    )
