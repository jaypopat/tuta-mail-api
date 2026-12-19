export type FolderKind =
  | "custom"
  | "inbox"
  | "sent"
  | "trash"
  | "archive"
  | "spam"
  | "drafts"
  | "all"
  | "label"
  | "imported"
  | "scheduled";

export interface Folder {
  id: string;
  folder_list_id: string;
  entries_list_id: string;
  name: string;
  kind: FolderKind;
  parent_id: string | null;
  path: string;
  depth: number;
  unread_count: number | null;
  is_system: boolean;
  is_label: boolean;
}

export interface FolderListResponse {
  folders: Folder[];
  labels: Folder[];
  cached: boolean;
  fetched_at: string;
}

export interface Address {
  name: string;
  address: string;
  formatted: string;
}

export interface MessageSummary {
  id: string;
  list_id: string;
  element_id: string;
  folder_id: string | null;
  subject: string;
  sender: Address;
  first_recipient: Address | null;
  received_at: string | null;
  unread: boolean;
  has_attachments: boolean;
  attachment_count: number;
  e2e: boolean;
  recipient_count: number;
  conversation_id: string | null;
  label_ids: string[];
}

export interface MessagePageResponse {
  folder_id: string;
  folder_name: string;
  items: MessageSummary[];
  next_cursor: string | null;
  has_more: boolean;
  cached: boolean;
}

export interface AttachmentInfo {
  index: number;
  name: string;
  mime_type: string;
  size: number | null;
  cid: string | null;
  is_inline: boolean;
  error: string | null;
}

export interface MessageDetail {
  id: string;
  list_id: string;
  element_id: string;
  subject: string;
  sender: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  received_at: string | null;
  unread: boolean;
  e2e: boolean;
  conversation_id: string | null;
  label_ids: string[];
  has_attachments: boolean;
  attachment_count: number;
  attachments_loaded: boolean;
  attachments: AttachmentInfo[] | null;
  body_text: string;
  body_html: string;
  has_remote_images: boolean;
  body_truncated: boolean;
}

export interface AttachmentListResponse {
  message_id: string;
  attachments: AttachmentInfo[];
}

export interface AttachmentBinary {
  base64: string;
  contentType: string;
}

export type SearchStopReason = "limit_reached" | "end_of_folder" | "scan_budget_reached";

export interface SearchResponse {
  folder_id: string;
  folder_name: string;
  items: MessageSummary[];
  next_cursor: string | null;
  has_more: boolean;
  scanned: number;
  stopped_reason: SearchStopReason;
}

export interface ThreadResponse {
  message_id: string;
  conversation_id: string | null;
  thread_size: number;
  older_omitted: number;
  items: MessageSummary[];
}

