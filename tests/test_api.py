import types

import httpx
import pytest

from tuta_mail_api import tuta_transport

from tuta_mail_api.app import create_app
from tuta_mail_api.cache import MailCache
from tuta_mail_api.service import MailService
from tuta_mail_api.session import TutaSession

from .support import TOKEN, FakeTutaClient, Mailbox, RawFolder, UpstreamError, install_fake_crypto, mail, make_settings

T0 = 1_700_000_000_000
INVOICE_BODY = '<p>Invoice <script>alert(1)</script><img src="https://tracker.example/p.gif"><img src="cid:logo@x"></p>'


def build_mailbox() -> Mailbox:
    box = Mailbox(
        folders=[
            RawFolder("trash", "3"),
            RawFolder("work", "0", "Work"),
            RawFolder("inbox", "1"),
            RawFolder("receipts", "0", "Receipts", parent="work"),
            RawFolder("sent", "2"),
            RawFolder("drafts", "6"),
            RawFolder("spam", "5"),
            RawFolder("archive", "4"),
            RawFolder("lbl-imp", "8", "Important"),
        ],
        counters={"inbox": 2, "work": 0},
    )
    billing = ("Billing", "billing@shop.example")
    bob = ("Bob", "bob@example.com")
    box.add(
        "inbox",
        mail("m1", T0 + 100_000, "Invoice March", billing, unread=True),
        mail("m2", T0 + 200_000, "Lunch plans", bob, conversation="C1"),
        mail("m3", T0 + 300_000, "Invoice April", billing, unread=True, attachments=2, body=INVOICE_BODY),
        mail("m4", T0 + 400_000, "Re: Lunch plans", bob, conversation="C1", folders=("inbox", "lbl-imp")),
        mail("m5", T0 + 500_000, "Weekly digest", ("News", "news@example.org")),
    )
    box.add("sent", mail("s1", T0 + 250_000, "Re: Lunch plans", ("Me", "me@example.com"), bag="BAG2", folders=("sent",), conversation="C1"))
    box.conversations["C1"] = [("BAG", "m2"), ("BAG2", "s1"), ("BAG", "m4")]
    box.add_file(("BAG", "m3"), 0, "../evil name.pdf", "application/pdf", b"PDFDATA123")
    box.add_file(("BAG", "m3"), 1, "logo.png", "image/png", b"PNG", cid="logo@x")
    return box


@pytest.fixture
def tuta(monkeypatch):
    install_fake_crypto(monkeypatch)
    return FakeTutaClient(build_mailbox())


@pytest.fixture
def settings():
    return make_settings(max_attachment_bytes=1024)


@pytest.fixture
def app(tuta, settings):
    session = TutaSession(settings, client_factory=lambda: tuta)
    return create_app(settings, MailService(session, MailCache(settings), settings))


@pytest.fixture
async def api(app):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test", headers={"Authorization": f"Bearer {TOKEN}"}) as client:
        yield client


