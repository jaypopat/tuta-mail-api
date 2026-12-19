import time
from collections import OrderedDict
from collections.abc import Callable, Hashable
from datetime import UTC, datetime
from typing import Any, Generic, TypeVar

from .config import Settings
from .models import AttachmentInfo, FolderTree, MailboxIndexResponse, MessagePageResponse, RenderedBody

K = TypeVar("K", bound=Hashable)
V = TypeVar("V")

PageKey = tuple[str, str | None, int, bool]
MailRef = tuple[str, str]
BodyKey = tuple[str, str, bool, int]
IndexKey = tuple[int, bool]


class _Bucket(Generic[K, V]):
    def __init__(self, max_items: int, ttl: float | None, clock: Callable[[], float]):
        self._items: OrderedDict[K, tuple[float, V]] = OrderedDict()
        self._max_items = max_items
        self._ttl = ttl
        self._clock = clock

    def get(self, key: K) -> V | None:
        item = self._items.get(key)
        if item is None:
            return None
        stored_at, value = item
        if self._ttl is not None and self._clock() - stored_at >= self._ttl:
            del self._items[key]
            return None
        self._items.move_to_end(key)
        return value

    def put(self, key: K, value: V) -> None:
        self._items[key] = (self._clock(), value)
        self._items.move_to_end(key)
        while len(self._items) > self._max_items:
            self._items.popitem(last=False)

    def discard_where(self, predicate: Callable[[K], bool]) -> None:
        for key in [k for k in self._items if predicate(k)]:
            del self._items[key]

    def clear(self) -> None:
        self._items.clear()

    def __len__(self) -> int:
        return len(self._items)


class MailCache:
    def __init__(self, settings: Settings, clock: Callable[[], float] = time.monotonic):
        self.generation: int | None = None
        self.folders: _Bucket[None, tuple[FolderTree, datetime]] = _Bucket(1, settings.folder_cache_ttl, clock)
        self.pages: _Bucket[PageKey, MessagePageResponse] = _Bucket(settings.max_cached_pages, settings.page_cache_ttl, clock)
        self.raw_headers: _Bucket[MailRef, dict[str, Any]] = _Bucket(settings.max_cached_headers, settings.header_cache_ttl, clock)
        self.bodies: _Bucket[BodyKey, RenderedBody] = _Bucket(settings.max_cached_bodies, None, clock)
        self.attachments: _Bucket[MailRef, list[AttachmentInfo]] = _Bucket(settings.max_cached_attachments, None, clock)
        self.indexes: _Bucket[IndexKey, MailboxIndexResponse] = _Bucket(4, settings.index_cache_ttl, clock)

    def _buckets(self) -> tuple[_Bucket, ...]:
        return (self.folders, self.pages, self.raw_headers, self.bodies, self.attachments, self.indexes)

    def sync_generation(self, generation: int) -> None:
        if generation != self.generation:
            self.clear()
            self.generation = generation

    def clear(self) -> None:
        for bucket in self._buckets():
            bucket.clear()

    def invalidate_folder(self, entries_list_id: str) -> None:
        self.pages.discard_where(lambda key: key[0] == entries_list_id)

    def get_folders(self) -> tuple[FolderTree, datetime] | None:
        return self.folders.get(None)

    def put_folders(self, tree: FolderTree) -> tuple[FolderTree, datetime]:
        entry = (tree, datetime.now(UTC))
        self.folders.put(None, entry)
        return entry

    def get_page(self, key: PageKey) -> MessagePageResponse | None:
        return self.pages.get(key)

    def put_page(self, key: PageKey, page: MessagePageResponse) -> None:
        self.pages.put(key, page)

    def get_raw_header(self, ref: MailRef) -> dict[str, Any] | None:
        return self.raw_headers.get(ref)

    def put_raw_header(self, ref: MailRef, raw: dict[str, Any]) -> None:
        self.raw_headers.put(ref, raw)

    def get_body(self, key: BodyKey) -> RenderedBody | None:
        return self.bodies.get(key)

    def put_body(self, key: BodyKey, body: RenderedBody) -> None:
        self.bodies.put(key, body)

    def get_attachments(self, ref: MailRef) -> list[AttachmentInfo] | None:
        return self.attachments.get(ref)

    def put_attachments(self, ref: MailRef, attachments: list[AttachmentInfo]) -> None:
        self.attachments.put(ref, attachments)

    def get_index(self, key: IndexKey) -> MailboxIndexResponse | None:
        return self.indexes.get(key)

    def put_index(self, key: IndexKey, index: MailboxIndexResponse) -> None:
        self.indexes.put(key, index)

    def invalidate_after_mutation(self, ref: MailRef, drop_body: bool = False) -> None:
        self.folders.clear()
        self.pages.clear()
        self.indexes.clear()
        self.raw_headers.discard_where(lambda key: key == ref)
        if drop_body:
            self.bodies.discard_where(lambda key: (key[0], key[1]) == ref)
            self.attachments.discard_where(lambda key: key == ref)
