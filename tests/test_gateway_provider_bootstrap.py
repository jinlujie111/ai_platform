from sqlalchemy import select

from backend.app.database import SessionLocal
from backend.app.gateway.adapters.base import ChatResult, UsageInfo
from backend.app.models import ModelDefinition, ModelProvider, User
from backend.app.services.auth_security import create_access_token, hash_password


def _admin_headers():
    with SessionLocal() as db:
        user = User(
            username="gw-admin",
            password_hash=hash_password("admin123"),
            display_name="管理员",
            role="admin",
            is_active=1,
            must_change_password=0,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        token = create_access_token(user_id=user.id, role="admin", username=user.username)
    return {"Authorization": f"Bearer {token}"}


def _mark_tested_and_activate(client, headers, model_id: str):
    with SessionLocal() as db:
        row = db.scalar(select(ModelDefinition).where(ModelDefinition.model_id == model_id))
        assert row is not None
        row.last_test_ok = 1
        row.last_test_fingerprint = f"{row.provider_id}:{row.upstream_model}"
        db.add(row)
        db.commit()
        pk = row.id
    response = client.patch(
        f"/api/gateway/v1/admin/models/{pk}",
        headers=headers,
        json={"is_active": True},
    )
    assert response.status_code == 200, response.text
    return pk


def test_bootstrap_creates_provider_and_market_models(client):
    headers = _admin_headers()
    response = client.post(
        "/api/gateway/v1/admin/providers/bootstrap",
        headers=headers,
        json={
            "name": "minimax",
            "adapter": "openai_compatible",
            "base_url": "https://api.minimax.chat/v1",
            "api_key": "sk-test-minimax",
            "models": [
                {"model_id": "MiniMax-M2.7", "display_name": "MiniMax M2.7", "upstream_model": "MiniMax-M2.7"},
                {"model_id": "MiniMax-Text-01", "upstream_model": "MiniMax-Text-01"},
            ],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["created_provider"] is True
    assert body["provider"]["name"] == "minimax"
    assert body["provider"]["has_api_key"] is True
    assert body["added_models"] == ["MiniMax-M2.7", "MiniMax-Text-01"]
    assert body["skipped_models"] == []

    again = client.post(
        "/api/gateway/v1/admin/providers/bootstrap",
        headers=headers,
        json={
            "name": "minimax",
            "adapter": "openai_compatible",
            "base_url": "https://api.minimax.chat/v1",
            "api_key": "sk-rotated",
            "models": [
                {"model_id": "MiniMax-M2.7", "upstream_model": "MiniMax-M2.7"},
                {"model_id": "MiniMax-M1", "upstream_model": "MiniMax-M1"},
            ],
        },
    )
    assert again.status_code == 200, again.text
    payload = again.json()
    assert payload["created_provider"] is False
    assert payload["added_models"] == ["MiniMax-M1"]
    assert "MiniMax-M2.7" in payload["skipped_models"]

    with SessionLocal() as db:
        providers = db.scalars(select(ModelProvider).where(ModelProvider.name == "minimax")).all()
        assert len(providers) == 1
        models = {
            row.model_id
            for row in db.scalars(
                select(ModelDefinition).where(ModelDefinition.provider_id == providers[0].id)
            )
        }
        assert models == {"MiniMax-M2.7", "MiniMax-Text-01", "MiniMax-M1"}
        for row in db.scalars(select(ModelDefinition).where(ModelDefinition.provider_id == providers[0].id)):
            if row.model_id == "MiniMax-M1":
                assert int(row.is_active or 0) == 0


def test_route_create_update_and_toggle(client):
    headers = _admin_headers()
    created = client.post(
        "/api/gateway/v1/admin/routes",
        headers=headers,
        json={
            "name": "cheap",
            "description": "低成本优先",
            "model_ids": ["deepseek-chat", "qwen-turbo"],
            "is_active": True,
        },
    )
    assert created.status_code == 200, created.text
    route_id = created.json()["id"]
    assert created.json()["is_active"] is True

    disabled = client.patch(
        f"/api/gateway/v1/admin/routes/{route_id}",
        headers=headers,
        json={"is_active": False},
    )
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["is_active"] is False

    updated = client.patch(
        f"/api/gateway/v1/admin/routes/{route_id}",
        headers=headers,
        json={
            "description": "低成本优先（已调整）",
            "model_ids": ["qwen-turbo", "deepseek-chat"],
            "is_active": True,
        },
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["description"] == "低成本优先（已调整）"
    assert body["model_ids"] == ["qwen-turbo", "deepseek-chat"]
    assert body["is_active"] is True

    listed = client.get("/api/gateway/v1/admin/routes", headers=headers)
    assert listed.status_code == 200
    hit = next(item for item in listed.json()["items"] if item["id"] == route_id)
    assert hit["is_active"] is True


def test_catalog_lists_active_models_and_routes_only(client):
    headers = _admin_headers()
    boot = client.post(
        "/api/gateway/v1/admin/providers/bootstrap",
        headers=headers,
        json={
            "name": "minimax",
            "adapter": "openai_compatible",
            "base_url": "https://api.minimax.chat/v1",
            "api_key": "sk-test-minimax",
            "models": [
                {"model_id": "MiniMax-M2.7", "display_name": "MiniMax M2.7", "upstream_model": "MiniMax-M2.7"},
                {"model_id": "MiniMax-Offline", "display_name": "Offline", "upstream_model": "MiniMax-Offline"},
            ],
        },
    )
    assert boot.status_code == 200, boot.text
    _mark_tested_and_activate(client, headers, "MiniMax-M2.7")

    models = client.get("/api/gateway/v1/admin/models", headers=headers)
    assert models.status_code == 200
    live = next(item for item in models.json()["items"] if item["model_id"] == "MiniMax-M2.7")
    offline = next(item for item in models.json()["items"] if item["model_id"] == "MiniMax-Offline")
    assert live["is_active"] is True
    assert offline["is_active"] is False

    active_route = client.post(
        "/api/gateway/v1/admin/routes",
        headers=headers,
        json={
            "name": "cheap",
            "description": "低成本优先",
            "model_ids": ["MiniMax-M2.7"],
            "is_active": True,
        },
    )
    assert active_route.status_code == 200, active_route.text
    inactive_route = client.post(
        "/api/gateway/v1/admin/routes",
        headers=headers,
        json={
            "name": "quality",
            "description": "质量优先",
            "model_ids": ["MiniMax-M2.7"],
            "is_active": False,
        },
    )
    assert inactive_route.status_code == 200, inactive_route.text

    catalog = client.get("/api/gateway/v1/catalog", headers=headers)
    assert catalog.status_code == 200, catalog.text
    body = catalog.json()
    model_ids = {item["model_id"] for item in body["models"]}
    route_ids = {item["model_id"] for item in body["routes"]}
    assert "MiniMax-M2.7" in model_ids
    assert "MiniMax-Offline" not in model_ids
    assert "cheap" in route_ids
    assert "quality" not in route_ids


def test_logical_model_requires_test_before_activate(client, monkeypatch):
    headers = _admin_headers()
    boot = client.post(
        "/api/gateway/v1/admin/providers/bootstrap",
        headers=headers,
        json={
            "name": "minimax",
            "adapter": "openai_compatible",
            "base_url": "https://api.minimax.chat/v1",
            "api_key": "sk-test-minimax",
            "models": [
                {"model_id": "MiniMax-M2.7", "display_name": "MiniMax M2.7", "upstream_model": "MiniMax-M2.7"},
            ],
        },
    )
    assert boot.status_code == 200, boot.text
    row = next(
        item
        for item in client.get("/api/gateway/v1/admin/models", headers=headers).json()["items"]
        if item["model_id"] == "MiniMax-M2.7"
    )
    assert row["is_active"] is False
    assert row["tested_ok"] is False

    denied = client.patch(
        f"/api/gateway/v1/admin/models/{row['id']}",
        headers=headers,
        json={"is_active": True},
    )
    assert denied.status_code == 400
    assert "测试" in denied.json()["detail"]

    async def fake_test(*args, **kwargs):
        return ChatResult(
            text="连接成功",
            raw={},
            usage=UsageInfo(),
            provider="minimax",
            upstream_model="MiniMax-M2.7",
            logical_model_id="MiniMax-M2.7",
            latency_ms=1,
        )

    monkeypatch.setattr("backend.app.gateway.admin_api.test_model_connection", fake_test)
    tested = client.post(f"/api/gateway/v1/admin/models/{row['id']}/test", headers=headers)
    assert tested.status_code == 200, tested.text
    assert tested.json()["item"]["tested_ok"] is True

    enabled = client.patch(
        f"/api/gateway/v1/admin/models/{row['id']}",
        headers=headers,
        json={"is_active": True},
    )
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["is_active"] is True

    changed = client.patch(
        f"/api/gateway/v1/admin/models/{row['id']}",
        headers=headers,
        json={"upstream_model": "MiniMax-Other"},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["is_active"] is False
    assert changed.json()["tested_ok"] is False

    denied_again = client.patch(
        f"/api/gateway/v1/admin/models/{row['id']}",
        headers=headers,
        json={"is_active": True},
    )
    assert denied_again.status_code == 400
    assert "测试" in denied_again.json()["detail"]

