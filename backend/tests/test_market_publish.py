"""Smoke tests for market publish / approve / catalog."""
from __future__ import annotations

from fastapi.testclient import TestClient


def test_market_publish_approve_catalog_flow(monkeypatch):
    from app.database import SessionLocal, init_db
    from app.main import app
    from app.models import User
    from app.services.auth_security import hash_password

    init_db()
    db = SessionLocal()
    try:
        admin = db.query(User).filter(User.username == "market_admin_test").first()
        if not admin:
            admin = User(
                username="market_admin_test",
                password_hash=hash_password("Admin123!"),
                display_name="Market Admin",
                role="admin",
                is_active=1,
                must_change_password=0,
            )
            db.add(admin)
            db.commit()
            db.refresh(admin)
        user = db.query(User).filter(User.username == "market_user_test").first()
        if not user:
            user = User(
                username="market_user_test",
                password_hash=hash_password("User123!"),
                display_name="Market User",
                role="user",
                is_active=1,
                must_change_password=0,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
    finally:
        db.close()

    client = TestClient(app)

    def login(username: str, password: str) -> str:
        res = client.post("/api/auth/login", json={"username": username, "password": password})
        assert res.status_code == 200, res.text
        return res.json()["token"]

    user_token = login("market_user_test", "User123!")
    admin_token = login("market_admin_test", "Admin123!")
    uh = {"Authorization": f"Bearer {user_token}"}
    ah = {"Authorization": f"Bearer {admin_token}"}

    pub = client.post(
        "/api/market/publish",
        headers=uh,
        json={
            "resource_type": "skill",
            "source_id": "skill_test_" + str(user.id) + "_flow",
            "name": "测试客户维度 Skill",
            "description": "仅供单测",
            "payload": {"prompt": "你是客户维度助手，禁止全量拉取。"},
            "tags": ["客户维度", "测试"],
        },
    )
    assert pub.status_code == 200, pub.text
    listing = pub.json()
    assert listing["publish_status"] == "pending_approval"
    assert "客户维度" in listing["tags"]
    listing_id = listing["id"]

    catalog_before = client.get("/api/market/catalog?type=skill", headers=uh)
    assert catalog_before.status_code == 200
    assert all(item["id"] != listing_id for item in catalog_before.json())

    pending = client.get("/api/market/pending", headers=ah)
    assert pending.status_code == 200
    assert any(item["id"] == listing_id for item in pending.json())

    approved = client.post(f"/api/market/{listing_id}/approve", headers=ah, json={"note": "ok"})
    assert approved.status_code == 200, approved.text
    assert approved.json()["publish_status"] == "approved"

    catalog = client.get("/api/market/catalog?type=skill", headers=uh)
    assert catalog.status_code == 200
    assert any(item["id"] == listing_id for item in catalog.json())

    installed = client.post(f"/api/market/{listing_id}/install", headers=uh)
    assert installed.status_code == 200, installed.text
    body = installed.json()
    assert body["ok"] is True
    assert body["resource_type"] == "skill"
    assert body["installed"]["prompt"]
