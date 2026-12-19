import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime
from types import ModuleType
from typing import Any

from . import __version__, tuta_transport
from .cache import MailCache
from .config import Settings
from .decode import extract_ref, parse_message_id, truncate_utf8
from .errors import InvalidInputError, NotFoundError
from .models import (
    Address,
    AttachmentInfo,
    AttachmentListResponse,
    CreateFolderResponse,
    DeleteMessageResponse,
    Folder,
    FolderKind,
    FolderListResponse,
    FolderTree,
    HealthResponse,
    IndexedFolder,
    MailboxIndexResponse,
    MessageDetail,
    MessagePageResponse,
    MessageSummary,
    MoveMessageResponse,
    RenderedBody,
    SearchResponse,
    ThreadResponse,
    UnreadResponse,
)
from .sanitize import html_to_plain_text, sanitize_html
from .session import TutaSession

UNREAD_SCAN_BUDGET = 500
MAILBOX_INDEX_CONCURRENCY = 4
_EXCLUDED_INDEX_KINDS = frozenset({FolderKind.spam, FolderKind.trash})
_NON_INDEXABLE_KINDS = frozenset({FolderKind.all, FolderKind.label})
MAX_BODY_BYTES_LIMIT = 5 * 1024 * 1024
MIN_BODY_BYTES = 1024


def _bounded(name: str, value: int, low: int, high: int) -> int:
    if not low <= value <= high:
        raise InvalidInputError(f"{name} must be between {low} and {high}.")
    return value


def render_body(
    raw_html: str,
    to: list[Address],
    cc: list[Address],
    bcc: list[Address],
    allow_remote_images: bool,
    max_body_bytes: int,
) -> RenderedBody:
    html, html_truncated = truncate_utf8(raw_html, max_body_bytes)
    sanitized = sanitize_html(html, allow_remote_images=allow_remote_images)
    text, text_truncated = truncate_utf8(html_to_plain_text(html), max_body_bytes)
    return RenderedBody(
        html=sanitized.html,
        text=text,
        to=to,
        cc=cc,
        bcc=bcc,
        has_remote_images=sanitized.has_remote_images,
        truncated=html_truncated or text_truncated,
    )


@dataclass(frozen=True)
class SearchFilters:
    q: str | None = None
    sender: str | None = None
    subject: str | None = None
    unread: bool | None = None
    has_attachments: bool | None = None
    after: datetime | None = None
    before: datetime | None = None

    def __post_init__(self) -> None:
        for name in ("after", "before"):
            value = getattr(self, name)
            if value is not None and value.tzinfo is None:
                object.__setattr__(self, name, value.replace(tzinfo=UTC))

    def matches(self, summary: MessageSummary) -> bool:
        received = summary.received_at
        if self.unread is not None and summary.unread != self.unread:
            return False
        if self.has_attachments is not None and summary.has_attachments != self.has_attachments:
            return False
        if (self.after or self.before) and received is None:
            return False
        if self.after and received < self.after:
            return False
        if self.before and received >= self.before:
            return False
        if self.sender and self.sender.casefold() not in summary.sender.formatted.casefold():
            return False
        if self.subject and self.subject.casefold() not in summary.subject.casefold():
            return False
        if self.q:
            recipient = summary.first_recipient.formatted if summary.first_recipient else ""
            haystack = f"{summary.subject}\n{summary.sender.formatted}\n{recipient}".casefold()
            return self.q.casefold() in haystack
        return True

    def older_than_window(self, summary: MessageSummary) -> bool:
        return bool(self.after and summary.received_at and summary.received_at < self.after)