async def get_ok(api, path, **params):
    response = await api.get(path, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def subjects(items):
    return [item["subject"] for item in items]


async def test_health_needs_no_token(api):
    response = await api.get("/health", headers={"Authorization": ""})
    assert response.json() == {"status": "ok", "session_state": "idle", "service": "tuta-mail-api", "version": "0.1.0"}


@pytest.mark.parametrize("header", [None, "Bearer wrong-token", f"Basic {TOKEN}", f"Bearer {TOKEN}x"])
async def test_every_v1_route_requires_the_token(app, api, header, tuta):
    routes = [
        (method, p.replace("{folder_id}", "inbox").replace("{message_id}", "BAG:m3").replace("{index}", "0"))
        for p, methods in app.openapi()["paths"].items()
        for method in methods
    ]
    assert len(routes) == 12
    headers = {"Authorization": header} if header else {"Authorization": ""}
    for method, path in routes:
        response = await api.request(method.upper(), path, headers=headers)
        assert response.status_code == 401, (method, path)
        assert response.json() == {"_tag": "Unauthorized", "message": "A valid bearer token is required."}
        assert response.headers["www-authenticate"] == "Bearer"
    assert tuta.calls == []


async def test_openapi_contract(api):
    response = await api.get("/openapi.json", headers={"Authorization": ""})
    spec = response.json()
    operations = {
        path: {method: op["operationId"] for method, op in methods.items()} for path, methods in spec["paths"].items()
    }
    assert operations == {
        "/v1/folders": {"get": "listFolders", "post": "createFolder"},
        "/v1/index": {"get": "getMailboxIndex"},
        "/v1/folders/{folder_id}/messages": {"get": "listMessages"},
        "/v1/folders/{folder_id}/search": {"get": "searchMessages"},
        "/v1/messages/{message_id}": {"get": "getMessage", "delete": "deleteMessage"},
        "/v1/messages/{message_id}/move": {"post": "moveMessage"},
        "/v1/messages/{message_id}/unread": {"post": "setMessageUnread"},
        "/v1/messages/{message_id}/attachments": {"get": "listAttachments"},
        "/v1/messages/{message_id}/attachments/{index}": {"get": "downloadAttachment"},
        "/v1/messages/{message_id}/thread": {"get": "getThread"},
    }
    assert spec["components"]["securitySchemes"] == {"bearerAuth": {"type": "http", "scheme": "bearer"}}
    schemas = spec["components"]["schemas"]
    assert "HTTPValidationError" not in schemas

    def error_schemas(schema):
        refs = [schema] if "$ref" in schema else schema["anyOf"]
        return [schemas[ref["$ref"].rsplit("/", 1)[1]] for ref in refs]

    for path, methods in spec["paths"].items():
        for op in methods.values():
            assert op["tags"] == ["mail"]
            assert op["security"] == [{"bearerAuth": []}]
            assert "422" not in op["responses"]
            for status, declared in op["responses"].items():
                if status == "200":
                    continue
                for error in error_schemas(declared["content"]["application/json"]["schema"]):
                    assert set(error["required"]) == {"_tag", "message"}
                    assert "const" in error["properties"]["_tag"]
                    assert error["properties"]["message"]["type"] == "string"

    download = spec["paths"]["/v1/messages/{message_id}/attachments/{index}"]["get"]["responses"]
    assert download["200"]["content"] == {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}}
    assert "413" in download
    tags = {e["properties"]["_tag"]["const"] for e in error_schemas(download["502"]["content"]["application/json"]["schema"])}
    assert tags == {"UpstreamClientOutdated", "UpstreamUnavailable"}


async def test_folders_tree_with_unread_counts_is_cached(api, tuta):
    body = await get_ok(api, "/v1/folders")
    assert [f["path"] for f in body["folders"]] == ["Inbox", "Sent", "Drafts", "Archive", "Spam", "Trash", "Work", "Work/Receipts"]
    inbox = body["folders"][0]
    assert (inbox["id"], inbox["entries_list_id"], inbox["kind"], inbox["unread_count"], inbox["is_system"]) == (
        "inbox", "E-inbox", "inbox", 2, True,
    )
    receipts = body["folders"][-1]
    assert (receipts["parent_id"], receipts["depth"], receipts["unread_count"]) == ("work", 1, 0)
    assert [(label["name"], label["is_label"]) for label in body["labels"]] == [("Important", True)]
    assert body["cached"] is False
    ws_call = next(call for call in tuta.calls if call[0] == "event_ws")
    assert ws_call[1].startswith("wss://tuta.test/event?")
    assert "userId=U1" in ws_call[1] and "accessToken=tok" in ws_call[1]

    again = await get_ok(api, "/v1/folders")
    assert again["cached"] is True and again["fetched_at"] == body["fetched_at"]
    assert tuta.count("get_folders") == 1
    assert (await get_ok(api, "/v1/folders", refresh="true"))["cached"] is False
    assert tuta.count("get_folders") == 2


