import asyncio
import json
import logging
from collections.abc import AsyncIterator
from typing import Any
from urllib.parse import urlencode

import aiohttp

from .decode import (
    build_folder_tree,
    decode_mail_details,
    decode_summary,
    decrypt_file_key,
    decrypt_folder_name,
    decrypt_mail_key,
    decrypt_str,
    extract_ref,
)
from .errors import NotFoundError, PayloadTooLargeError, UpstreamUnavailableError, upstream_status
from .models import Address, AttachmentInfo, Folder, FolderTree

log = logging.getLogger(__name__)

LOAD_MULTIPLE_LIMIT = 100
ENTRY_PAGE = 100
MAX_ID = "zzzzzzzzzzzz"
CONVERSATION_PAGES = 5
EVENT_COUNTERS_TIMEOUT = 3.0
_FATAL_ON_BATCH = (401, 440, 429)

summarize = decode_summary


class FolderScan:
    """Newest-first async iterator over a folder's mails, at most `max_entries` entries.

    Yields the raw mail, or None for an entry whose mail is gone. `cursor` is the last consumed
    MailSetEntry id, the exclusive start of the next page; `exhausted` turns True at the folder end.
    """

    def __init__(self, client: Any, session: Any, entries_list_id: str, cursor: str | None, max_entries: int):
        self._client = client
        self._session = session
        self._entries_list_id = entries_list_id
        self.cursor = cursor
        self.max_entries = max_entries
        self.scanned = 0
        self.exhausted = False

    def __aiter__(self) -> AsyncIterator[dict | None]:
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[dict | None]:
        while self.scanned < self.max_entries:
            count = min(ENTRY_PAGE, self.max_entries - self.scanned)
            entries = await self._client._get_mailset_entries(
                self._session, self._entries_list_id, start=self.cursor, count=count
            )
            if not entries:
                self.exhausted = True
                return
            pairs = []
            for entry in entries:
                entry_id = extract_ref(entry.get("1452"))
                pairs.append((entry_id[1] if entry_id else None, extract_ref(entry.get("1456"))))
            mails = await load_mails(self._client, self._session, [ref for _, ref in pairs if ref])
            for entry_id, ref in pairs:
                self.scanned += 1
                if entry_id:
                    self.cursor = entry_id
                yield mails.get(ref) if ref else None
            if len(entries) < count:
                self.exhausted = True
                return


def scan_folder(client: Any, session: Any, entries_list_id: str, cursor: str | None, max_entries: int) -> FolderScan:
    return FolderScan(client, session, entries_list_id, cursor, max_entries)


async def load_mails(client: Any, session: Any, refs: list[tuple[str, str]]) -> dict[tuple[str, str], dict]:
    by_bag: dict[str, list[str]] = {}
    for bag, elem in refs:
        by_bag.setdefault(bag, []).append(elem)
    loaded: dict[tuple[str, str], dict] = {}
    for bag, elems in by_bag.items():
        for start in range(0, len(elems), LOAD_MULTIPLE_LIMIT):
            chunk = elems[start:start + LOAD_MULTIPLE_LIMIT]
            try:
                items = await client._get_tutanota(
                    client._url("tutanota", "mail", bag), session.access_token, params={"ids": ",".join(chunk)}
                )
            except Exception as error:
                status = upstream_status(error)
                if status is None or status in _FATAL_ON_BATCH:
                    raise
                log.warning("mail load-multiple failed (HTTP %s); loading one by one", status)
                items = await _load_singly(client, session, bag, chunk)
            for mail in items if isinstance(items, list) else []:
                ref = extract_ref(mail.get("99")) if isinstance(mail, dict) else None
                if ref:
                    loaded[ref] = mail
    return loaded


async def _load_singly(client: Any, session: Any, bag: str, elems: list[str]) -> list[dict]:
    items = []
    for elem in elems:
        try:
            items.append(await client.get_single_mail(session, bag, elem))
        except Exception as error:
            if upstream_status(error) != 404:
                raise
    return items


async def get_single_mail(client: Any, session: Any, list_id: str, elem_id: str) -> dict:
    return await client.get_single_mail(session, list_id, elem_id)


