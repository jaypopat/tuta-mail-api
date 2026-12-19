from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, Field


class FolderKind(StrEnum):
    custom = "custom"
    inbox = "inbox"
    sent = "sent"
    trash = "trash"
    archive = "archive"
    spam = "spam"
    drafts = "drafts"
    all = "all"
    label = "label"
    imported = "imported"
    scheduled = "scheduled"


SYSTEM_KINDS = (
    FolderKind.inbox,
    FolderKind.sent,
    FolderKind.drafts,
    FolderKind.archive,
    FolderKind.spam,
    FolderKind.trash,
)


class Folder(BaseModel):
    id: str
    folder_list_id: str
    entries_list_id: str
    name: str
    kind: FolderKind
    parent_id: str | None
    path: str
    depth: int
    unread_count: int | None
    is_system: bool
    is_label: bool


class FolderListResponse(BaseModel):
    folders: list[Folder]
    labels: list[Folder]
    cached: bool
    fetched_at: datetime


class Address(BaseModel):
    name: str
    address: str
    formatted: str


class MessageSummary(BaseModel):
    id: str
    list_id: str
    element_id: str
    folder_id: str | None
    subject: str
    sender: Address
    first_recipient: Address | None
    received_at: datetime | None
    unread: bool
    has_attachments: bool
    attachment_count: int
    e2e: bool
    recipient_count: int
    conversation_id: str | None
    label_ids: list[str]


class MessagePageResponse(BaseModel):
    folder_id: str
    folder_name: str
    items: list[MessageSummary]
    next_cursor: str | None
    has_more: bool
    cached: bool


class AttachmentInfo(BaseModel):
    index: int
    name: str
    mime_type: str
    size: int | None
    cid: str | None
    is_inline: bool
    error: str | None = None


class MessageDetail(BaseModel):
    id: str
    list_id: str
    element_id: str
    subject: str
    sender: Address
    to: list[Address]
    cc: list[Address]
    bcc: list[Address]
    received_at: datetime | None
    unread: bool
    e2e: bool
    conversation_id: str | None
    label_ids: list[str]
    has_attachments: bool
    attachment_count: int
    attachments_loaded: bool
    attachments: list[AttachmentInfo] | None
    body_text: str
    body_html: str
    has_remote_images: bool
    body_truncated: bool


class AttachmentListResponse(BaseModel):
    message_id: str
    attachments: list[AttachmentInfo]


class SearchResponse(BaseModel):
    folder_id: str
    folder_name: str
    items: list[MessageSummary]
    next_cursor: str | None
    has_more: bool
    scanned: int
    stopped_reason: Literal["limit_reached", "end_of_folder", "scan_budget_reached"]


class ThreadResponse(BaseModel):
    message_id: str
    conversation_id: str | None
    thread_size: int
    older_omitted: int
    items: list[MessageSummary]


class IndexedFolder(BaseModel):
    folder_id: str
    folder_name: str
    items: list[MessageSummary]
    next_cursor: str | None
    has_more: bool


class MailboxIndexResponse(BaseModel):
    folders: list[Folder]
    labels: list[Folder]
    entries: list[IndexedFolder]
    total_messages: int
    cached: bool
    fetched_at: datetime


class MoveMessageRequest(BaseModel):
    target_folder_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")


class MoveMessageResponse(BaseModel):
    message_id: str
    target_folder_id: str
    target_folder_name: str
    moved: Literal[True] = True


class DeleteMessageResponse(BaseModel):
    message_id: str
    action: Literal["trashed", "deleted"]


class UnreadRequest(BaseModel):
    unread: bool


class UnreadResponse(BaseModel):
    message_id: str
    unread: bool


class CreateFolderRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    parent_folder_id: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")


class CreateFolderResponse(BaseModel):
    folder: Folder


class HealthResponse(BaseModel):
    status: Literal["ok"]
    session_state: Literal["idle", "connected", "cooldown"]
    service: str
    version: str


@dataclass(frozen=True)
class FolderTree:
    folders: list[Folder]
    labels: list[Folder]
    label_ids: frozenset[str] = field(init=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "label_ids", frozenset(label.id for label in self.labels))

    def resolve(self, key: str) -> Folder | None:
        for folder in (*self.folders, *self.labels):
            if key in (folder.id, folder.entries_list_id):
                return folder
        if key in SYSTEM_KINDS:
            return next((f for f in self.folders if f.kind == key), None)
        return None


@dataclass(frozen=True)
class RenderedBody:
    html: str
    text: str
    to: list[Address]
    cc: list[Address]
    bcc: list[Address]
    has_remote_images: bool
    truncated: bool