async def test_folders_succeed_with_null_unread_counts_when_event_ws_fails(api, tuta):
    tuta.fail_next("event_ws", OSError("ws down"))
    body = await get_ok(api, "/v1/folders")
    assert len(body["folders"]) == 8
    assert all(f["unread_count"] is None for f in body["folders"])


async def test_unread_counts_survive_an_event_stream_that_never_finishes_syncing(api, tuta, monkeypatch):
    monkeypatch.setattr(tuta_transport, "EVENT_COUNTERS_TIMEOUT", 0.2)
    tuta.event_ws_stalls = True
    body = await get_ok(api, "/v1/folders")
    assert body["folders"][0]["unread_count"] == 2


async def test_unread_counters_collected_before_a_timeout_are_kept(tuta, monkeypatch):
    monkeypatch.setattr(tuta_transport, "EVENT_COUNTERS_TIMEOUT", 0.05)
    tuta.event_ws_stalls = True
    session = types.SimpleNamespace(user_id="U1", access_token="tok", mail_group_id="OTHER")
    assert await tuta_transport.fetch_unread_counters(tuta, session) == {"MG": {"inbox": 2, "work": 0}}


async def test_messages_page_newest_first_with_cursor(api, tuta):
    first = await get_ok(api, "/v1/folders/inbox/messages", limit=2)
    assert subjects(first["items"]) == ["Weekly digest", "Re: Lunch plans"]
    assert (first["folder_id"], first["folder_name"], first["has_more"], first["cached"]) == ("inbox", "Inbox", True, False)
    item = first["items"][1]
    assert item["id"] == "BAG:m4" and item["label_ids"] == ["lbl-imp"] and item["folder_id"] == "inbox"
    assert item["sender"]["formatted"] == "Bob <bob@example.com>"

    second = await get_ok(api, "/v1/folders/inbox/messages", limit=2, cursor=first["next_cursor"])
    assert subjects(second["items"]) == ["Invoice April", "Lunch plans"]
    third = await get_ok(api, "/v1/folders/E-inbox/messages", limit=2, cursor=second["next_cursor"])
    assert subjects(third["items"]) == ["Invoice March"]
    assert (third["has_more"], third["next_cursor"]) == (False, None)


async def test_messages_page_is_cached_until_refresh(api, tuta):
    await get_ok(api, "/v1/folders/inbox/messages", limit=2)
    scans = tuta.count("_get_mailset_entries")
    cached = await get_ok(api, "/v1/folders/inbox/messages", limit=2)
    assert cached["cached"] is True
    assert tuta.count("_get_mailset_entries") == scans
    refreshed = await get_ok(api, "/v1/folders/inbox/messages", limit=2, refresh="true")
    assert refreshed["cached"] is False
    assert tuta.count("_get_mailset_entries") == scans + 1


async def test_messages_load_in_batches(api, tuta):
    await get_ok(api, "/v1/folders/inbox/messages", limit=5)
    assert tuta.count("mail") == 1
    assert tuta.count("get_single_mail") == 0


async def test_unread_only(api):
    body = await get_ok(api, "/v1/folders/inbox/messages", unread_only="true")
    assert subjects(body["items"]) == ["Invoice April", "Invoice March"]
    assert all(item["unread"] for item in body["items"])


@pytest.mark.parametrize(
    "path, params, status, tag",
    [
        ("/v1/folders/nope/messages", {}, 404, "NotFound"),
        ("/v1/folders/inbox/messages", {"limit": 0}, 400, "InvalidInput"),
        ("/v1/folders/inbox/messages", {"limit": 101}, 400, "InvalidInput"),
        ("/v1/folders/inbox/messages", {"cursor": "bad cursor!"}, 400, "InvalidInput"),
        ("/v1/messages/not-an-id", {}, 400, "InvalidInput"),
        ("/v1/messages/BAG:missing", {}, 404, "NotFound"),
        ("/v1/messages/BAG:m3", {"max_body_bytes": 10}, 400, "InvalidInput"),
        ("/v1/messages/BAG:m3/attachments/7", {}, 404, "NotFound"),
        ("/v1/messages/BAG:m3/attachments/-1", {}, 400, "InvalidInput"),
        ("/v1/folders/inbox/search", {"max_scan": 501}, 400, "InvalidInput"),
        ("/v1/folders/inbox/search", {"after": "2024-01-02T00:00:00Z", "before": "2024-01-01T00:00:00Z"}, 400, "InvalidInput"),
        ("/v1/messages/BAG:m3/thread", {"limit": 0}, 400, "InvalidInput"),
    ],
)
async def test_errors_use_tagged_json(api, path, params, status, tag):
    response = await api.get(path, params=params)
    assert response.status_code == status
    body = response.json()
    assert set(body) == {"_tag", "message"} and body["_tag"] == tag and body["message"]


