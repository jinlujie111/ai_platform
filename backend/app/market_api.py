"""Shared market: publish → admin approve → catalog install."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .access_control import is_admin
from .database import get_db
from .deps_auth import require_admin, require_usable_user
from .market_schemas import (
    RESOURCE_TYPES,
    MarketInstallResult,
    MarketListingOut,
    MarketPublishRequest,
    MarketReviewRequest,
)
from .models import DataSource, MarketListing, User
from .services.data_tags import normalize_tags, tags_from_db, tags_to_db
from .workspace_api import WORKSPACE_KEYS, _load_settings, _upsert_settings

router = APIRouter(
    prefix="/api/market",
    tags=["market"],
    dependencies=[Depends(require_usable_user)],
)

TYPE_LABELS = {
    "skill": "Skill",
    "mcp": "MCP",
    "agent": "Agent",
    "datasource": "数据源",
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_payload(raw: str | None) -> dict[str, Any]:
    text = (raw or "").strip() or "{}"
    try:
        data = json.loads(text)
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _out(row: MarketListing) -> MarketListingOut:
    return MarketListingOut(
        id=row.id,
        resource_type=row.resource_type,
        owner_id=row.owner_id,
        owner_username=row.owner_username or "",
        source_id=row.source_id or "",
        name=row.name or "",
        description=row.description or "",
        version=row.version or "1.0",
        payload=_parse_payload(row.payload),
        tags=tags_from_db(row.tags),
        publish_status=row.publish_status or "pending_approval",
        reviewed_by=row.reviewed_by,
        reviewed_at=row.reviewed_at,
        review_note=row.review_note or "",
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _sanitize_datasource_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Drop secrets from published datasource snapshots."""
    out = dict(payload or {})
    for key in ("password", "token", "api_key", "apiKey", "secret"):
        out.pop(key, None)
    extra = out.get("extra")
    if isinstance(extra, str) and extra.strip().startswith("{"):
        try:
            extra_obj = json.loads(extra)
            if isinstance(extra_obj, dict):
                for key in ("token", "password", "api_key", "apiKey", "secret", "headers"):
                    if key in extra_obj:
                        extra_obj[key] = ""
                out["extra"] = json.dumps(extra_obj, ensure_ascii=False)
                out["requires_credentials"] = True
        except Exception:
            pass
    elif isinstance(extra, dict):
        cleaned = dict(extra)
        for key in ("token", "password", "api_key", "apiKey", "secret", "headers"):
            if key in cleaned:
                cleaned[key] = ""
        out["extra"] = cleaned
        out["requires_credentials"] = True
    out["password"] = ""
    out["has_password"] = False
    out["requires_credentials"] = True
    return out


def _normalize_publish(body: MarketPublishRequest) -> tuple[str, str, dict[str, Any], list[str]]:
    rtype = (body.resource_type or "").strip().lower()
    if rtype not in RESOURCE_TYPES:
        raise HTTPException(status_code=400, detail=f"resource_type 仅支持：{', '.join(RESOURCE_TYPES)}")
    source_id = str(body.source_id or "").strip()
    if not source_id:
        raise HTTPException(status_code=400, detail="source_id 不能为空")
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="名称不能为空")
    payload = dict(body.payload or {})
    if rtype == "datasource":
        payload = _sanitize_datasource_payload(payload)
    elif rtype == "skill":
        if not str(payload.get("prompt") or "").strip():
            raise HTTPException(status_code=400, detail="Skill 发布前需填写 Prompt / 执行说明")
    elif rtype == "mcp":
        if not payload.get("mcpJson") and not payload.get("config"):
            raise HTTPException(status_code=400, detail="MCP 发布前需提供配置")
    tags = normalize_tags(body.tags)
    return rtype, source_id, payload, tags


def _workspace_list(db: Session, user_id: int, key: str) -> list[Any]:
    settings = _load_settings(db, user_id)
    value = settings.get(key)
    return value if isinstance(value, list) else []


def _save_workspace_list(db: Session, user_id: int, key: str, items: list[Any]) -> None:
    if key not in WORKSPACE_KEYS:
        raise HTTPException(status_code=500, detail=f"未知 workspace key：{key}")
    _upsert_settings(db, user_id, {key: items})


