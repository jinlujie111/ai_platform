from backend.app.models import DataSource
from backend.app.services.chat_agent import build_agent_tag_context, build_datasource_context
from backend.app.services.data_tags import normalize_tags, tags_from_db, tags_to_db
from tests.test_api_datasource import DEFAULT_CATALOG_ID, _api_ds


def test_normalize_tags_dedupes_and_caps():
    assert normalize_tags([" 成本 ", "成本", "月表", ""]) == ["成本", "月表"]
    assert normalize_tags("成本,月表，财务") == ["成本", "月表", "财务"]
    assert normalize_tags('["成本","月表"]') == ["成本", "月表"]
    assert len(normalize_tags([str(i) for i in range(20)])) == 12
    assert tags_from_db(tags_to_db(["成本"])) == ["成本"]
    assert tags_from_db(None) == []


def test_agent_tag_context_and_datasource_overlap_order():
    assert "成本" in build_agent_tag_context(["成本"])
    cost = _api_ds(id=1, name="成本月表", tags='["成本"]')
    other = _api_ds(id=2, name="名单接口", tags='["名单"]')
    text = build_datasource_context([other, cost], agent_tags=["成本"])
    assert "当前 Agent 数据标签：成本" in text
    assert "标签=成本" in text
    assert text.index("成本月表") < text.index("名单接口")


def test_create_and_update_datasource_tags(client):
    registered = client.post(
        "/api/auth/register",
        json={"username": "tag_ds_user", "password": "TestPass!234", "display_name": "Tag DS"},
    )
    assert registered.status_code in (200, 201), registered.text
    token = registered.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}

    created = client.post(
        "/api/datasources",
        headers=headers,
        json={
            "name": "成本产品月表-标签",
            "type": "api",
            "host": "http://script-govern.100credit.cn/rest/srm/costProduct",
            "database": DEFAULT_CATALOG_ID,
            "password": "secret-token",
            "tags": [" 成本 ", "成本", "月表"],
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["tags"] == ["成本", "月表"]

    updated = client.put(
        f"/api/datasources/{body['id']}",
        headers=headers,
        json={"tags": ["财务", "成本"]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["tags"] == ["财务", "成本"]

    listed = client.get("/api/datasources", headers=headers)
    assert listed.status_code == 200
    row = next(item for item in listed.json() if item["id"] == body["id"])
    assert row["tags"] == ["财务", "成本"]

    from backend.app.database import SessionLocal

    db = SessionLocal()
    try:
        ds = db.get(DataSource, body["id"])
        assert tags_from_db(ds.tags) == ["财务", "成本"]
    finally:
        db.close()