def _event_ws_url(client: Any, session: Any) -> str:
    try:
        from tuta.api import CLIENT_VERSION, SYS_MODEL_VERSION, TUTANOTA_MODEL_VERSION
    except ImportError:
        SYS_MODEL_VERSION, TUTANOTA_MODEL_VERSION, CLIENT_VERSION = "150", "108", "0.0.0"
    ws_base = client.base_url.replace("https://", "wss://", 1).replace("http://", "ws://", 1)
    query = urlencode(
        {
            "modelVersions": f"{SYS_MODEL_VERSION}.{TUTANOTA_MODEL_VERSION}",
            "clientVersion": CLIENT_VERSION,
            "userId": session.user_id,
            "accessToken": session.access_token,
        }
    )
    return f"{ws_base}/event?{query}"


async def fetch_unread_counters(client: Any, session: Any) -> dict[str, dict[str, int]] | None:
    """Unread counts per mail group from Tuta's initial `/event` WebSocket `unreadCounterUpdate` frames.

    Returns `{mail_group_id: {folder_id: count}}` with whatever arrived before the stream ended or timed out,
    or `None` if nothing did.
    """
    wanted = getattr(session, "mail_group_id", None)
    by_group: dict[str, dict[str, int]] = {}
    try:
        async with asyncio.timeout(EVENT_COUNTERS_TIMEOUT):
            async with client._http.ws_connect(_event_ws_url(client, session), timeout=EVENT_COUNTERS_TIMEOUT) as ws:
                for _ in range(16):
                    msg = await ws.receive()
                    if msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSING, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                        break
                    if msg.type != aiohttp.WSMsgType.TEXT:
                        continue
                    frame_type, _, payload = msg.data.partition(";")
                    if frame_type == "initialSyncDone":
                        break
                    if frame_type == "unreadCounterUpdate" and payload:
                        data = json.loads(payload)
                        group = str(data.get("1494") or "")
                        if group:
                            by_group[group] = {
                                str(item["1490"]): int(item["1491"])
                                for item in data.get("1495") or []
                                if "1490" in item and "1491" in item
                            }
                        if wanted and wanted in by_group:
                            break
    except Exception as error:
        log.warning("unread counters incomplete: %s", type(error).__name__)
    return by_group or None


async def fetch_folders(client: Any, session: Any, mail_group_key: bytes) -> FolderTree:
    raw_folders, counters_by_group = await asyncio.gather(
        client.get_folders(session),
        fetch_unread_counters(client, session),
    )
    counters = counters_by_group.get(session.mail_group_id) if counters_by_group else None
    folders, labels = build_folder_tree(raw_folders, lambda f: decrypt_folder_name(f, mail_group_key), counters)
    return FolderTree(folders, labels)


async def fetch_message_content(
    client: Any, session: Any, mail_raw: dict, mail_group_key: bytes
) -> tuple[str, list[Address], list[Address], list[Address]]:
    mail_key = decrypt_mail_key(mail_raw, mail_group_key, session)
    if mail_key is None:
        raise UpstreamUnavailableError("This message's key cannot be decrypted.")
    draft = extract_ref(mail_raw.get("1309"))
    if draft:
        details = await client.get_mail_details_draft(session, *draft)
    else:
        details = await client.get_mail_details(session, mail_raw)
    return decode_mail_details(details, mail_key, is_draft=draft is not None)


async def fetch_conversation_refs(client: Any, session: Any, conv_list_id: str) -> list[tuple[str, str]]:
    """Mail refs of a conversation's newest `CONVERSATION_PAGES * ENTRY_PAGE` entries."""
    refs: dict[tuple[str, str], None] = {}
    start = MAX_ID
    for _ in range(CONVERSATION_PAGES):
        entries = await client._get_tutanota(
            client._url("tutanota", "conversationentry", conv_list_id),
            session.access_token,
            params={"start": start, "count": str(ENTRY_PAGE), "reverse": "true"},
        )
        entries = entries if isinstance(entries, list) else []
        for entry in entries:
            if ref := extract_ref(entry.get("124")):
                refs[ref] = None
        last_id = extract_ref(entries[-1].get("118")) if entries else None
        if len(entries) < ENTRY_PAGE or last_id is None:
            break
        start = last_id[1]
    return list(refs)


