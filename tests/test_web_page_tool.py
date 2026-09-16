from backend.app.services.chat_agent import (
    WEB_TOOL_NAMES,
    _fetch_web_page_tool,
    execute_any_tool,
    filter_builtin_tools,
    ToolRuntime,
)


def test_fetch_web_page_is_builtin_without_other_sources():
    tools = filter_builtin_tools(
        None,
        has_datasources=False,
        has_knowledge=False,
        allow_pipeline=False,
    )
    names = {(item.get("function") or {}).get("name") for item in tools}
    assert "fetch_web_page" in names
    assert WEB_TOOL_NAMES <= names


def test_fetch_web_page_can_be_disabled():
    tools = filter_builtin_tools(
        ["list_tables"],
        has_datasources=True,
        has_knowledge=False,
        allow_pipeline=False,
    )
    names = {(item.get("function") or {}).get("name") for item in tools}
    assert "fetch_web_page" not in names


def test_fetch_web_page_tool_returns_truncated_text(monkeypatch):
    monkeypatch.setattr(
        "backend.app.services.web_page.fetch_web_page",
        lambda url: {
            "url": "https://example.com/a",
            "title": "示例",
            "text": "正文内容足够长用于测试。" * 3,
            "content_type": "text/html",
        },
    )
    result = _fetch_web_page_tool({"url": "https://example.com/a"})
    assert result["title"] == "示例"
    assert result["url"] == "https://example.com/a"
    assert "正文内容" in result["text"]
    assert result["truncated"] is False
    assert result["disclaimer"]


async def _run_execute(monkeypatch):
    monkeypatch.setattr(
        "backend.app.services.web_page.fetch_web_page",
        lambda url: {
            "url": url,
            "title": "T",
            "text": "hello world from page",
            "content_type": "text/html",
        },
    )
    return await execute_any_tool(
        "fetch_web_page",
        {"url": "https://example.com"},
        ToolRuntime(),
    )


def test_execute_any_tool_fetch_web_page(monkeypatch):
    import asyncio

    result = asyncio.run(_run_execute(monkeypatch))
    assert result["title"] == "T"
    assert "hello world" in result["text"]
