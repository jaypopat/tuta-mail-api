import {
  SchemaError,
  type AttachmentBinary,
  type AttachmentListResponse,
  type CreateFolderResponse,
  type DeleteMessageResponse,
  type FolderListResponse,
  type MailboxIndexResponse,
  type MessageDetail,
  type MessagePageResponse,
  type MoveMessageResponse,
  type SearchResponse,
  type ThreadResponse,
  type UnreadResponse,
} from "./schemas.js";

export type MailErrorKind = "account_required" | "unauthorized" | "not_found" | "rate_limited" | "unavailable" | "unknown";

const MESSAGES: Record<MailErrorKind, string> = {
  account_required: "Connect your Tuta Mail API account to open your mailbox.",
  unauthorized: "Could not authorize this mailbox. Check your API bearer token.",
  not_found: "That folder or message no longer exists.",
  rate_limited: "Tuta is rate limiting requests. Try again in a moment.",
  unavailable: "The mail service is unreachable right now.",
  unknown: "Something went wrong loading mail.",
};

export class MailError extends Error {
  readonly kind: MailErrorKind;

  constructor(kind: MailErrorKind, message: string = MESSAGES[kind]) {
    super(message);
    this.kind = kind;
    this.name = "MailError";
  }
}

const TAG_KINDS: Record<string, MailErrorKind> = {
  UiUnauthorized: "unauthorized",
  UiForbidden: "unauthorized",
  Unauthorized: "unauthorized",
  NotFound: "not_found",
  RateLimited: "rate_limited",
  SessionCooldown: "rate_limited",
  UpstreamUnavailable: "unavailable",
  UpstreamClientOutdated: "unavailable",
  UiDeploymentChanged: "unavailable",
  AppQueryFailed: "unavailable",
};

const UI_FAILED_KINDS: Record<string, MailErrorKind> = {
  account_required: "account_required",
  unavailable: "unavailable",
  operation_failed: "unknown",
};

function statusKind(status: number): MailErrorKind | undefined {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 429 || status === 503) return "rate_limited";
  if (status >= 500) return "unavailable";
  return undefined;
}

function kindOf(error: unknown, depth: number): MailErrorKind | undefined {
  if (error instanceof MailError) return error.kind;
  if (error instanceof SchemaError) return "unknown";
  if (error instanceof TypeError) return "unavailable";
  if (typeof error !== "object" || error === null || depth > 3) return undefined;
  const fields = error as { _tag?: unknown; reason?: unknown; status?: unknown; cause?: unknown };
  if (fields._tag === "UiFailed" && typeof fields.reason === "string") return UI_FAILED_KINDS[fields.reason] ?? "unknown";
  if (typeof fields._tag === "string" && fields._tag in TAG_KINDS) return TAG_KINDS[fields._tag];
  if (typeof fields.status === "number") {
    const kind = statusKind(fields.status);
    if (kind) return kind;
  }
  return kindOf(fields.cause, depth + 1);
}

export function classifyError(error: unknown): MailError {
  if (error instanceof MailError) return error;
  return new MailError(kindOf(error, 0) ?? "unknown");
}

type QueryValue = string | number | boolean;

export function buildQueryInput(params: Record<string, QueryValue | undefined>): { query?: Record<string, QueryValue> } {
  const query: Record<string, QueryValue> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query[key] = value;
  }
  return Object.keys(query).length === 0 ? {} : { query };
}

export interface ListMessagesParams {
  folderId: string;
  cursor?: string;
  limit?: number;
  unreadOnly?: boolean;
  refresh?: boolean;
}

export interface SearchParams {
  folderId: string;
  q?: string;
  sender?: string;
  subject?: string;
  unread?: boolean;
  hasAttachments?: boolean;
  after?: string;
  before?: string;
  cursor?: string;
  limit?: number;
  maxScan?: number;
}

export interface GetMessageParams {
  messageId: string;
  includeAttachments?: boolean;
  allowRemoteImages?: boolean;
  maxBodyBytes?: number;
  refresh?: boolean;
}

