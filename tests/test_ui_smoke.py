import re


def test_knowledge_ui_assets_are_served(client):
    html = client.get("/").text
    javascript = client.get("/static/app.js").text
    stylesheet = client.get("/static/styles.css").text

    assert 'id="kbDetailPane"' in html
    assert 'id="addGatewayModelBtn"' in html
    assert 'id="testGatewayModelBtn"' in html
    assert 'id="addModelBtn"' not in html
    assert 'id="addModelModal"' not in html
    assert 'id="gwModelUpstream"' in html
    assert 'id="editGatewayRouteModal"' in html
    assert 'id="gwProviderGrid"' in html
    assert 'id="chatAgentPickerBtn"' not in html
    assert 'id="chatAgentPickerList"' not in html
    assert 'id="dsTestModal"' in html
    assert 'id="panel-sandbox"' in html
    assert 'id="runDsTestBtn"' in html
    assert ".doc,.txt" not in html
    assert "loadKnowledgeBases" in javascript
    assert "knowledgeBaseId" in javascript
    assert ".kb-self-workspace" in stylesheet
    assert ".modal-add-ds" in stylesheet
    assert ".add-ds-layout" in stylesheet
    assert ".ds-schema-cols" in stylesheet
    assert ".app-dialog.modal-add-ds" in stylesheet

    match = re.search(r'(/static/dist/assets/legacy-app-[^"\s]+\.js)', html)
    assert match, "built legacy app bundle should be referenced from index.html"
    legacy_js = client.get(match.group(1)).text
    assert "我的模型（需自行填写 API Key）" not in legacy_js
    assert "还没有已生效的平台模型" in legacy_js
    assert "失败时按顺序切换到下一个模型" in legacy_js
    assert "直接对接指定厂商，不走路由兜底" in legacy_js
    assert "请先测试连接通过后再生效" in legacy_js
    assert ".model-kind-badge" in stylesheet