export interface IndexedFolder {
  folder_id: string;
  folder_name: string;
  items: MessageSummary[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface MailboxIndexResponse {
  folders: Folder[];
  labels: Folder[];
  entries: IndexedFolder[];
  total_messages: number;
  cached: boolean;
  fetched_at: string;
}

export interface MoveMessageResponse {
  message_id: string;
  target_folder_id: string;
  target_folder_name: string;
  moved: boolean;
}

export interface DeleteMessageResponse {
  message_id: string;
  action: "trashed" | "deleted";
}

export interface UnreadResponse {
  message_id: string;
  unread: boolean;
}

export interface CreateFolderResponse {
  folder: Folder;
}

export class SchemaError extends Error {
  readonly path: string;

  constructor(path: string, expected: string) {
    super(`Unexpected mail response: ${path} should be ${expected}`);
    this.path = path;
    this.name = "SchemaError";
  }
}

type Fields = Record<string, unknown>;

const FOLDER_KINDS: readonly FolderKind[] = [
  "custom",
  "inbox",
  "sent",
  "trash",
  "archive",
  "spam",
  "drafts",
  "all",
  "label",
  "imported",
  "scheduled",
];
const STOP_REASONS: readonly SearchStopReason[] = ["limit_reached", "end_of_folder", "scan_budget_reached"];

function record(value: unknown, path: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SchemaError(path, "an object");
  return value as Fields;
}

function str(o: Fields, key: string, path: string): string {
  const value = o[key];
  if (typeof value !== "string") throw new SchemaError(`${path}.${key}`, "a string");
  return value;
}

function nullableStr(o: Fields, key: string, path: string): string | null {
  return o[key] === null || o[key] === undefined ? null : str(o, key, path);
}

function int(o: Fields, key: string, path: string): number {
  const value = o[key];
  if (typeof value !== "number" || !Number.isInteger(value)) throw new SchemaError(`${path}.${key}`, "an integer");
  return value;
}

function nullableInt(o: Fields, key: string, path: string): number | null {
  return o[key] === null || o[key] === undefined ? null : int(o, key, path);
}

function bool(o: Fields, key: string, path: string): boolean {
  const value = o[key];
  if (typeof value !== "boolean") throw new SchemaError(`${path}.${key}`, "a boolean");
  return value;
}

function list<T>(o: Fields, key: string, path: string, item: (value: unknown, path: string) => T): T[] {
  const value = o[key];
  if (!Array.isArray(value)) throw new SchemaError(`${path}.${key}`, "an array");
  return value.map((entry, i) => item(entry, `${path}.${key}[${i}]`));
}

function oneOf<T extends string>(o: Fields, key: string, path: string, allowed: readonly T[]): T {
  const value = str(o, key, path);
  if (!(allowed as readonly string[]).includes(value)) throw new SchemaError(`${path}.${key}`, allowed.join(" | "));
  return value as T;
}

function stringItem(value: unknown, path: string): string {
  if (typeof value !== "string") throw new SchemaError(path, "a string");
  return value;
}

function parseFolder(value: unknown, path: string): Folder {
  const o = record(value, path);
  return {
    id: str(o, "id", path),
    folder_list_id: str(o, "folder_list_id", path),
    entries_list_id: str(o, "entries_list_id", path),
    name: str(o, "name", path),
    kind: oneOf(o, "kind", path, FOLDER_KINDS),
    parent_id: nullableStr(o, "parent_id", path),
    path: str(o, "path", path),
    depth: int(o, "depth", path),
    unread_count: nullableInt(o, "unread_count", path),
    is_system: bool(o, "is_system", path),
    is_label: bool(o, "is_label", path),
  };
}

function parseAddress(value: unknown, path: string): Address {
  const o = record(value, path);
  return { name: str(o, "name", path), address: str(o, "address", path), formatted: str(o, "formatted", path) };
}

function parseSummary(value: unknown, path: string): MessageSummary {
  const o = record(value, path);
  return {
    id: str(o, "id", path),
    list_id: str(o, "list_id", path),
    element_id: str(o, "element_id", path),
    folder_id: nullableStr(o, "folder_id", path),
    subject: str(o, "subject", path),
    sender: parseAddress(o.sender, `${path}.sender`),
    first_recipient: o.first_recipient == null ? null : parseAddress(o.first_recipient, `${path}.first_recipient`),
    received_at: nullableStr(o, "received_at", path),
    unread: bool(o, "unread", path),
    has_attachments: bool(o, "has_attachments", path),
    attachment_count: int(o, "attachment_count", path),
    e2e: bool(o, "e2e", path),
    recipient_count: int(o, "recipient_count", path),
    conversation_id: nullableStr(o, "conversation_id", path),
    label_ids: list(o, "label_ids", path, stringItem),
  };
}

function parseAttachment(value: unknown, path: string): AttachmentInfo {
  const o = record(value, path);
  return {
    index: int(o, "index", path),
    name: str(o, "name", path),
    mime_type: str(o, "mime_type", path),
    size: nullableInt(o, "size", path),
    cid: nullableStr(o, "cid", path),
    is_inline: bool(o, "is_inline", path),
    error: nullableStr(o, "error", path),
  };
}

export function parseFolderList(value: unknown): FolderListResponse {
  const o = record(value, "folders");
  return {
    folders: list(o, "folders", "folders", parseFolder),
    labels: list(o, "labels", "folders", parseFolder),
    cached: bool(o, "cached", "folders"),
    fetched_at: str(o, "fetched_at", "folders"),
  };
}

export function parseMessagePage(value: unknown): MessagePageResponse {
  const path = "page";
  const o = record(value, path);
  return {
    folder_id: str(o, "folder_id", path),
    folder_name: str(o, "folder_name", path),
    items: list(o, "items", path, parseSummary),
    next_cursor: nullableStr(o, "next_cursor", path),
    has_more: bool(o, "has_more", path),
    cached: bool(o, "cached", path),
  };
}

export function parseSearchResponse(value: unknown): SearchResponse {
  const path = "search";
  const o = record(value, path);
  return {
    folder_id: str(o, "folder_id", path),
    folder_name: str(o, "folder_name", path),
    items: list(o, "items", path, parseSummary),
    next_cursor: nullableStr(o, "next_cursor", path),
    has_more: bool(o, "has_more", path),
    scanned: int(o, "scanned", path),
    stopped_reason: oneOf(o, "stopped_reason", path, STOP_REASONS),
  };
}

export function parseMessageDetail(value: unknown): MessageDetail {
  const path = "message";
  const o = record(value, path);
  return {
    id: str(o, "id", path),
    list_id: str(o, "list_id", path),
    element_id: str(o, "element_id", path),
    subject: str(o, "subject", path),
    sender: parseAddress(o.sender, `${path}.sender`),
    to: list(o, "to", path, parseAddress),
    cc: list(o, "cc", path, parseAddress),
    bcc: list(o, "bcc", path, parseAddress),
    received_at: nullableStr(o, "received_at", path),
    unread: bool(o, "unread", path),
    e2e: bool(o, "e2e", path),
    conversation_id: nullableStr(o, "conversation_id", path),
    label_ids: list(o, "label_ids", path, stringItem),
    has_attachments: bool(o, "has_attachments", path),
    attachment_count: int(o, "attachment_count", path),
    attachments_loaded: bool(o, "attachments_loaded", path),
    attachments: o.attachments == null ? null : list(o, "attachments", path, parseAttachment),
    body_text: str(o, "body_text", path),
    body_html: str(o, "body_html", path),
    has_remote_images: bool(o, "has_remote_images", path),
    body_truncated: bool(o, "body_truncated", path),
  };
}

export function parseAttachmentList(value: unknown): AttachmentListResponse {
  const path = "attachments";
  const o = record(value, path);
  return { message_id: str(o, "message_id", path), attachments: list(o, "attachments", path, parseAttachment) };
}

export function parseAttachmentBinary(value: unknown): AttachmentBinary {
  const path = "attachment";
  const o = record(value, path);
  return { base64: str(o, "base64", path), contentType: str(o, "contentType", path) };
}

export function parseThreadResponse(value: unknown): ThreadResponse {
  const path = "thread";
  const o = record(value, path);
  return {
    message_id: str(o, "message_id", path),
    conversation_id: nullableStr(o, "conversation_id", path),
    thread_size: int(o, "thread_size", path),
    older_omitted: int(o, "older_omitted", path),
    items: list(o, "items", path, parseSummary),
  };
}

function parseIndexedFolder(value: unknown, path: string): IndexedFolder {
  const o = record(value, path);
  return {
    folder_id: str(o, "folder_id", path),
    folder_name: str(o, "folder_name", path),
    items: list(o, "items", path, parseSummary),
    next_cursor: nullableStr(o, "next_cursor", path),
    has_more: bool(o, "has_more", path),
  };
}

export function parseMailboxIndex(value: unknown): MailboxIndexResponse {
  const path = "index";
  const o = record(value, path);
  return {
    folders: list(o, "folders", path, parseFolder),
    labels: list(o, "labels", path, parseFolder),
    entries: list(o, "entries", path, parseIndexedFolder),
    total_messages: int(o, "total_messages", path),
    cached: bool(o, "cached", path),
    fetched_at: str(o, "fetched_at", path),
  };
}

export function parseMoveMessage(value: unknown): MoveMessageResponse {
  const path = "move";
  const o = record(value, path);
  return {
    message_id: str(o, "message_id", path),
    target_folder_id: str(o, "target_folder_id", path),
    target_folder_name: str(o, "target_folder_name", path),
    moved: bool(o, "moved", path),
  };
}

export function parseDeleteMessage(value: unknown): DeleteMessageResponse {
  const path = "delete";
  const o = record(value, path);
  return {
    message_id: str(o, "message_id", path),
    action: oneOf(o, "action", path, ["trashed", "deleted"] as const),
  };
}

export function parseUnreadResponse(value: unknown): UnreadResponse {
  const path = "unread";
  const o = record(value, path);
  return {
    message_id: str(o, "message_id", path),
    unread: bool(o, "unread", path),
  };
}

export function parseCreateFolder(value: unknown): CreateFolderResponse {
  const path = "createFolder";
  const o = record(value, path);
  return { folder: parseFolder(o.folder, `${path}.folder`) };
}