class MailService:
    def __init__(self, session: TutaSession, cache: MailCache, settings: Settings, transport: ModuleType = tuta_transport):
        self.session = session
        self.cache = cache
        self.settings = settings
        self.transport = transport
        self._index_inflight: dict[tuple[int, bool], asyncio.Task[MailboxIndexResponse]] = {}

    def _sync(self) -> None:
        self.cache.sync_generation(self.session.generation)

    async def close(self) -> None:
        for task in list(self._index_inflight.values()):
            task.cancel()
        self._index_inflight.clear()
        await self.session.close()

    async def _tree(self, refresh: bool = False) -> tuple[FolderTree, datetime, bool]:
        self._sync()
        if not refresh and (hit := self.cache.get_folders()):
            return hit[0], hit[1], True
        tree = await self.session.run(self.transport.fetch_folders)
        self._sync()
        tree, fetched_at = self.cache.put_folders(tree)
        return tree, fetched_at, False

    async def resolve_folder(self, folder_id: str) -> tuple[Folder, FolderTree]:
        tree, _, _ = await self._tree()
        folder = tree.resolve(folder_id)
        if folder is None:
            raise NotFoundError(f"No folder or label {folder_id!r}.")
        return folder, tree

    def _summarize(self, raw: dict, mgk: bytes, session: Any, tree: FolderTree, folder_id: str | None = None) -> MessageSummary:
        return self.transport.summarize(raw, mgk, session, folder_id=folder_id, labels=tree.label_ids)

    def _remember(self, raw: dict) -> None:
        ref = extract_ref(raw.get("99"))
        if ref:
            self.cache.put_raw_header(ref, raw)

    async def list_folders(self, refresh: bool = False) -> FolderListResponse:
        tree, fetched_at, cached = await self._tree(refresh)
        return FolderListResponse(folders=tree.folders, labels=tree.labels, cached=cached, fetched_at=fetched_at)

    async def list_messages(
        self, folder_id: str, cursor: str | None = None, limit: int = 50, unread_only: bool = False, refresh: bool = False
    ) -> MessagePageResponse:
        _bounded("limit", limit, 1, 100)
        folder, tree = await self.resolve_folder(folder_id)
        key = (folder.entries_list_id, cursor, limit, unread_only)
        if refresh:
            self.cache.invalidate_folder(folder.entries_list_id)
        elif page := self.cache.get_page(key):
            return page.model_copy(update={"cached": True})

        async def op(client, session, mgk):
            budget = UNREAD_SCAN_BUDGET if unread_only else limit
            scan = self.transport.scan_folder(client, session, folder.entries_list_id, cursor, budget)
            found: list[tuple[MessageSummary, dict]] = []
            async for raw in scan:
                if raw is None or (unread_only and raw.get("109") != "1"):
                    continue
                found.append((self._summarize(raw, mgk, session, tree, folder.id), raw))
                if len(found) == limit:
                    break
            return found, scan

        found, scan = await self.session.run(op)
        self._sync()
        for _, raw in found:
            self._remember(raw)
        has_more = not scan.exhausted
        page = MessagePageResponse(
            folder_id=folder.id,
            folder_name=folder.name,
            items=[summary for summary, _ in found],
            next_cursor=scan.cursor if has_more else None,
            has_more=has_more,
            cached=False,
        )
        self.cache.put_page(key, page)
        return page

    async def _header(self, client, session, ref: tuple[str, str], refresh: bool) -> dict:
        self._sync()
        raw = None if refresh else self.cache.get_raw_header(ref)
        return raw if raw is not None else await self.transport.get_single_mail(client, session, *ref)

    async def get_message(
        self,
        message_id: str,
        include_attachments: bool = False,
        allow_remote_images: bool = False,
        max_body_bytes: int | None = None,
        refresh: bool = False,
    ) -> MessageDetail:
        ref = parse_message_id(message_id)
        max_body_bytes = _bounded(
            "max_body_bytes", max_body_bytes or self.settings.default_max_body_bytes, MIN_BODY_BYTES, MAX_BODY_BYTES_LIMIT
        )
        tree, _, _ = await self._tree()
        body_key = (*ref, allow_remote_images, max_body_bytes)

        async def op(client, session, mgk):
            raw = await self._header(client, session, ref, refresh)
            body = None if refresh else self.cache.get_body(body_key)
            if body is None:
                html, to, cc, bcc = await self.transport.fetch_message_content(client, session, raw, mgk)
                body = await asyncio.to_thread(render_body, html, to, cc, bcc, allow_remote_images, max_body_bytes)
            attachments = None
            if include_attachments:
                attachments = None if refresh else self.cache.get_attachments(ref)
                if attachments is None:
                    attachments = await self.transport.fetch_attachment_metadata(client, session, raw, mgk)
            return raw, self._summarize(raw, mgk, session, tree), body, attachments

        raw, summary, body, attachments = await self.session.run(op)
        self._sync()
        self._remember(raw)
        self.cache.put_body(body_key, body)
        if attachments is not None:
            self.cache.put_attachments(ref, attachments)
        return MessageDetail(
            id=summary.id,
            list_id=summary.list_id,
            element_id=summary.element_id,
            subject=summary.subject,
            sender=summary.sender,
            to=body.to,
            cc=body.cc,
            bcc=body.bcc,
            received_at=summary.received_at,
            unread=summary.unread,
            e2e=summary.e2e,
            conversation_id=summary.conversation_id,
            label_ids=summary.label_ids,
            has_attachments=summary.has_attachments,
            attachment_count=summary.attachment_count,
            attachments_loaded=include_attachments,
            attachments=attachments,
            body_text=body.text,
            body_html=body.html,
            has_remote_images=body.has_remote_images,
            body_truncated=body.truncated,
        )

    async def list_attachments(self, message_id: str) -> AttachmentListResponse:
        ref = parse_message_id(message_id)
        self._sync()
        attachments = self.cache.get_attachments(ref)
        if attachments is None:

            async def op(client, session, mgk):
                raw = await self._header(client, session, ref, refresh=False)
                return raw, await self.transport.fetch_attachment_metadata(client, session, raw, mgk)

            raw, attachments = await self.session.run(op)
            self._sync()
            self._remember(raw)
            self.cache.put_attachments(ref, attachments)
        return AttachmentListResponse(message_id=message_id, attachments=attachments)

    async def download_attachment(self, message_id: str, index: int) -> tuple[AttachmentInfo, bytes]:
        ref = parse_message_id(message_id)
        if index < 0:
            raise InvalidInputError("index must not be negative.")
        self._sync()

        async def op(client, session, mgk):
            raw = await self._header(client, session, ref, refresh=False)
            return await self.transport.download_single_attachment(
                client, session, raw, index, mgk, self.settings.max_attachment_bytes
            )

        return await self.session.run(op)

    async def search_messages(
        self,
        folder_id: str,
        filters: SearchFilters,
        cursor: str | None = None,
        limit: int = 20,
        max_scan: int = 200,
    ) -> SearchResponse:
        _bounded("limit", limit, 1, 100)
        _bounded("max_scan", max_scan, 1, 500)
        if filters.after and filters.before and filters.after >= filters.before:
            raise InvalidInputError("after must be earlier than before.")
        folder, tree = await self.resolve_folder(folder_id)

        async def op(client, session, mgk):
            scan = self.transport.scan_folder(client, session, folder.entries_list_id, cursor, max_scan)
            found: list[tuple[MessageSummary, dict]] = []
            passed_window = False
            async for raw in scan:
                if raw is None:
                    continue
                summary = self._summarize(raw, mgk, session, tree, folder.id)
                if filters.older_than_window(summary):
                    passed_window = True
                    break
                if filters.matches(summary):
                    found.append((summary, raw))
                    if len(found) == limit:
                        break
            return found, scan, passed_window

        found, scan, passed_window = await self.session.run(op)
        self._sync()
        for _, raw in found:
            self._remember(raw)
        if len(found) == limit and not passed_window:
            stopped_reason = "limit_reached"
        elif scan.exhausted or passed_window:
            stopped_reason = "end_of_folder"
        else:
            stopped_reason = "scan_budget_reached"
        has_more = not (scan.exhausted or passed_window)
        return SearchResponse(
            folder_id=folder.id,
            folder_name=folder.name,
            items=[summary for summary, _ in found],
            next_cursor=scan.cursor if has_more else None,
            has_more=has_more,
            scanned=scan.scanned,
            stopped_reason=stopped_reason,
        )

    async def get_thread(self, message_id: str, limit: int = 20) -> ThreadResponse:
        ref = parse_message_id(message_id)
        _bounded("limit", limit, 1, 100)
        tree, _, _ = await self._tree()

        async def op(client, session, mgk):
            raw = await self._header(client, session, ref, refresh=False)
            conversation = extract_ref(raw.get("117"))
            refs = await self.transport.fetch_conversation_refs(client, session, conversation[0]) if conversation else []
            mails = await self.transport.load_mails(client, session, [r for r in refs if r != ref])
            mails[ref] = raw
            ordered = sorted(mails.values(), key=lambda m: int(m.get("107") or 0))
            return conversation, ordered, [self._summarize(m, mgk, session, tree) for m in ordered[-limit:]]

        conversation, ordered, shown = await self.session.run(op)
        self._sync()
        for raw in ordered:
            self._remember(raw)
        return ThreadResponse(
            message_id=message_id,
            conversation_id=conversation[0] if conversation else None,
            thread_size=len(ordered),
            older_omitted=len(ordered) - len(shown),
            items=shown,
        )

    def health(self) -> HealthResponse:
        return HealthResponse(status="ok", session_state=self.session.state.value, service="tuta-mail-api", version=__version__)

    async def get_mailbox_index(
        self,
        max_per_folder: int = 500,
        include_trash_spam: bool = False,
        refresh: bool = False,
    ) -> MailboxIndexResponse:
        _bounded("max_per_folder", max_per_folder, 1, 2000)
        key = (max_per_folder, include_trash_spam)
        self._sync()
        if not refresh and (hit := self.cache.get_index(key)):
            return hit.model_copy(update={"cached": True})

        if not refresh and (existing := self._index_inflight.get(key)) is not None and not existing.done():
            result = await asyncio.shield(existing)
            return result.model_copy(update={"cached": True})

        task = asyncio.create_task(self._build_mailbox_index(max_per_folder, include_trash_spam, refresh))
        self._index_inflight[key] = task
        try:
            return await asyncio.shield(task)
        finally:
            if self._index_inflight.get(key) is task:
                self._index_inflight.pop(key, None)

    async def _build_mailbox_index(
        self, max_per_folder: int, include_trash_spam: bool, refresh: bool
    ) -> MailboxIndexResponse:
        tree, fetched_at, _ = await self._tree(refresh=refresh)
        folders = [
            folder
            for folder in tree.folders
            if folder.kind not in _NON_INDEXABLE_KINDS and (include_trash_spam or folder.kind not in _EXCLUDED_INDEX_KINDS)
        ]
        semaphore = asyncio.Semaphore(MAILBOX_INDEX_CONCURRENCY)

        async def op(client, session, mgk):
            async def load_one(folder: Folder):
                async with semaphore:
                    scan = self.transport.scan_folder(client, session, folder.entries_list_id, None, max_per_folder)
                    found: list[tuple[MessageSummary, dict]] = []
                    async for raw in scan:
                        if raw is None:
                            continue
                        found.append((self._summarize(raw, mgk, session, tree, folder.id), raw))
                        if len(found) == max_per_folder:
                            break
                    return folder, found, scan

            return await asyncio.gather(*(load_one(folder) for folder in folders))

        loaded = await self.session.run(op)
        self._sync()
        entries: list[IndexedFolder] = []
        total_messages = 0
        for folder, found, scan in loaded:
            for _, raw in found:
                self._remember(raw)
            summaries = [summary for summary, _ in found]
            total_messages += len(summaries)
            has_more = not scan.exhausted
            next_cursor = scan.cursor if has_more else None
            entries.append(
                IndexedFolder(
                    folder_id=folder.id,
                    folder_name=folder.name,
                    items=summaries,
                    next_cursor=next_cursor,
                    has_more=has_more,
                )
            )
            if len(summaries) <= 50:
                self.cache.put_page(
                    (folder.entries_list_id, None, 50, False),
                    MessagePageResponse(
                        folder_id=folder.id,
                        folder_name=folder.name,
                        items=summaries,
                        next_cursor=next_cursor,
                        has_more=has_more,
                        cached=False,
                    ),
                )

        index = MailboxIndexResponse(
            folders=tree.folders,
            labels=tree.labels,
            entries=entries,
            total_messages=total_messages,
            cached=False,
            fetched_at=fetched_at,
        )
        self.cache.put_index((max_per_folder, include_trash_spam), index)
        return index

    def _cancel_inflight_indexes(self) -> None:
        for task in list(self._index_inflight.values()):
            task.cancel()
        self._index_inflight.clear()

    async def move_message(self, message_id: str, target_folder_id: str) -> MoveMessageResponse:
        ref = parse_message_id(message_id)
        folder, _ = await self.resolve_folder(target_folder_id)
        if folder.is_label:
            raise InvalidInputError("target_folder_id must be a folder, not a label.")

        async def op(client, session, _mgk):
            await self.transport.move_message(client, session, ref, folder.folder_list_id, folder.id)

        await self.session.run(op)
        self._sync()
        self._cancel_inflight_indexes()
        self.cache.invalidate_after_mutation(ref, drop_body=False)
        return MoveMessageResponse(
            message_id=message_id,
            target_folder_id=folder.id,
            target_folder_name=folder.name,
        )

    async def delete_message(
        self, message_id: str, permanent: bool = False, folder_id: str | None = None
    ) -> DeleteMessageResponse:
        ref = parse_message_id(message_id)
        source_folder: tuple[str, str] | None = None
        if permanent:
            if folder_id:
                folder, _ = await self.resolve_folder(folder_id)
                if folder.is_label:
                    raise InvalidInputError("folder_id must be a folder, not a label.")
                source_folder = (folder.folder_list_id, folder.id)
            else:
                tree, _, _ = await self._tree()
                trash = tree.resolve("trash")
                if trash is not None:
                    source_folder = (trash.folder_list_id, trash.id)

        async def op(client, session, _mgk):
            await self.transport.delete_message(client, session, ref, permanent=permanent, source_folder=source_folder)

        await self.session.run(op)
        self._sync()
        self._cancel_inflight_indexes()
        self.cache.invalidate_after_mutation(ref, drop_body=permanent)
        return DeleteMessageResponse(message_id=message_id, action="deleted" if permanent else "trashed")

    async def set_message_unread(self, message_id: str, unread: bool) -> UnreadResponse:
        ref = parse_message_id(message_id)

        async def op(client, session, _mgk):
            await self.transport.set_message_unread(client, session, ref, unread)

        await self.session.run(op)
        self._sync()
        self._cancel_inflight_indexes()
        self.cache.invalidate_after_mutation(ref, drop_body=False)
        return UnreadResponse(message_id=message_id, unread=unread)

    async def create_folder(self, name: str, parent_folder_id: str | None = None) -> CreateFolderResponse:
        cleaned = name.strip()
        if not cleaned or len(cleaned) > 100:
            raise InvalidInputError("Folder name must be between 1 and 100 characters.")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
            raise InvalidInputError("Folder name cannot contain control characters.")
        parent: Folder | None = None
        if parent_folder_id:
            parent, _ = await self.resolve_folder(parent_folder_id)
            if parent.is_label:
                raise InvalidInputError("parent_folder_id must be a folder, not a label.")

        async def op(client, session, mgk):
            return await self.transport.create_folder(client, session, mgk, cleaned, parent_folder=parent)

        folder_list_id, folder_id = await self.session.run(op)
        self._sync()
        self._cancel_inflight_indexes()
        self.cache.folders.clear()
        self.cache.indexes.clear()
        tree, _, _ = await self._tree(refresh=True)
        created = tree.resolve(folder_id) if folder_id else None
        if created is None:
            created = next(
                (f for f in tree.folders if f.name == cleaned and f.parent_id == (parent.id if parent else None)),
                None,
            )
        if created is None:
            created = Folder(
                id=folder_id,
                folder_list_id=folder_list_id,
                entries_list_id="",
                name=cleaned,
                kind=FolderKind.custom,
                parent_id=parent.id if parent else None,
                path=f"{parent.path}/{cleaned}" if parent else cleaned,
                depth=(parent.depth + 1) if parent else 0,
                unread_count=0,
                is_system=False,
                is_label=False,
            )
        return CreateFolderResponse(folder=created)