async def test_get_message_reuses_the_listed_header(api, tuta):
    await get_ok(api, "/v1/folders/inbox/messages", limit=5)
    message = await get_ok(api, "/v1/messages/BAG:m3")
    assert tuta.count("get_single_mail") == 0
    assert message["subject"] == "Invoice April"
    await get_ok(api, "/v1/messages/BAG:m3", refresh="true")
    assert tuta.count("get_single_mail") == 1


async def test_get_message_fetches_an_unlisted_header(api, tuta):
    message = await get_ok(api, "/v1/messages/BAG:m5")
    assert message["subject"] == "Weekly digest"
    assert tuta.count("get_single_mail") == 1


async def test_get_message_sanitizes_and_defers_attachments(api, tuta):
    message = await get_ok(api, "/v1/messages/BAG:m3")
    assert "script" not in message["body_html"] and "alert" not in message["body_html"]
    assert 'data-blocked-src="https://tracker.example/p.gif"' in message["body_html"]
    assert 'src="cid:logo@x"' in message["body_html"]
    assert message["has_remote_images"] is True
    assert message["body_text"] == "Invoice"
    assert message["to"] == [{"name": "Me", "address": "me@example.com", "formatted": "Me <me@example.com>"}]
    assert (message["has_attachments"], message["attachment_count"]) == (True, 2)
    assert (message["attachments_loaded"], message["attachments"]) == (False, None)
    assert tuta.count("get_file") == 0

    with_images = await get_ok(api, "/v1/messages/BAG:m3", allow_remote_images="true", include_attachments="true")
    assert 'src="https://tracker.example/p.gif"' in with_images["body_html"]
    assert with_images["attachments_loaded"] is True
    assert [a["name"] for a in with_images["attachments"]] == ["../evil name.pdf", "logo.png"]
    assert tuta.count("get_file") == 2
    assert tuta.count("get_file_data") == 0


async def test_get_message_body_cache_and_truncation(api, tuta):
    await get_ok(api, "/v1/messages/BAG:m3")
    await get_ok(api, "/v1/messages/BAG:m3")
    assert tuta.count("get_mail_details") == 1
    tuta.box.mails[("BAG", "m5")]["_body"] = "<p>" + "x" * 3000 + "</p>"
    long = await get_ok(api, "/v1/messages/BAG:m5", max_body_bytes=1024)
    assert long["body_truncated"] is True
    assert len(long["body_text"].encode()) <= 1024


async def test_list_attachments_metadata_only(api, tuta):
    body = await get_ok(api, "/v1/messages/BAG:m3/attachments")
    assert body == {
        "message_id": "BAG:m3",
        "attachments": [
            {"index": 0, "name": "../evil name.pdf", "mime_type": "application/pdf", "size": 10, "cid": None, "is_inline": False, "error": None},
            {"index": 1, "name": "logo.png", "mime_type": "image/png", "size": 3, "cid": "logo@x", "is_inline": True, "error": None},
        ],
    }
    await get_ok(api, "/v1/messages/BAG:m3/attachments")
    assert tuta.count("get_file") == 2 and tuta.count("get_file_data") == 0


