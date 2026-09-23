"""Database configuration and session helpers."""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

PROJECT_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(PROJECT_ROOT / ".env")
load_dotenv()  # also allow cwd override

DATA_DIR = Path(os.getenv("AI_PLATFORM_DATA_DIR", PROJECT_ROOT / "data")).resolve()
UPLOAD_DIR = DATA_DIR / "uploads"
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "mysql+pymysql://root:jinlujie@127.0.0.1:3306/ai_platform?charset=utf8mb4",
)

CHROMA_DIR = DATA_DIR / "chroma"
DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
CHROMA_DIR.mkdir(parents=True, exist_ok=True)

_engine_kwargs: dict = {"future": True}
if DATABASE_URL.startswith("sqlite"):
    _engine_kwargs["connect_args"] = {"check_same_thread": False}
elif DATABASE_URL.startswith("mysql"):
    _engine_kwargs["pool_pre_ping"] = True
    _engine_kwargs["pool_recycle"] = 3600

engine = create_engine(DATABASE_URL, **_engine_kwargs)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
Base = declarative_base()


def _migrate_sqlite_vector_columns() -> None:
    """Rename legacy Qdrant columns to Chroma columns when present."""
    if not DATABASE_URL.startswith("sqlite"):
        return
    with engine.begin() as conn:
        rows = conn.exec_driver_sql("PRAGMA table_info(knowledge_bases)").fetchall()
        columns = {row[1] for row in rows}
        if "qdrant_url" in columns and "chroma_path" not in columns:
            conn.exec_driver_sql(
                "ALTER TABLE knowledge_bases RENAME COLUMN qdrant_url TO chroma_path"
            )
        if "qdrant_collection" in columns and "chroma_collection" not in columns:
            conn.exec_driver_sql(
                "ALTER TABLE knowledge_bases RENAME COLUMN qdrant_collection TO chroma_collection"
            )


def _migrate_pipeline_schedule_columns() -> None:
    """Add schedule columns to pipelines when missing."""
    if not DATABASE_URL.startswith("sqlite"):
        return
    with engine.begin() as conn:
        rows = conn.exec_driver_sql("PRAGMA table_info(pipelines)").fetchall()
        if not rows:
            return
        columns = {row[1] for row in rows}
        alters = [
            ("schedule_cron", "ALTER TABLE pipelines ADD COLUMN schedule_cron VARCHAR(120) DEFAULT ''"),
            ("schedule_enabled", "ALTER TABLE pipelines ADD COLUMN schedule_enabled INTEGER DEFAULT 0"),
            ("schedule_exec_date", "ALTER TABLE pipelines ADD COLUMN schedule_exec_date VARCHAR(32) DEFAULT ''"),
            ("schedule_note", "ALTER TABLE pipelines ADD COLUMN schedule_note VARCHAR(500) DEFAULT ''"),
        ]
        for name, sql in alters:
            if name not in columns:
                conn.exec_driver_sql(sql)


def _migrate_datasource_query_only_column() -> None:
    """Add query_only to existing data_sources (default 0 so old write pipelines keep working)."""
    if not DATABASE_URL.startswith("sqlite"):
        return
    with engine.begin() as conn:
        rows = conn.exec_driver_sql("PRAGMA table_info(data_sources)").fetchall()
        if not rows:
            return
        columns = {row[1] for row in rows}
        if "query_only" not in columns:
            conn.exec_driver_sql(
                "ALTER TABLE data_sources ADD COLUMN query_only INTEGER DEFAULT 0"
            )


def _migrate_datasource_api_columns() -> None:
    """Widen host/extra so HTTP API URLs and catalog JSON can be stored."""
    if not DATABASE_URL.startswith("mysql"):
        return
    with engine.begin() as conn:
        for stmt in (
            "ALTER TABLE data_sources MODIFY host VARCHAR(500)",
            "ALTER TABLE data_sources MODIFY extra TEXT",
        ):
            try:
                conn.exec_driver_sql(stmt)
            except Exception:
                pass


def _migrate_datasource_tags_column() -> None:
    """Add data tags JSON list on data_sources for Agent / API matching."""
    with engine.begin() as conn:
        _add_column_if_missing(
            conn,
            "data_sources",
            "tags",
            "ALTER TABLE data_sources ADD COLUMN tags TEXT",
        )


def _migrate_pipeline_step_sync_engine() -> None:
    """Add sync_engine to pipeline_steps. Existing rows default to mysql (in-app)."""
    if not DATABASE_URL.startswith("sqlite"):
        return
    with engine.begin() as conn:
        rows = conn.exec_driver_sql("PRAGMA table_info(pipeline_steps)").fetchall()
        if not rows:
            return
        columns = {row[1] for row in rows}
        if "sync_engine" not in columns:
            conn.exec_driver_sql(
                "ALTER TABLE pipeline_steps ADD COLUMN sync_engine VARCHAR(32) DEFAULT 'mysql'"
            )


def _table_columns(conn, table: str) -> set[str]:
    if DATABASE_URL.startswith("sqlite"):
        rows = conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
        return {row[1] for row in rows}
    # table names are internal constants only
    safe = "".join(ch for ch in table if ch.isalnum() or ch == "_")
    rows = conn.exec_driver_sql(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS "
        f"WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '{safe}'"
    ).fetchall()
    return {row[0] for row in rows}


