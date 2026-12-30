"""DingTalk enterprise chatbot HTTP callback."""
from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from fastapi.responses import JSONResponse

try:
    from .database import SessionLocal
    from .deps_auth import require_usable_user
    from .gateway.errors import GatewayError
    from .gateway.service import chat_text as gateway_chat_text
    from .models import User
    from .services.dingtalk_bot import (
        default_llm_config,
        dingtalk_enabled,
        extract_text,
        gateway_model_name,
        get_app_secret,
        remember_event,
        reply_text,
        should_handle,
        verify_signature,
    )
except ImportError:
    from database import SessionLocal
    from deps_auth import require_usable_user
    from gateway.errors import GatewayError
    from gateway.service import chat_text as gateway_chat_text
    from models import User
    from services.dingtalk_bot import (
        default_llm_config,
        dingtalk_enabled,
        extract_text,
        gateway_model_name,
        get_app_secret,
        remember_event,
        reply_text,
        should_handle,
        verify_signature,
    )

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/dingtalk", tags=["dingtalk"])


def _load_dotenv() -> None:
    try:
        from pathlib import Path

        from dotenv import load_dotenv

        root = Path(__file__).resolve().parents[2]
        load_dotenv(root / ".env")
    except Exception:
        pass


_load_dotenv()


async def _answer_and_reply(session_webhook: str, user_text: str) -> None:
    cfg = default_llm_config()
    gateway_model = gateway_model_name()
    if not cfg["api_key"] and not gateway_model:
        await reply_text(
            session_webhook,
            "钉钉机器人尚未配置模型：请在服务器 .env 中设置 DINGTALK_LLM_*，或在 Gateway 配置 default 路由。",
        )
        return
    db = SessionLocal()
    try:
        if cfg["api_key"] and cfg["model"]:
            answer = await gateway_chat_text(
                db,
                provider=cfg["provider"],
                model=cfg["model"],
                api_key=cfg["api_key"],
                base_url=cfg["base_url"],
                message=user_text,
                history=None,
                system_context="",
                source="dingtalk",
                is_admin=True,
            )
        else:
            try:
                from .gateway.service import chat_completion
            except ImportError:
                from gateway.service import chat_completion

            result = await chat_completion(
                db,
                model=gateway_model,
                messages=[{"role": "user", "content": user_text}],
                source="dingtalk",
                is_admin=True,
            )
            answer = result.text
    except GatewayError as exc:
        logger.exception("dingtalk gateway failed")
        answer = f"调用模型失败：{exc.message}"
    except Exception as exc:
        logger.exception("dingtalk llm failed")
        answer = f"调用模型失败：{exc}"
    finally:
        db.close()
    try:
        await reply_text(session_webhook, answer)
    except Exception:
        logger.exception("dingtalk reply failed")


@router.get("/status")
async def dingtalk_status(user: User = Depends(require_usable_user)):
    cfg = default_llm_config()
    return {
        "enabled": dingtalk_enabled(),
        "app_secret_set": bool(get_app_secret()),
        "llm_model_set": bool(cfg["model"] and cfg["api_key"]),
        "gateway_model": gateway_model_name(),
        "webhook": "/api/dingtalk/webhook",
    }


@router.post("/webhook")
async def dingtalk_webhook(request: Request, background: BackgroundTasks):
    if not dingtalk_enabled():
        return JSONResponse({"error": "DingTalk bot not configured"}, status_code=503)

    timestamp = request.headers.get("timestamp") or request.query_params.get("timestamp") or ""
    sign = request.headers.get("sign") or request.query_params.get("sign") or ""
    ok, reason = verify_signature(str(timestamp), str(sign))
    if not ok:
        logger.warning("dingtalk sign rejected: %s", reason)
        return JSONResponse({"error": reason}, status_code=403)

    try:
        body: dict[str, Any] = await request.json()
    except Exception:
        return JSONResponse({"error": "invalid json"}, status_code=400)
    if not isinstance(body, dict):
        return JSONResponse({"error": "invalid json"}, status_code=400)

    msg_id = str(body.get("msgId") or body.get("msg_id") or "")
    if not remember_event(msg_id):
        return {}

    msgtype = str(body.get("msgtype") or "").strip()
    if msgtype and msgtype not in ("text", "richText", "audio"):
        return {"ok": True, "skipped": "unsupported_message_type"}

    if not should_handle(body):
        return {"ok": True, "skipped": True}

    text = extract_text(body)
    session_webhook = str(body.get("sessionWebhook") or "").strip()
    if not text or not session_webhook:
        return {"ok": True, "skipped": "empty"}

    background.add_task(_answer_and_reply, session_webhook, text)
    return {}