export interface MailboxIndexParams {
  maxPerFolder?: number;
  includeTrashSpam?: boolean;
  refresh?: boolean;
}

export interface MoveMessageParams {
  messageId: string;
  targetFolderId: string;
}

export interface DeleteMessageParams {
  messageId: string;
  permanent?: boolean;
  folderId?: string;
}

export interface SetUnreadParams {
  messageId: string;
  unread: boolean;
}

export interface CreateFolderParams {
  name: string;
  parentFolderId?: string;
}

export const toolInputs = {
  listFolders: (refresh?: boolean) => buildQueryInput({ refresh }),
  getMailboxIndex: (p: MailboxIndexParams = {}) =>
    buildQueryInput({
      max_per_folder: p.maxPerFolder,
      include_trash_spam: p.includeTrashSpam,
      refresh: p.refresh,
    }),
  listMessages: (p: ListMessagesParams) => ({
    path: { folder_id: p.folderId },
    ...buildQueryInput({ cursor: p.cursor, limit: p.limit, unread_only: p.unreadOnly, refresh: p.refresh }),
  }),
  searchMessages: (p: SearchParams) => ({
    path: { folder_id: p.folderId },
    ...buildQueryInput({
      q: p.q,
      sender: p.sender,
      subject: p.subject,
      unread: p.unread,
      has_attachments: p.hasAttachments,
      after: p.after,
      before: p.before,
      cursor: p.cursor,
      limit: p.limit,
      max_scan: p.maxScan,
    }),
  }),
  getMessage: (p: GetMessageParams) => ({
    path: { message_id: p.messageId },
    ...buildQueryInput({
      include_attachments: p.includeAttachments,
      allow_remote_images: p.allowRemoteImages,
      max_body_bytes: p.maxBodyBytes,
      refresh: p.refresh,
    }),
  }),
  listAttachments: (messageId: string) => ({ path: { message_id: messageId } }),
  downloadAttachment: (messageId: string, index: number) => ({ path: { message_id: messageId, index } }),
  getThread: (messageId: string, limit?: number) => ({
    path: { message_id: messageId },
    ...buildQueryInput({ limit }),
  }),
  moveMessage: (p: MoveMessageParams) => ({
    path: { message_id: p.messageId },
    body: { target_folder_id: p.targetFolderId },
  }),
  deleteMessage: (p: DeleteMessageParams) => ({
    path: { message_id: p.messageId },
    ...buildQueryInput({ permanent: p.permanent, folder_id: p.folderId }),
  }),
  setMessageUnread: (p: SetUnreadParams) => ({
    path: { message_id: p.messageId },
    body: { unread: p.unread },
  }),
  createFolder: (p: CreateFolderParams) => ({
    body: p.parentFolderId ? { name: p.name, parent_folder_id: p.parentFolderId } : { name: p.name },
  }),
};

export interface MailTransport {
  listFolders(refresh?: boolean): Promise<FolderListResponse>;
  getMailboxIndex?(params?: MailboxIndexParams): Promise<MailboxIndexResponse>;
  listMessages(params: ListMessagesParams): Promise<MessagePageResponse>;
  searchMessages(params: SearchParams): Promise<SearchResponse>;
  getMessage(params: GetMessageParams): Promise<MessageDetail>;
  listAttachments(messageId: string): Promise<AttachmentListResponse>;
  downloadAttachment(messageId: string, index: number): Promise<AttachmentBinary>;
  getThread(messageId: string, limit?: number): Promise<ThreadResponse>;
  moveMessage?(params: MoveMessageParams): Promise<MoveMessageResponse>;
  deleteMessage?(params: DeleteMessageParams): Promise<DeleteMessageResponse>;
  setMessageUnread?(params: SetUnreadParams): Promise<UnreadResponse>;
  createFolder?(params: CreateFolderParams): Promise<CreateFolderResponse>;
  dispose(): void;
}
