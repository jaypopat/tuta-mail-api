import asyncio
import base64
import contextlib
import json
import sys
import types
from dataclasses import dataclass, field
from typing import Any

import aiohttp

from tuta_mail_api.config import Settings

TOKEN = "t" * 40


def make_settings(**overrides) -> Settings:
    return Settings(api_token=TOKEN, email="me@example.com", password="pw", **overrides)


def enc(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


def install_fake_crypto(monkeypatch) -> None:
    crypto = types.ModuleType("tuta.crypto")
    crypto.aes_decrypt_tuta = lambda key, data, remove_padding=True: data
    crypto.decrypt_mail_session_key = lambda key, data: b"key:" + data
    crypto.decrypt_mail_body = lambda key, data: data
    crypto.uncompress_lz4 = lambda data: data
    crypto.pq_decapsulate_bucket_key = lambda *args: b"bucket"
    package = types.ModuleType("tuta")
    package.crypto = crypto
    monkeypatch.setitem(sys.modules, "tuta", package)
    monkeypatch.setitem(sys.modules, "tuta.crypto", crypto)


class UpstreamError(Exception):
    def __init__(self, status: int):
        super().__init__(f"TutaAPI {status}")
        self.status_code = status


@dataclass
class RawFolder:
    id: str
    folder_type: str
    name: str = ""
    parent: str | None = None
    folder_list_id: str = "FL"
    mail_list_id: str = ""
    owner_enc_session_key: str = field(default_factory=lambda: enc("fk"))
    name_encrypted: str = ""
    parent_folder_raw: list = field(default_factory=list)

    def __post_init__(self):
        self.mail_list_id = self.mail_list_id or f"E-{self.id}"
        self.name_encrypted = enc(self.name) if self.name else ""
        if self.parent:
            self.parent_folder_raw = [["FL", self.parent]]


def mail(
    elem: str,
    received_ms: int,
    subject: str = "Subject",
    sender: tuple[str, str] = ("Alice", "alice@example.com"),
    unread: bool = False,
    bag: str = "BAG",
    folders: tuple[str, ...] = ("inbox",),
    attachments: int = 0,
    conversation: str | None = None,
    body: str = "<p>Hello</p>",
) -> dict[str, Any]:
    return {
        "99": [bag, elem],
        "102": enc("mail-key"),
        "105": enc(subject),
        "107": str(received_ms),
        "109": "1" if unread else "0",
        "111": [{"94": enc(sender[0]), "95": sender[1]}],
        "1306": [{"94": enc("Me"), "95": "me@example.com"}],
        "1307": "1",
        "115": [["FILES", f"{elem}-f{i}"] for i in range(attachments)],
        "117": [[conversation, f"ce-{elem}"]] if conversation else [],
        "1308": [["ARCHIVE", f"details-{elem}"]],
        "1465": [["FL", f] for f in folders],
        "_body": body,
    }


class FakeWs:
    def __init__(self, frames: list[str], hang_after: bool = False):
        self._frames = list(frames)
        self._hang_after = hang_after

    async def receive(self):
        if not self._frames:
            if self._hang_after:
                await asyncio.Event().wait()
            return types.SimpleNamespace(type=aiohttp.WSMsgType.CLOSED, data=None)
        return types.SimpleNamespace(type=aiohttp.WSMsgType.TEXT, data=self._frames.pop(0))


class FakeHttp:
    def __init__(self, client: "FakeTutaClient"):
        self._client = client

    @contextlib.asynccontextmanager
    async def ws_connect(self, url, **_):
        self._client._record("event_ws", url)
        counters = [{"1490": key, "1491": str(value)} for key, value in self._client.box.counters.items()]
        payload = json.dumps({"1494": "MG", "1495": counters})
        if self._client.event_ws_stalls:
            yield FakeWs(["leaderStatus;{}", f"unreadCounterUpdate;{payload}"], hang_after=True)
        else:
            yield FakeWs(["leaderStatus;{}", f"unreadCounterUpdate;{payload}", "initialSyncDone;"])


@dataclass
class Mailbox:
    folders: list[RawFolder] = field(default_factory=list)
    entries: dict[str, list[tuple[str, tuple[str, str]]]] = field(default_factory=dict)
    mails: dict[tuple[str, str], dict] = field(default_factory=dict)
    files: dict[tuple[str, str], dict] = field(default_factory=dict)
    file_data: dict[tuple[str, str], list[bytes]] = field(default_factory=dict)
    conversations: dict[str, list[tuple[str, str]]] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)

    def add(self, folder_id: str, *mails: dict) -> None:
        for raw in mails:
            ref = (raw["99"][0], raw["99"][1])
            self.mails[ref] = raw
            self.entries.setdefault(f"E-{folder_id}", []).append((f"{int(raw['107']):016d}", ref))

    def add_file(self, mail_ref: tuple[str, str], index: int, name: str, mime: str, data: bytes, cid: str = "") -> None:
        ref = ("FILES", f"{mail_ref[1]}-f{index}")
        self.files[ref] = {
            "15": list(ref),
            "18": enc("file-key"),
            "21": enc(name),
            "22": str(len(data)),
            "23": enc(mime),
            "924": enc(cid) if cid else "",
        }
        self.file_data[ref] = [data[i:i + 4] for i in range(0, len(data), 4)]