async def test_download_one_attachment(api, tuta):
    response = await api.get("/v1/messages/BAG:m3/attachments/0")
    assert response.status_code == 200
    assert response.content == b"PDFDATA123"
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["content-disposition"] == "attachment; filename=\"evil name.pdf\"; filename*=UTF-8''evil%20name.pdf"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert [call[1] for call in tuta.calls if call[0] == "get_file"] == ["m3-f0"]


async def test_download_refuses_oversized_attachment(api, tuta):
    tuta.box.add_file(("BAG", "m3"), 1, "big.bin", "application/octet-stream", b"x" * 2048)
    response = await api.get("/v1/messages/BAG:m3/attachments/1")
    assert response.status_code == 413 and response.json()["_tag"] == "PayloadTooLarge"
    assert tuta.count("get_file_data") == 0

    tuta.box.files[("FILES", "m3-f1")]["22"] = ""
    response = await api.get("/v1/messages/BAG:m3/attachments/1")
    assert response.status_code == 413


async def test_search_filters_and_reports_why_it_stopped(api):
    body = await get_ok(api, "/v1/folders/inbox/search", q="invoice")
    assert subjects(body["items"]) == ["Invoice April", "Invoice March"]
    assert (body["stopped_reason"], body["scanned"], body["has_more"], body["next_cursor"]) == ("end_of_folder", 5, False, None)

    by_sender = await get_ok(api, "/v1/folders/inbox/search", sender="BOB@", unread="false")
    assert subjects(by_sender["items"]) == ["Re: Lunch plans", "Lunch plans"]
    with_files = await get_ok(api, "/v1/folders/inbox/search", has_attachments="true")
    assert subjects(with_files["items"]) == ["Invoice April"]


async def test_search_pages_with_a_cursor(api):
    first = await get_ok(api, "/v1/folders/inbox/search", subject="lunch", limit=1)
    assert subjects(first["items"]) == ["Re: Lunch plans"]
    assert (first["stopped_reason"], first["has_more"]) == ("limit_reached", True)
    second = await get_ok(api, "/v1/folders/inbox/search", subject="lunch", limit=1, cursor=first["next_cursor"])
    assert subjects(second["items"]) == ["Lunch plans"]


async def test_search_scan_budget(api):
    body = await get_ok(api, "/v1/folders/inbox/search", q="invoice", max_scan=2)
    assert (body["items"], body["scanned"], body["stopped_reason"], body["has_more"]) == ([], 2, "scan_budget_reached", True)
    rest = await get_ok(api, "/v1/folders/inbox/search", q="invoice", max_scan=10, cursor=body["next_cursor"])
    assert subjects(rest["items"]) == ["Invoice April", "Invoice March"]


async def test_search_stops_once_older_than_after(api):
    body = await get_ok(api, "/v1/folders/inbox/search", after="2023-11-14T22:19:00Z")
    assert subjects(body["items"]) == ["Weekly digest", "Re: Lunch plans"]
    assert (body["scanned"], body["stopped_reason"], body["has_more"]) == (3, "end_of_folder", False)


async def test_search_treats_naive_times_as_utc(api):
    body = await get_ok(api, "/v1/folders/inbox/search", after="2023-11-14T22:19:00")
    assert subjects(body["items"]) == ["Weekly digest", "Re: Lunch plans"]


async def test_search_matches_cache_headers(api, tuta):
    await get_ok(api, "/v1/folders/inbox/search", q="digest")
    await get_ok(api, "/v1/messages/BAG:m5")
    assert tuta.count("get_single_mail") == 0


async def test_thread_is_chronological_across_folders(api, tuta):
    body = await get_ok(api, "/v1/messages/BAG:m4/thread")
    assert [item["id"] for item in body["items"]] == ["BAG:m2", "BAG2:s1", "BAG:m4"]
    assert [item["folder_id"] for item in body["items"]] == ["inbox", "sent", "inbox"]
    assert body["items"][2]["label_ids"] == ["lbl-imp"]
    assert (body["conversation_id"], body["thread_size"], body["older_omitted"]) == ("C1", 3, 0)

    limited = await get_ok(api, "/v1/messages/BAG:m4/thread", limit=2)
    assert [item["id"] for item in limited["items"]] == ["BAG2:s1", "BAG:m4"]
    assert limited["older_omitted"] == 1


