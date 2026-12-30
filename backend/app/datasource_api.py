"""FastAPI routes for datasource management and read-only SQL."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .access_control import (
    RESOURCE_DS,
    accessible_query,
    assert_can_manage,
    assert_can_use,
)
from .database import get_db
from .deps_auth import require_usable_user
from .models import DataSource, User
from .services.secret_box import encrypt_secret
from .schemas import (
    DataSourceCreate,
    DataSourceInvokeRequest,
    DataSourceOut,
    DataSourceQueryRequest,
    DataSourceTestInvokeRequest,
    DataSourceTestRequest,
    DataSourceUpdate,
)
from .services import datasource as ds_service
from .services.api_datasource import is_api_datasource, list_catalogs
from .services.api_doc_extract import extract_catalog_from_file
from .services.cli_datasource import is_cli_datasource
from .services.data_tags import tags_from_db, tags_to_db
from .services.parsers import API_DOC_EXTENSIONS

router = APIRouter(
    prefix="/api/datasources",
    tags=["datasources"],
    dependencies=[Depends(require_usable_user)],
)


def _dump(model, **kwargs):
    if hasattr(model, "model_dump"):
        return model.model_dump(**kwargs)
    return model.dict(**kwargs)


def _get_ds(
    db: Session,
    datasource_id: int,
    user: User,
    *,
    manage: bool = False,
) -> DataSource:
    value = db.get(DataSource, datasource_id)
    if not value:
        raise HTTPException(status_code=404, detail="数据源不存在")
    if manage:
        assert_can_manage(value, user, not_found_detail="数据源不存在")
    else:
        assert_can_use(
            db, value, user, resource_type=RESOURCE_DS, not_found_detail="数据源不存在"
        )
    return value


def _as_flag(value) -> int:
    return 1 if value else 0


def _out(ds: DataSource) -> DataSourceOut:
    return DataSourceOut(
        id=ds.id,
        name=ds.name,
        type=ds.type,
        host=ds.host,
        port=ds.port or "",
        database=ds.database or "",
        username=ds.username or "",
        extra=ds.extra or "",
        tags=tags_from_db(getattr(ds, "tags", None)),
        query_only=bool(getattr(ds, "query_only", 0)),
        status=ds.status or "idle",
        last_error=ds.last_error or "",
        created_at=ds.created_at,
        updated_at=ds.updated_at,
        has_password=bool(ds.password),
    )


def _apply_status(db: Session, ds: DataSource, *, ok: bool, error: str = "") -> None:
    ds.status = "connected" if ok else "error"
    ds.last_error = "" if ok else (error or "连接失败")
    db.add(ds)
    db.commit()
    db.refresh(ds)


@router.get("/catalogs")
def list_datasource_catalogs(user: User = Depends(require_usable_user)):
    return {"ok": True, "catalogs": list_catalogs()}


@router.post("/catalogs/extract-from-doc")
async def extract_catalog_from_doc(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    """Upload an API interface document; AI (or heuristic fallback) fills a custom catalog draft."""
    filename = (file.filename or "api_doc").strip()
    ext = Path(filename).suffix.lower()
    if ext not in API_DOC_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的文档类型。请上传：{', '.join(sorted(API_DOC_EXTENSIONS))}",
        )
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="文件为空")
    max_bytes = int(os.getenv("MAX_UPLOAD_BYTES", str(50 * 1024 * 1024)))
    if len(raw) > max_bytes:
        raise HTTPException(status_code=400, detail="文件过大")

    suffix = ext or ".txt"
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
            handle.write(raw)
            tmp_path = Path(handle.name)
        draft = await extract_catalog_from_file(
            db,
            path=tmp_path,
            user_id=user.id,
            is_admin=(user.role == "admin"),
            use_ai=True,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"文档识别失败：{exc}") from exc
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass

    return {"ok": True, "draft": draft, "filename": filename}


@router.get("", response_model=list[DataSourceOut])
def list_datasources(
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    stmt = accessible_query(
        select(DataSource).order_by(DataSource.updated_at.desc()),
        DataSource,
        user,
        db,
        resource_type=RESOURCE_DS,
    )
    values = db.scalars(stmt).all()
    return [_out(value) for value in values]


@router.post("", response_model=DataSourceOut, status_code=201)
def create_datasource(
    payload: DataSourceCreate,
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    data = _dump(payload)
    if is_api_datasource(data.get("type")) or is_cli_datasource(data.get("type")):
        data["query_only"] = 1
    else:
        data["query_only"] = _as_flag(data.get("query_only", True))
    data["owner_id"] = user.id
    if data.get("password"):
        data["password"] = encrypt_secret(data["password"])
    if "tags" in data:
        data["tags"] = tags_to_db(data.get("tags"))
    value = DataSource(**data)
    db.add(value)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="数据源名称已存在")
    db.refresh(value)
    return _out(value)


@router.put("/{datasource_id}", response_model=DataSourceOut)
def update_datasource(
    datasource_id: int, payload: DataSourceUpdate, db: Session = Depends(get_db),

    user: User = Depends(require_usable_user),
):
    value = _get_ds(db, datasource_id, user, manage=True)
    data = _dump(payload, exclude_unset=True)
    if "password" in data and data["password"] == "":
        data.pop("password")
    elif "password" in data and data.get("password"):
        data["password"] = encrypt_secret(data["password"])
    if is_api_datasource(data.get("type", value.type)) or is_cli_datasource(
        data.get("type", value.type)
    ):
        data["query_only"] = 1
    elif "query_only" in data:
        data["query_only"] = _as_flag(data.get("query_only"))
    if "tags" in data:
        data["tags"] = tags_to_db(data.get("tags"))
    for key, item in data.items():
        setattr(value, key, item)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="数据源名称已存在")
    db.refresh(value)
    return _out(value)


@router.delete("/{datasource_id}", status_code=204)
def delete_datasource(datasource_id: int, db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    value = _get_ds(db, datasource_id, user, manage=True)
    db.delete(value)
    db.commit()
    return None


@router.post("/test")
def test_datasource_payload(payload: DataSourceTestRequest,
    user: User = Depends(require_usable_user),
):
    temp = DataSource(
        name="__test__",
        type=payload.type,
        host=payload.host,
        port=payload.port or "",
        database=payload.database or "",
        username=payload.username or "",
        password=payload.password or "",
        extra=payload.extra or "",
    )
    try:
        result = ds_service.test_connection(temp, params=payload.params)
        if not result.get("ok"):
            return JSONResponse(result, status_code=422)
        return result
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "连接失败")


@router.post("/{datasource_id}/test")
def test_datasource(
    datasource_id: int,
    payload: DataSourceTestInvokeRequest | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    value = _get_ds(db, datasource_id, user)
    params = (payload.params if payload else {}) or {}
    max_rows = payload.max_rows if payload else 5
    try:
        result = ds_service.test_connection(value, params=params, max_rows=max_rows)
        ok = bool(result.get("ok"))
        _apply_status(db, value, ok=ok, error="" if ok else (result.get("message") or "测试不通过"))
        if not ok:
            return JSONResponse(result, status_code=422)
        return result
    except Exception as exc:
        _apply_status(db, value, ok=False, error=str(exc))
        raise HTTPException(status_code=502, detail=str(exc) or "连接失败")


@router.post("/{datasource_id}/query")
def query_datasource(
    datasource_id: int, payload: DataSourceQueryRequest, db: Session = Depends(get_db),

    user: User = Depends(require_usable_user),
):
    value = _get_ds(db, datasource_id, user)
    try:
        result = ds_service.run_readonly_query(value, payload.sql, max_rows=payload.max_rows)
        _apply_status(db, value, ok=True)
        return result
    except Exception as exc:
        _apply_status(db, value, ok=False, error=str(exc))
        raise HTTPException(status_code=502, detail=str(exc) or "查询失败")


@router.post("/{datasource_id}/invoke")
def invoke_datasource(
    datasource_id: int, payload: DataSourceInvokeRequest, db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    value = _get_ds(db, datasource_id, user)
    try:
        result = ds_service.query_api_datasource(
            value, payload.params or {}, max_rows=payload.max_rows
        )
        _apply_status(db, value, ok=True)
        return result
    except Exception as exc:
        _apply_status(db, value, ok=False, error=str(exc))
        raise HTTPException(status_code=502, detail=str(exc) or "接口调用失败")


@router.get("/{datasource_id}/tables")
def datasource_tables(datasource_id: int, db: Session = Depends(get_db),
    user: User = Depends(require_usable_user),
):
    value = _get_ds(db, datasource_id, user)
    try:
        result = ds_service.list_tables(value)
        _apply_status(db, value, ok=True)
        return result
    except Exception as exc:
        _apply_status(db, value, ok=False, error=str(exc))
        raise HTTPException(status_code=502, detail=str(exc) or "列出表失败")