class FakeTutaClient:
    base_url = "https://tuta.test"

    def __init__(self, box: Mailbox):
        self.box = box
        self.calls: list[tuple] = []
        self.failures: dict[str, list[Exception]] = {}
        self._http = FakeHttp(self)
        self.event_ws_stalls = False
        self.closed = False

    def fail_next(self, method: str, *errors: Exception) -> None:
        self.failures.setdefault(method, []).extend(errors)

    def _record(self, method: str, *args) -> None:
        self.calls.append((method, *args))
        pending = self.failures.get(method)
        if pending:
            raise pending.pop(0)

    def count(self, method: str) -> int:
        return sum(1 for call in self.calls if call[0] == method)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        self.closed = True

    async def login(self, email, password):
        self._record("login", email)
        return types.SimpleNamespace(user_id="U1", access_token="tok", mail_group_id="MG", priv_ecc=None, kyber_sk=None)

    async def get_mail_group_key(self, session):
        self._record("get_mail_group_key")
        return b"mgk"

    async def logout(self, session):
        self._record("logout")

    async def get_folders(self, session):
        self._record("get_folders")
        return self.box.folders

    def _url(self, app, service, *ids):
        return "/".join([self.base_url, "rest", app, service, *ids])

    async def _get_mailset_entries(self, session, entries_list_id, start=None, count=200):
        self._record("_get_mailset_entries", entries_list_id, start, count)
        newest_first = sorted(self.box.entries.get(entries_list_id, []), reverse=True)
        if start is not None:
            newest_first = [e for e in newest_first if e[0] < start]
        return [{"1452": [entries_list_id, entry_id], "1456": [list(ref)]} for entry_id, ref in newest_first[:count]]

    async def _get_tutanota(self, url, token, params=None):
        service, list_id = url.split("/")[-2:]
        self._record(service, list_id, params)
        if service == "mail":
            return [self.box.mails[(list_id, e)] for e in params["ids"].split(",") if (list_id, e) in self.box.mails]
        if service == "conversationentry":
            assert params["reverse"] == "true"
            entries = [(f"{i:012d}", ref) for i, ref in enumerate(self.box.conversations.get(list_id, []))]
            older = [entry for entry in reversed(entries) if entry[0] < params["start"]][: int(params["count"])]
            return [{"118": [list_id, entry_id], "124": [list(ref)]} for entry_id, ref in older]
        raise AssertionError(f"unexpected GET {url}")

    async def get_single_mail(self, session, list_id, elem_id):
        self._record("get_single_mail", list_id, elem_id)
        if (list_id, elem_id) not in self.box.mails:
            raise UpstreamError(404)
        return self.box.mails[(list_id, elem_id)]

    async def get_mail_details(self, session, raw):
        self._record("get_mail_details", raw["99"][1])
        recipients = {"1279": [{"94": enc("Me"), "95": "me@example.com"}], "1280": [], "1281": []}
        return {"1305": [{"1286": [recipients], "1288": [{"1275": enc(raw["_body"])}]}]}

    async def get_file(self, session, list_id, elem_id):
        self._record("get_file", elem_id)
        return self.box.files[(list_id, elem_id)]

    async def get_file_data(self, session, file_obj):
        self._record("get_file_data", file_obj["15"][1])
        return self.box.file_data[tuple(file_obj["15"])]

    async def move_mails_to_folder(self, session, mail_ids, target_folder_list_id, target_folder_id):
        self._record("move_mails_to_folder", list(mail_ids), target_folder_list_id, target_folder_id)
        for ref in mail_ids:
            for entries in self.box.entries.values():
                entries[:] = [e for e in entries if e[1] != ref]
            raw = self.box.mails.get(ref)
            if raw is not None:
                self.box.entries.setdefault(f"E-{target_folder_id}", []).append((f"{int(raw['107']):016d}", ref))

    async def simple_move_mails(self, session, mail_ids, destination_set_type):
        self._record("simple_move_mails", list(mail_ids), destination_set_type)
        target_id = {"3": "trash", "4": "archive", "5": "spam"}.get(destination_set_type, "trash")
        for ref in mail_ids:
            for entries in self.box.entries.values():
                entries[:] = [e for e in entries if e[1] != ref]
            raw = self.box.mails.get(ref)
            if raw is not None:
                self.box.entries.setdefault(f"E-{target_id}", []).append((f"{int(raw['107']):016d}", ref))

    async def delete_mails(self, session, mail_ids, folder_id=None):
        self._record("delete_mails", list(mail_ids), folder_id)
        for ref in mail_ids:
            for entries in self.box.entries.values():
                entries[:] = [e for e in entries if e[1] != ref]
            self.box.mails.pop(ref, None)

    async def mark_mails_unread(self, session, mail_ids, unread):
        self._record("mark_mails_unread", list(mail_ids), unread)
        for ref in mail_ids:
            raw = self.box.mails.get(ref)
            if raw is not None:
                raw["109"] = "1" if unread else "0"

    async def create_folder(self, session, name, mail_group_key, parent_folder=None):
        parent_id = parent_folder.id if parent_folder else None
        self._record("create_folder", name, parent_id)
        new_id = f"f-{len(self.box.folders) + 1}"
        self.box.folders.append(RawFolder(new_id, "0", name, parent=parent_id))
        return ("FL", new_id)