async def test_thread_of_a_message_without_conversation(api):
    body = await get_ok(api, "/v1/messages/BAG:m5/thread")
    assert ([item["id"] for item in body["items"]], body["conversation_id"], body["thread_size"]) == (["BAG:m5"], None, 1)


async def test_expired_session_is_renewed_and_cache_dropped(api, tuta):
    await get_ok(api, "/v1/folders")
    tuta.fail_next("_get_mailset_entries", UpstreamError(440))
    body = await get_ok(api, "/v1/folders/inbox/messages", limit=1)
    assert subjects(body["items"]) == ["Weekly digest"]
    assert tuta.count("login") == 2
    assert (await get_ok(api, "/v1/folders"))["cached"] is False


async def test_rejected_login_answers_session_cooldown(api, tuta):
    tuta.fail_next("login", UpstreamError(401))
    for _ in range(2):
        response = await api.get("/v1/folders")
        assert response.status_code == 503
        assert response.json()["_tag"] == "SessionCooldown"
    assert tuta.count("login") == 1
    assert (await api.get("/health")).json()["session_state"] == "cooldown"


async def test_outdated_client_is_reported(api, tuta):
    tuta.fail_next("get_folders", UpstreamError(474))
    response = await api.get("/v1/folders")
    assert response.status_code == 502
    assert response.json()["_tag"] == "UpstreamClientOutdated"


async def test_shutdown_logs_out(app, api, tuta):
    async with app.router.lifespan_context(app):
        await get_ok(api, "/v1/folders")
    assert tuta.count("logout") == 1


async def test_unhandled_errors_answer_internal_without_logging_details(api, tuta, caplog):
    tuta.fail_next("get_folders", ValueError("Subject: private details"))
    response = await api.get("/v1/folders")
    assert response.status_code == 500
    assert response.json() == {"_tag": "Internal", "message": "Internal server error."}
    assert "ValueError" in caplog.text
    assert "private details" not in caplog.text


async def test_attachment_mime_header_cannot_carry_injected_headers(api, tuta):
    tuta.box.add_file(("BAG", "m3"), 0, "a.txt", "text/plain\r\nX-Injected: 1", b"data")
    response = await api.get("/v1/messages/BAG:m3/attachments/0")
    assert response.status_code == 200
    assert response.headers["x-attachment-mime-type"] == "application/octet-stream"
    assert "x-injected" not in response.headers
    logo = await api.get("/v1/messages/BAG:m3/attachments/1")
    assert logo.headers["x-attachment-mime-type"] == "image/png"


async def test_thread_longer_than_one_page_keeps_its_newest_messages(api, tuta):
    thread = [mail(f"t{i}", T0 + 1_000_000 + i * 1000, f"Reply {i}", conversation="C2") for i in range(250)]
    tuta.box.add("archive", *thread)
    tuta.box.conversations["C2"] = [("BAG", f"t{i}") for i in range(250)]
    body = await get_ok(api, "/v1/messages/BAG:t0/thread", limit=3)
    assert [item["id"] for item in body["items"]] == ["BAG:t247", "BAG:t248", "BAG:t249"]
    assert (body["thread_size"], body["older_omitted"]) == (250, 247)