def _unique_name(existing: list[str], base: str) -> str:
    name = (base or "未命名").strip() or "未命名"
    if name not in existing:
        return name
    idx = 2
    while f"{name} ({idx})" in existing:
        idx += 1
    return f"{name} ({idx})"


@router.post("/publish", response_model=MarketListingOut)
def publish_listing(
    body: MarketPublishRequest,
    user: User = Depends(require_usable_user),
    db: Session = Depends(get_db),
):
    rtype, source_id, payload, tags = _normalize_publish(body)
    if rtype == "datasource":
        try:
            ds_id = int(source_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="数据源 source_id 无效") from exc
        ds = db.get(DataSource, ds_id)
        if not ds:
            raise HTTPException(status_code=404, detail="数据源不存在")
        if not is_admin(user) and int(getattr(ds, "owner_id", 0) or 0) != int(user.id):
            raise HTTPException(status_code=403, detail="只能发布自己的数据源")

    row = db.scalars(
        select(MarketListing).where(
            MarketListing.resource_type == rtype,
            MarketListing.owner_id == user.id,
            MarketListing.source_id == source_id,
        )
    ).first()
    now = _utcnow()
    if row:
        row.name = body.name.strip()
        row.description = (body.description or "").strip()
        row.version = (body.version or "1.0").strip() or "1.0"
        row.payload = json.dumps(payload, ensure_ascii=False)
        row.tags = tags_to_db(tags)
        row.publish_status = "pending_approval"
        row.owner_username = user.username or ""
        row.reviewed_by = None
        row.reviewed_at = None
        row.review_note = ""
        row.updated_at = now
    else:
        row = MarketListing(
            resource_type=rtype,
            owner_id=user.id,
            owner_username=user.username or "",
            source_id=source_id,
            name=body.name.strip(),
            description=(body.description or "").strip(),
            version=(body.version or "1.0").strip() or "1.0",
            payload=json.dumps(payload, ensure_ascii=False),
            tags=tags_to_db(tags),
            publish_status="pending_approval",
            created_at=now,
            updated_at=now,
        )
        db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        row = db.scalars(
            select(MarketListing).where(
                MarketListing.resource_type == rtype,
                MarketListing.owner_id == user.id,
                MarketListing.source_id == source_id,
            )
        ).first()
        if not row:
            raise HTTPException(status_code=409, detail="发布冲突，请重试")
        row.name = body.name.strip()
        row.description = (body.description or "").strip()
        row.version = (body.version or "1.0").strip() or "1.0"
        row.payload = json.dumps(payload, ensure_ascii=False)
        row.tags = tags_to_db(tags)
        row.publish_status = "pending_approval"
        row.owner_username = user.username or ""
        row.reviewed_by = None
        row.reviewed_at = None
        row.review_note = ""
        row.updated_at = _utcnow()
        db.add(row)
        db.commit()
    db.refresh(row)
    return _out(row)


@router.get("/listings", response_model=list[MarketListingOut])
def list_listings(
    status: str | None = Query(default=None),
    type: str | None = Query(default=None, alias="type"),
    mine: bool = Query(default=False),
    user: User = Depends(require_usable_user),
    db: Session = Depends(get_db),
):
    stmt = select(MarketListing).order_by(MarketListing.id.desc())
    if type:
        t = type.strip().lower()
        if t not in RESOURCE_TYPES:
            raise HTTPException(status_code=400, detail="无效 type")
        stmt = stmt.where(MarketListing.resource_type == t)
    if status:
        stmt = stmt.where(MarketListing.publish_status == status.strip())
    if mine or not is_admin(user):
        stmt = stmt.where(MarketListing.owner_id == user.id)
    rows = db.scalars(stmt).all()
    return [_out(row) for row in rows]


