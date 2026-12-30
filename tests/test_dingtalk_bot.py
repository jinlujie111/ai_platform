import time

from backend.app.services.dingtalk_bot import (
    compute_sign,
    extract_text,
    should_handle,
    validate_session_webhook,
    verify_signature,
)


def _signed_headers(secret: str, timestamp: str | None = None) -> dict[str, str]:
    ts = timestamp or str(int(time.time() * 1000))
    return {"timestamp": ts, "sign": compute_sign(ts, secret)}


def test_sign_matches_fixed_vector():
    # Base64(HmacSHA256(secret, timestamp + "\n" + secret))
    assert compute_sign("1600000000000", "SEC123") == "5dJbESN1VqizM9DFXtUSP0MigoyPd1b0Hva45GZyCLc="


def test_verify_signature_accepts_current_timestamp(monkeypatch):
    monkeypatch.setenv("DINGTALK_APP_SECRET", "sec")
    monkeypatch.delenv("DINGTALK_ALLOW_UNSIGNED", raising=False)
    ts = str(int(time.time() * 1000))
    ok, reason = verify_signature(ts, compute_sign(ts, "sec"))
    assert ok, reason


def test_verify_signature_rejects_bad_sign_and_stale_timestamp(monkeypatch):
    monkeypatch.setenv("DINGTALK_APP_SECRET", "sec")
    ok, reason = verify_signature(str(int(time.time() * 1000)), "not-the-sign")
    assert not ok
    assert "签名" in reason

    stale = str(int(time.time() * 1000) - 2 * 60 * 60 * 1000)
    ok, reason = verify_signature(stale, compute_sign(stale, "sec"))
    assert not ok
    assert "窗口" in reason


def test_extract_text_strips_mentions_and_reads_rich_text():
    assert extract_text({"msgtype": "text", "text": {"content": " @机器人 今天销量"}}) == "今天销量"
    assert (
        extract_text(
            {
                "msgtype": "richText",
                "content": {"richText": [{"text": "你好"}, {"text": "世界"}]},
            }
        )
        == "你好世界"
    )


def test_should_handle_group_only_when_mentioned():
    assert should_handle({"conversationType": "2", "isInAtList": True})
    assert not should_handle({"conversationType": "2", "isInAtList": False})
    assert should_handle({"conversationType": 1})
    assert not should_handle({"conversationType": "9"})


def test_session_webhook_must_be_dingtalk():
    assert (
        validate_session_webhook("https://oapi.dingtalk.com/robot/sendBySession?session=abc")
        .startswith("https://oapi.dingtalk.com/")
    )
    try:
        validate_session_webhook("https://evil.example/hook")
    except ValueError as exc:
        assert "非法" in str(exc)
    else:
        raise AssertionError("foreign webhook should be rejected")


def test_webhook_disabled(client, monkeypatch):
    monkeypatch.setenv("DINGTALK_ENABLED", "false")
    monkeypatch.delenv("DINGTALK_APP_SECRET", raising=False)
    response = client.post("/api/dingtalk/webhook", json={"msgtype": "text"})
    assert response.status_code == 503


def test_webhook_rejects_bad_signature(client, monkeypatch):
    monkeypatch.setenv("DINGTALK_ENABLED", "true")
    monkeypatch.setenv("DINGTALK_APP_SECRET", "sec")
    monkeypatch.delenv("DINGTALK_ALLOW_UNSIGNED", raising=False)
    response = client.post(
        "/api/dingtalk/webhook",
        headers={"timestamp": str(int(time.time() * 1000)), "sign": "bad"},
        json={"msgtype": "text", "text": {"content": "hi"}, "msgId": "bad-sign"},
    )
    assert response.status_code == 403


def test_webhook_enqueues_at_message_and_skips_duplicates(client, monkeypatch):
    monkeypatch.setenv("DINGTALK_ENABLED", "true")
    monkeypatch.setenv("DINGTALK_APP_SECRET", "sec")
    calls: list[tuple[str, str]] = []

    async def fake_answer(session_webhook: str, user_text: str) -> None:
        calls.append((session_webhook, user_text))

    monkeypatch.setattr("backend.app.dingtalk_api._answer_and_reply", fake_answer)
    payload = {
        "msgtype": "text",
        "text": {"content": " 你好"},
        "msgId": "msg-enqueue-1",
        "conversationType": "2",
        "isInAtList": True,
        "sessionWebhook": "https://oapi.dingtalk.com/robot/sendBySession?session=abc",
    }
    headers = _signed_headers("sec")
    first = client.post("/api/dingtalk/webhook", headers=headers, json=payload)
    second = client.post("/api/dingtalk/webhook", headers=_signed_headers("sec"), json=payload)
    skipped = client.post(
        "/api/dingtalk/webhook",
        headers=_signed_headers("sec"),
        json={**payload, "msgId": "msg-enqueue-2", "isInAtList": False, "text": {"content": "忽略"}},
    )
    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json() == {}
    assert skipped.json().get("skipped") is True
    assert calls == [
        ("https://oapi.dingtalk.com/robot/sendBySession?session=abc", "你好"),
    ]
