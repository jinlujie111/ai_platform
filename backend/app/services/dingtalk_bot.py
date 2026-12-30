"""DingTalk enterprise chatbot helpers: sign check, text extract, session reply."""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import time
from typing import Any
from urllib.parse import unquote, urlparse

import httpx

_SEEN_TTL_SEC = 600
_seen_events: dict[str, float] = {}
_REPLY_HOSTS = {"oapi.dingtalk.com", "api.dingtalk.com"}
_SIGN_WINDOW_MS = 60 * 60 * 1000
_TEXT_LIMIT = 18000


def _flag(name: str, default: bool) -> bool:
    raw = (os.getenv(name) or "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


def _env(*names: str, default: str = "") -> str:
    for name in names:
        value = (os.getenv(name) or "").strip()
        if value:
            return value
    return default


def get_app_secret() -> str:
    return (os.getenv("DINGTALK_APP_SECRET") or "").strip()


def dingtalk_enabled() -> bool:
    flag = (os.getenv("DINGTALK_ENABLED") or "").strip().lower()
    if flag in ("0", "false", "no", "off"):
        return False
    if flag in ("1", "true", "yes", "on"):
        return True
    return bool(get_app_secret())


def allow_unsigned() -> bool:
    return _flag("DINGTALK_ALLOW_UNSIGNED", False)


def gateway_model_name() -> str:
    return _env("DINGTALK_GATEWAY_MODEL", "FEISHU_GATEWAY_MODEL", default="default") or "default"


def default_llm_config() -> dict[str, str]:
    """Server-side model. DINGTALK_LLM_* overrides, otherwise reuse FEISHU_LLM_*."""
    return {
        "provider": _env("DINGTALK_LLM_PROVIDER", "FEISHU_LLM_PROVIDER", default="openai"),
        "model": _env("DINGTALK_LLM_MODEL", "FEISHU_LLM_MODEL"),
        "api_key": _env("DINGTALK_LLM_API_KEY", "FEISHU_LLM_API_KEY"),
        "base_url": _env("DINGTALK_LLM_BASE_URL", "FEISHU_LLM_BASE_URL"),
    }


def compute_sign(timestamp: str, secret: str) -> str:
    """DingTalk sign: Base64(HmacSHA256(secret, timestamp + '\\n' + secret))."""
    string_to_sign = f"{timestamp}\n{secret}"
    digest = hmac.new(
        secret.encode("utf-8"),
        string_to_sign.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return base64.b64encode(digest).decode("utf-8")


def verify_signature(timestamp: str, sign: str) -> tuple[bool, str]:
    secret = get_app_secret()
    if not secret:
        if allow_unsigned():
            return True, ""
        return False, "未配置 DINGTALK_APP_SECRET"
    if not timestamp or not sign:
        return False, "缺少 timestamp 或 sign"
    try:
        ts = int(str(timestamp).strip())
    except ValueError:
        return False, "timestamp 无效"
    now_ms = int(time.time() * 1000)
    if abs(now_ms - ts) > _SIGN_WINDOW_MS:
        return False, "timestamp 超出有效窗口"
    expected = compute_sign(str(ts), secret)
    given = unquote(str(sign).strip())
    if not hmac.compare_digest(expected, given):
        return False, "签名校验失败"
    return True, ""


def remember_event(event_id: str) -> bool:
    """Return True if this is a new event; False if duplicate."""
    now = time.time()
    expired = [key for key, ts in _seen_events.items() if now - ts > _SEEN_TTL_SEC]
    for key in expired:
        _seen_events.pop(key, None)
    if not event_id:
        return True
    if event_id in _seen_events:
        return False
    _seen_events[event_id] = now
    return True


def extract_text(payload: dict[str, Any]) -> str:
    msgtype = str(payload.get("msgtype") or "").strip()
    text = ""
    if msgtype in ("", "text"):
        block = payload.get("text") or {}
        if isinstance(block, dict):
            text = str(block.get("content") or "")
    elif msgtype == "richText":
        content = payload.get("content") or {}
        parts: list[str] = []
        nodes = content.get("richText") if isinstance(content, dict) else None
        for node in nodes or []:
            if isinstance(node, dict) and node.get("text"):
                parts.append(str(node.get("text") or ""))
        text = "".join(parts)
    elif msgtype == "audio":
        content = payload.get("content") or {}
        if isinstance(content, dict):
            text = str(content.get("recognition") or "")
    text = re.sub(r"@\S+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def should_handle(payload: dict[str, Any]) -> bool:
    conversation_type = str(payload.get("conversationType") or "").strip()
    allow_p2p = _flag("DINGTALK_ALLOW_P2P", True)
    require_at = _flag("DINGTALK_REQUIRE_AT", True)
    if conversation_type == "1":
        return allow_p2p
    if conversation_type == "2":
        if require_at:
            return bool(payload.get("isInAtList"))
        return True
    return False


def validate_session_webhook(url: str) -> str:
    parsed = urlparse((url or "").strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in _REPLY_HOSTS:
        raise ValueError("非法的钉钉回复地址")
    return url.strip()


async def reply_text(session_webhook: str, text: str) -> dict[str, Any]:
    url = validate_session_webhook(session_webhook)
    body_text = (text or "").strip() or "（模型未返回内容）"
    if len(body_text) > _TEXT_LIMIT:
        body_text = body_text[: _TEXT_LIMIT - 10] + "\n…(已截断)"
    async with httpx.AsyncClient(timeout=30) as client:
        res = await client.post(
            url,
            json={"msgtype": "text", "text": {"content": body_text}},
        )
        try:
            data = res.json()
        except Exception as exc:
            raise RuntimeError(f"钉钉回复失败: HTTP {res.status_code}") from exc
    errcode = data.get("errcode")
    if errcode not in (None, 0, "0"):
        raise RuntimeError(f"钉钉回复失败: {data}")
    return data