@router.get("/catalog", response_model=list[MarketListingOut])
def market_catalog(
    type: str | None = Query(default=None, alias="type"),
    user: User = Depends(require_usable_user),
    db: Session = Depends(get_db),
):
    del user  # auth only
    stmt = select(MarketListing).where(MarketListing.publish_status == "approved")
    if type:
        t = type.strip().lower()
        if t not in RESOURCE_TYPES:
            raise HTTPException(status_code=400, detail="无效 type")
        stmt = stmt.where(MarketListing.resource_type == t)
    stmt = stmt.order_by(MarketListing.id.desc())
    return [_out(row) for row in db.scalars(stmt).all()]


@router.get("/pending", response_model=list[MarketListingOut])
def pending_approvals(
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    del user
    rows = db.scalars(
        select(MarketListing)
        .where(MarketListing.publish_status == "pending_approval")
        .order_by(MarketListing.id.desc())
    ).all()
    return [_out(row) for row in rows]


def _get_listing(db: Session, listing_id: int) -> MarketListing:
    row = db.get(MarketListing, listing_id)
    if not row:
        raise HTTPException(status_code=404, detail="市场条目不存在")
    return row


@router.post("/{listing_id}/approve", response_model=MarketListingOut)
def approve_listing(
    listing_id: int,
    body: MarketReviewRequest | None = None,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    row = _get_listing(db, listing_id)
    if row.publish_status not in ("pending_approval", "rejected", "market_offline"):
        raise HTTPException(status_code=400, detail="当前状态不可批准")
    row.publish_status = "approved"
    row.reviewed_by = admin.id
    row.reviewed_at = _utcnow()
    row.review_note = (body.note if body else "") or ""
    row.updated_at = _utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return _out(row)


@router.post("/{listing_id}/reject", response_model=MarketListingOut)
def reject_listing(
    listing_id: int,
    body: MarketReviewRequest | None = None,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    row = _get_listing(db, listing_id)
    if row.publish_status not in ("pending_approval", "approved"):
        raise HTTPException(status_code=400, detail="当前状态不可驳回")
    row.publish_status = "rejected"
    row.reviewed_by = admin.id
    row.reviewed_at = _utcnow()
    row.review_note = (body.note if body else "") or ""
    row.updated_at = _utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return _out(row)


@router.post("/{listing_id}/offline", response_model=MarketListingOut)
def offline_listing(
    listing_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    del admin
    row = _get_listing(db, listing_id)
    if row.publish_status != "approved":
        raise HTTPException(status_code=400, detail="仅已上市场条目可下线")
    row.publish_status = "market_offline"
    row.updated_at = _utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return _out(row)


@router.post("/{listing_id}/online", response_model=MarketListingOut)
def online_listing(
    listing_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    del admin
    row = _get_listing(db, listing_id)
    if row.publish_status != "market_offline":
        raise HTTPException(status_code=400, detail="仅市场下线条目可再上线")
    row.publish_status = "approved"
    row.updated_at = _utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return _out(row)


@router.post("/{listing_id}/install", response_model=MarketInstallResult)
def install_listing(
    listing_id: int,
    user: User = Depends(require_usable_user),
    db: Session = Depends(get_db),
):
    row = _get_listing(db, listing_id)
    if row.publish_status != "approved":
        raise HTTPException(status_code=400, detail="该条目未上市场或已下线，无法安装")
    payload = _parse_payload(row.payload)
    rtype = row.resource_type
    listing_key = f"market_{row.id}"

    if rtype == "skill":
        key = "user_skill_configs"
        items = _workspace_list(db, user.id, key)
        if any(
            str(item.get("marketListingId") or item.get("marketId") or "") == listing_key
            for item in items
            if isinstance(item, dict)
        ):
            raise HTTPException(status_code=400, detail="已安装该 Skill")
        installed = {
            "id": f"installed_skill_{row.id}_{int(_utcnow().timestamp())}",
            "marketListingId": listing_key,
            "marketId": listing_key,
            "name": row.name,
            "description": row.description or payload.get("description") or "",
            "prompt": str(payload.get("prompt") or "").strip(),
            "enabled": True,
            "source": "market",
            "tags": tags_from_db(row.tags),
            "createdAt": int(_utcnow().timestamp() * 1000),
        }
        items.append(installed)
        _save_workspace_list(db, user.id, key, items)
        return MarketInstallResult(
            resource_type=rtype,
            listing_id=row.id,
            installed=installed,
            message="Skill 已安装到我的 Skill",
        )

    if rtype == "mcp":
        key = "user_mcp_configs"
        items = _workspace_list(db, user.id, key)
        if any(str(item.get("marketListingId") or "") == listing_key for item in items if isinstance(item, dict)):
            raise HTTPException(status_code=400, detail="已安装该 MCP")
        mcp_json = payload.get("mcpJson") or payload.get("config") or {}
        installed = {
            "id": f"installed_mcp_{row.id}_{int(_utcnow().timestamp())}",
            "marketListingId": listing_key,
            "name": row.name,
            "description": row.description or "",
            "mcpJson": mcp_json if isinstance(mcp_json, dict) else {},
            "enabled": True,
            "source": "market",
            "tags": tags_from_db(row.tags),
            "createdAt": int(_utcnow().timestamp() * 1000),
        }
        items.append(installed)
        _save_workspace_list(db, user.id, key, items)
        return MarketInstallResult(
            resource_type=rtype,
            listing_id=row.id,
            installed=installed,
            message="MCP 已安装",
        )

    if rtype == "agent":
        key = "user_agent_configs"
        items = _workspace_list(db, user.id, key)
        if any(str(item.get("marketListingId") or "") == listing_key for item in items if isinstance(item, dict)):
            raise HTTPException(status_code=400, detail="已安装该 Agent")
        installed = {
            "id": f"installed_agent_{row.id}_{int(_utcnow().timestamp())}",
            "marketListingId": listing_key,
            "name": row.name,
            "description": row.description or payload.get("description") or "",
            "enabled": True,
            "source": "market",
            "tags": tags_from_db(row.tags) or normalize_tags(payload.get("tags")),
            "skillIds": list(payload.get("skillIds") or []),
            "knowledgeBaseIds": list(payload.get("knowledgeBaseIds") or []),
            "dataSourceIds": list(payload.get("dataSourceIds") or []),
            "mcpIds": list(payload.get("mcpIds") or []),
            "modelId": payload.get("modelId") or "",
            "toolConfig": payload.get("toolConfig") if isinstance(payload.get("toolConfig"), dict) else {},
            "createdAt": int(_utcnow().timestamp() * 1000),
        }
        items.append(installed)
        _save_workspace_list(db, user.id, key, items)
        return MarketInstallResult(
            resource_type=rtype,
            listing_id=row.id,
            installed=installed,
            message="Agent 已安装",
        )

    if rtype == "datasource":
        base_name = row.name or str(payload.get("name") or "市场数据源")
        existing_names = [str(name or "") for name in db.scalars(select(DataSource.name)).all()]
        new_name = _unique_name(existing_names, f"{base_name} (安装)")
        extra_val = payload.get("extra")
        if isinstance(extra_val, dict):
            extra_text = json.dumps(extra_val, ensure_ascii=False)
        else:
            extra_text = str(extra_val or "")
        ds = DataSource(
            owner_id=user.id,
            name=new_name,
            type=str(payload.get("type") or "mysql"),
            host=str(payload.get("host") or ""),
            port=str(payload.get("port") or ""),
            database=str(payload.get("database") or ""),
            username=str(payload.get("username") or ""),
            password="",
            extra=extra_text,
            tags=tags_to_db(tags_from_db(row.tags) or payload.get("tags")),
            query_only=1 if payload.get("query_only", True) else 0,
            status="idle",
            last_error="请填写连接凭证后再测试",
        )
        db.add(ds)
        db.commit()
        db.refresh(ds)
        installed = {
            "id": ds.id,
            "name": ds.name,
            "type": ds.type,
            "requires_credentials": True,
            "marketListingId": listing_key,
            "message": "已复制数据源模板，请自行填写密码/Token 后测试连接",
        }
        return MarketInstallResult(
            resource_type=rtype,
            listing_id=row.id,
            installed=installed,
            message=installed["message"],
        )

    raise HTTPException(status_code=400, detail=f"不支持的资源类型：{rtype}")


@router.get("/type-labels")
def type_labels(user: User = Depends(require_usable_user)):
    del user
    return {"labels": TYPE_LABELS}