def _attachment_info(index: int, file_obj: dict, file_key: bytes) -> AttachmentInfo:
    cid = decrypt_str(file_key, file_obj.get("924") or "") or None
    size = file_obj.get("22")
    return AttachmentInfo(
        index=index,
        name=decrypt_str(file_key, file_obj.get("21") or "") or f"attachment-{index}",
        mime_type=decrypt_str(file_key, file_obj.get("23") or "") or "application/octet-stream",
        size=int(size) if size not in (None, "") else None,
        cid=cid,
        is_inline=cid is not None,
    )


def _failed_attachment(index: int, error: str) -> AttachmentInfo:
    return AttachmentInfo(
        index=index, name=f"attachment-{index}", mime_type="application/octet-stream",
        size=None, cid=None, is_inline=False, error=error,
    )


def _file_ref(mail_raw: dict, index: int) -> tuple[str, str] | None:
    refs = mail_raw.get("115") or []
    if not 0 <= index < len(refs):
        return None
    ref = refs[index]
    return (str(ref[0]), str(ref[1])) if isinstance(ref, list) and len(ref) >= 2 else None


async def fetch_attachment_metadata(client: Any, session: Any, mail_raw: dict, mail_group_key: bytes) -> list[AttachmentInfo]:
    attachments = []
    for index in range(len(mail_raw.get("115") or [])):
        ref = _file_ref(mail_raw, index)
        if ref is None:
            attachments.append(_failed_attachment(index, "malformed file reference"))
            continue
        try:
            file_obj = await client.get_file(session, *ref)
        except Exception as error:
            status = upstream_status(error)
            if status is None or status in _FATAL_ON_BATCH:
                raise
            attachments.append(_failed_attachment(index, f"Tuta answered HTTP {status}"))
            continue
        file_key = decrypt_file_key(file_obj, mail_raw, mail_group_key, session)
        if file_key is None:
            attachments.append(_failed_attachment(index, "file key cannot be decrypted"))
            continue
        attachments.append(_attachment_info(index, file_obj, file_key))
    return attachments


async def download_single_attachment(
    client: Any, session: Any, mail_raw: dict, index: int, mail_group_key: bytes, max_bytes: int
) -> tuple[AttachmentInfo, bytes]:
    ref = _file_ref(mail_raw, index)
    if ref is None:
        raise NotFoundError(f"This message has no attachment {index}.")
    file_obj = await client.get_file(session, *ref)
    file_key = decrypt_file_key(file_obj, mail_raw, mail_group_key, session)
    if file_key is None:
        raise UpstreamUnavailableError("This attachment's key cannot be decrypted.")
    info = _attachment_info(index, file_obj, file_key)
    too_large = PayloadTooLargeError(f"The attachment is larger than {max_bytes} bytes.")
    if info.size is not None and info.size > max_bytes:
        raise too_large

    from tuta.crypto import aes_decrypt_tuta

    data = bytearray()
    for chunk in await client.get_file_data(session, file_obj):
        data += aes_decrypt_tuta(file_key, chunk)
        if len(data) > max_bytes:
            raise too_large
    return info, bytes(data)


async def move_message(client: Any, session: Any, ref: tuple[str, str], folder_list_id: str, folder_id: str) -> None:
    await client.move_mails_to_folder(session, [ref], folder_list_id, folder_id)


async def delete_message(
    client: Any,
    session: Any,
    ref: tuple[str, str],
    permanent: bool = False,
    source_folder: tuple[str, str] | None = None,
) -> None:
    if permanent:
        await client.delete_mails(session, [ref], folder_id=source_folder)
    else:
        await client.simple_move_mails(session, [ref], "3")


async def set_message_unread(client: Any, session: Any, ref: tuple[str, str], unread: bool) -> None:
    await client.mark_mails_unread(session, [ref], unread)


async def create_folder(
    client: Any, session: Any, mail_group_key: bytes, name: str, parent_folder: Folder | None = None
) -> tuple[str, str]:
    return await client.create_folder(session, name, mail_group_key, parent_folder=parent_folder)