async def test_mailbox_index_loads_all_non_trash_folders_caches_and_warms_headers(api, tuta):
    tuta.box.add(
        "receipts",
        mail("r1", 1_700_000_005_000, subject="IndiGo Flight Receipt", sender=("IndiGo", "bookings@goindigo.in"), folders=("receipts",)),
    )
    tuta.box.add(
        "trash",
        mail("t1", 1_700_000_009_000, subject="IndiGo Old Promo", sender=("Promo", "promo@goindigo.in"), folders=("trash",)),
    )

    body = await get_ok(api, "/v1/index")
    assert body["cached"] is False
    assert [e["folder_id"] for e in body["entries"]] == ["inbox", "sent", "drafts", "archive", "work", "receipts"]
    receipts = next(e for e in body["entries"] if e["folder_id"] == "receipts")
    assert [m["subject"] for m in receipts["items"]] == ["IndiGo Flight Receipt"]
    assert body["total_messages"] == sum(len(e["items"]) for e in body["entries"])

    # Repeat call hits memory cache with zero upstream calls.
    tuta.calls.clear()
    cached = await get_ok(api, "/v1/index")
    assert cached["cached"] is True
    assert tuta.calls == []

    # Opening an indexed message reuses the cached raw header (no single-mail fetch).
    detail = await get_ok(api, "/v1/messages/BAG:r1")
    assert detail["subject"] == "IndiGo Flight Receipt"
    assert not any(call[0] == "get_single_mail" for call in tuta.calls)

    # Refresh picks up newly arrived mail; include_trash_spam includes trash and spam.
    tuta.box.add("work", mail("w2", 1_700_000_010_000, subject="New Work Note", folders=("work",)))
    refreshed = await get_ok(api, "/v1/index", refresh="true", include_trash_spam="true")
    assert refreshed["cached"] is False
    by_folder = {e["folder_id"]: [m["subject"] for m in e["items"]] for e in refreshed["entries"]}
    assert "New Work Note" in by_folder["work"]
    assert by_folder["trash"] == ["IndiGo Old Promo"]


async def test_move_and_delete_messages_invalidate_caches(api, tuta):
    # Warm the index first so we verify mutations clear stale cache entries.
    initial = await get_ok(api, "/v1/index")
    assert initial["cached"] is False

    moved = await api.post("/v1/messages/BAG:m1/move", json={"target_folder_id": "receipts"})
    assert moved.status_code == 200, moved.text
    assert moved.json() == {
        "message_id": "BAG:m1",
        "target_folder_id": "receipts",
        "target_folder_name": "Receipts",
        "moved": True,
    }
    assert ("move_mails_to_folder", [("BAG", "m1")], "FL", "receipts") in tuta.calls

    # Index cache was invalidated, so the next index reflects the move.
    after_move = await get_ok(api, "/v1/index")
    assert after_move["cached"] is False
    by_folder = {e["folder_id"]: [m["id"] for m in e["items"]] for e in after_move["entries"]}
    assert "BAG:m1" in by_folder["receipts"]
    assert "BAG:m1" not in by_folder["inbox"]

    # Rejects moving to a label.
    bad_label = await api.post("/v1/messages/BAG:m1/move", json={"target_folder_id": "lbl-imp"})
    assert bad_label.status_code == 400
    assert bad_label.json()["_tag"] == "InvalidInput"

    # Default DELETE moves to Trash.
    trashed = await api.delete("/v1/messages/BAG:m1")
    assert trashed.status_code == 200, trashed.text
    assert trashed.json() == {"message_id": "BAG:m1", "action": "trashed"}
    assert ("simple_move_mails", [("BAG", "m1")], "3") in tuta.calls

    # Permanent DELETE calls delete_mails with Trash folder ref.
    deleted = await api.delete("/v1/messages/BAG:m1", params={"permanent": "true"})
    assert deleted.status_code == 200, deleted.text
    assert deleted.json() == {"message_id": "BAG:m1", "action": "deleted"}
    assert ("delete_mails", [("BAG", "m1")], ("FL", "trash")) in tuta.calls