def _add_column_if_missing(conn, table: str, column: str, ddl: str) -> None:
    columns = _table_columns(conn, table)
    if column not in columns:
        conn.exec_driver_sql(ddl)


def _migrate_owner_and_security_columns() -> None:
    """Add owner_id / must_change_password for MySQL and SQLite."""
    with engine.begin() as conn:
        _add_column_if_missing(
            conn,
            "knowledge_bases",
            "owner_id",
            "ALTER TABLE knowledge_bases ADD COLUMN owner_id INTEGER NULL",
        )
        _add_column_if_missing(
            conn,
            "data_sources",
            "owner_id",
            "ALTER TABLE data_sources ADD COLUMN owner_id INTEGER NULL",
        )
        _add_column_if_missing(
            conn,
            "pipelines",
            "owner_id",
            "ALTER TABLE pipelines ADD COLUMN owner_id INTEGER NULL",
        )
        _add_column_if_missing(
            conn,
            "users",
            "must_change_password",
            "ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0",
        )
        _add_column_if_missing(
            conn,
            "knowledge_bases",
            "tags",
            "ALTER TABLE knowledge_bases ADD COLUMN tags TEXT",
        )


def _backfill_owner_ids() -> None:
    """Assign legacy rows to the first admin (or first user)."""
    from sqlalchemy import select

    from .models import DataSource, KnowledgeBase, Pipeline, User

    db = SessionLocal()
    try:
        admin = db.scalar(select(User).where(User.role == "admin").order_by(User.id.asc()))
        owner = admin or db.scalar(select(User).order_by(User.id.asc()))
        if not owner:
            return
        for model in (KnowledgeBase, DataSource, Pipeline):
            rows = db.scalars(select(model).where(model.owner_id.is_(None))).all()
            for row in rows:
                row.owner_id = owner.id
                db.add(row)
        db.commit()
    finally:
        db.close()


def _migrate_plaintext_datasource_passwords() -> None:
    """Encrypt legacy plaintext datasource passwords (idempotent)."""
    from sqlalchemy import select

    from .models import DataSource
    from .services.secret_box import encrypt_secret, is_encrypted

    db = SessionLocal()
    try:
        rows = db.scalars(select(DataSource)).all()
        changed = False
        for row in rows:
            pwd = row.password or ""
            if not pwd or is_encrypted(pwd):
                continue
            row.password = encrypt_secret(pwd)
            db.add(row)
            changed = True
        if changed:
            db.commit()
    finally:
        db.close()


def _apply_mysql55_utf8mb4_compat() -> None:
    """MySQL 5.5 utf8mb4 indexes need DYNAMIC/COMPRESSED + innodb_large_prefix."""
    if not DATABASE_URL.startswith("mysql"):
        return
    with engine.begin() as conn:
        for stmt in (
            "SET GLOBAL innodb_file_per_table=1",
            "SET GLOBAL innodb_file_format=Barracuda",
            "SET GLOBAL innodb_file_format_max=Barracuda",
            "SET GLOBAL innodb_large_prefix=1",
        ):
            try:
                conn.exec_driver_sql(stmt)
            except Exception:
                # May lack SUPER privilege or already set; create_all will surface real errors.
                pass
    for table in Base.metadata.tables.values():
        table.dialect_options["mysql"]["row_format"] = "DYNAMIC"


def _migrate_model_definition_test_columns() -> None:
    """Record last connection test so logical models can activate only after pass."""
    with engine.begin() as conn:
        _add_column_if_missing(
            conn,
            "model_definitions",
            "last_test_ok",
            "ALTER TABLE model_definitions ADD COLUMN last_test_ok INTEGER DEFAULT 0",
        )
        _add_column_if_missing(
            conn,
            "model_definitions",
            "last_test_fingerprint",
            "ALTER TABLE model_definitions ADD COLUMN last_test_fingerprint VARCHAR(200) DEFAULT ''",
        )
        _add_column_if_missing(
            conn,
            "model_definitions",
            "last_tested_at",
            "ALTER TABLE model_definitions ADD COLUMN last_tested_at DATETIME NULL",
        )


def init_db() -> None:
    from . import models  # noqa: F401
    from .auth_api import ensure_admin_password_policy, seed_default_admin
    from .gateway.seed import seed_gateway_defaults

    _apply_mysql55_utf8mb4_compat()
    Base.metadata.create_all(bind=engine)
    _migrate_sqlite_vector_columns()
    _migrate_pipeline_schedule_columns()
    _migrate_datasource_query_only_column()
    _migrate_datasource_api_columns()
    _migrate_datasource_tags_column()
    _migrate_pipeline_step_sync_engine()
    _migrate_owner_and_security_columns()
    _migrate_model_definition_test_columns()
    db = SessionLocal()
    try:
        seed_default_admin(db)
        ensure_admin_password_policy(db)
        seed_gateway_defaults(db)
    finally:
        db.close()
    _backfill_owner_ids()
    _migrate_plaintext_datasource_passwords()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