async def test_set_unread_and_create_folder_invalidate_caches(api, tuta):
    # Mark m1 read and verify cache invalidated + Tuta updated.
    res = await api.post("/v1/messages/BAG:m1/unread", json={"unread": False})
    assert res.status_code == 200, res.text
    assert res.json() == {"message_id": "BAG:m1", "unread": False}
    assert ("mark_mails_unread", [("BAG", "m1")], False) in tuta.calls

    # Mark m1 unread again.
    res2 = await api.post("/v1/messages/BAG:m1/unread", json={"unread": True})
    assert res2.status_code == 200
    assert res2.json() == {"message_id": "BAG:m1", "unread": True}

    # Create a custom root folder and a nested folder.
    created = await api.post("/v1/folders", json={"name": "Taxes 2026"})
    assert created.status_code == 200, created.text
    folder = created.json()["folder"]
    assert folder["name"] == "Taxes 2026"
    assert folder["path"] == "Taxes 2026"
    assert folder["depth"] == 0

    nested = await api.post("/v1/folders", json={"name": "Invoices", "parent_folder_id": folder["id"]})
    assert nested.status_code == 200, nested.text
    child = nested.json()["folder"]
    assert child["path"] == "Taxes 2026/Invoices"
    assert child["parent_id"] == folder["id"]
    assert child["depth"] == 1

    # Blank folder name rejected with 400 InvalidInput.
    bad = await api.post("/v1/folders", json={"name": "   "})
    assert bad.status_code == 400
    assert bad.json()["_tag"] == "InvalidInput"

    # Control characters and overly long names rejected with 400 InvalidInput.
    bad_ctrl = await api.post("/v1/folders", json={"name": "Bad\nName"})
    assert bad_ctrl.status_code == 400
    assert bad_ctrl.json()["_tag"] == "InvalidInput"

    bad_len = await api.post("/v1/folders", json={"name": "x" * 101})
    assert bad_len.status_code == 400
    assert bad_len.json()["_tag"] == "InvalidInput"

    # Permanent delete rejects label as folder_id.
    bad_del = await api.delete("/v1/messages/BAG:m1", params={"permanent": "true", "folder_id": "lbl-imp"})
    assert bad_del.status_code == 400
    assert bad_del.json()["_tag"] == "InvalidInput"


async def test_standalone_ui_serving_and_security_headers(tmp_path, settings, tuta):
    from dataclasses import replace

    from httpx import ASGITransport, AsyncClient
    from tuta_mail_api.app import create_app
    from tuta_mail_api.cache import MailCache
    from tuta_mail_api.service import MailService
    from tuta_mail_api.session import TutaSession

    ui_dir = tmp_path / "web-dist"
    (ui_dir / "assets").mkdir(parents=True)
    (ui_dir / "index.html").write_text("<!doctype html><div id='root'>Tuta Mail</div>")
    (ui_dir / "assets" / "app.js").write_text("console.log('ok');")
    (tmp_path / "secret.txt").write_text("do-not-leak")

    ui_settings = replace(settings, ui_dir=ui_dir)
    service = MailService(TutaSession(ui_settings, client_factory=lambda: tuta), MailCache(ui_settings), ui_settings)
    app = create_app(ui_settings, service)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        root = await client.get("/")
        assert root.status_code == 200
        assert (await client.head("/")).status_code == 200
        assert "Tuta Mail" in root.text
        assert "frame-ancestors 'none'" in root.headers["content-security-policy"]
        assert root.headers["x-content-type-options"] == "nosniff"
        assert root.headers["referrer-policy"] == "no-referrer"
        assert root.headers["cache-control"] == "no-cache"

        asset = await client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "immutable" in asset.headers["cache-control"]

        # Traversal outside ui_dir falls back to index.html, never leaks sibling files.
        traversal = await client.get("/../secret.txt")
        assert "do-not-leak" not in traversal.text

        # Reserved API paths are never shadowed by the SPA fallback.
        unauth = await client.get("/v1/folders")
        assert unauth.status_code == 401
        missing_v1 = await client.get("/v1/does-not-exist", headers={"Authorization": f"Bearer {ui_settings.api_token}"})
        assert missing_v1.status_code == 404
        assert missing_v1.json()["_tag"] == "NotFound"

        # OpenAPI schema still exposes strictly /v1/* routes (12 operations).
        schema = (await client.get("/openapi.json")).json()
        assert all(path.startswith("/v1/") for path in schema["paths"])
        assert sum(len(ops) for ops in schema["paths"].values()) == 12
