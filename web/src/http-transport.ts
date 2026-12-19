import {
  parseAttachmentList,
  parseCreateFolder,
  parseDeleteMessage,
  parseFolderList,
  parseMailboxIndex,
  parseMessageDetail,
  parseMessagePage,
  parseMoveMessage,
  parseSearchResponse,
  parseThreadResponse,
  parseUnreadResponse,
  type AttachmentBinary,
} from "../../executor-app/ui/schemas.js";
import {
  classifyError,
  MailError,
  type CreateFolderParams,
  type DeleteMessageParams,
  type GetMessageParams,
  type ListMessagesParams,
  type MailboxIndexParams,
  type MailTransport,
  type MoveMessageParams,
  type SearchParams,
  type SetUnreadParams,
} from "../../executor-app/ui/transport-contract.js";

export interface HttpTransportOptions {
  baseUrl?: string;
  token: string;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
}

type QueryRecord = Record<string, string | number | boolean | undefined>;

function buildUrl(baseUrl: string, path: string, query?: QueryRecord): string {
  const cleanBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const params = new URLSearchParams();
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return `${cleanBase}${path}${qs ? `?${qs}` : ""}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function parseError(response: Response): Promise<MailError> {
  try {
    const payload = (await response.json()) as { _tag?: unknown; message?: unknown };
    if (payload && typeof payload === "object" && typeof payload._tag === "string") {
      return classifyError({ _tag: payload._tag, status: response.status });
    }
  } catch {
    // Fall back to status-based classification when body is not JSON.
  }
  return classifyError({ status: response.status });
}

export function createHttpTransport(options: HttpTransportOptions): MailTransport {
  const baseUrl = options.baseUrl ?? "";
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const controller = new AbortController();

  async function request(path: string, init: { method?: string; query?: QueryRecord; body?: unknown; accept?: string } = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${options.token}`,
      Accept: init.accept ?? "application/json",
    };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(init.body);
    }
    let response: Response;
    try {
      response = await fetchImpl(buildUrl(baseUrl, path, init.query), {
        method: init.method ?? "GET",
        headers,
        body: serializedBody,
        signal: controller.signal,
      });
    } catch (error) {
      throw classifyError(error);
    }
    if (!response.ok) {
      const classified = await parseError(response);
      if (classified.kind === "unauthorized") options.onUnauthorized?.();
      throw classified;
    }
    return response;
  }

  async function callJson<T>(
    path: string,
    parse: (value: unknown) => T,
    init: { method?: string; query?: QueryRecord; body?: unknown } = {},
  ): Promise<T> {
    const response = await request(path, init);
    try {
      return parse(await response.json());
    } catch (error) {
      throw classifyError(error);
    }
  }

  return {
    listFolders: (refresh) => callJson("/v1/folders", parseFolderList, { query: { refresh } }),
    getMailboxIndex: (p: MailboxIndexParams = {}) =>
      callJson("/v1/index", parseMailboxIndex, {
        query: {
          max_per_folder: p.maxPerFolder,
          include_trash_spam: p.includeTrashSpam,
          refresh: p.refresh,
        },
      }),
    listMessages: (p: ListMessagesParams) =>
      callJson(`/v1/folders/${encodeURIComponent(p.folderId)}/messages`, parseMessagePage, {
        query: { cursor: p.cursor, limit: p.limit, unread_only: p.unreadOnly, refresh: p.refresh },
      }),
    searchMessages: (p: SearchParams) =>
      callJson(`/v1/folders/${encodeURIComponent(p.folderId)}/search`, parseSearchResponse, {
        query: {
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
        },
      }),
    getMessage: (p: GetMessageParams) =>
      callJson(`/v1/messages/${encodeURIComponent(p.messageId)}`, parseMessageDetail, {
        query: {
          include_attachments: p.includeAttachments,
          allow_remote_images: p.allowRemoteImages,
          max_body_bytes: p.maxBodyBytes,
          refresh: p.refresh,
        },
      }),
    listAttachments: (messageId) =>
      callJson(`/v1/messages/${encodeURIComponent(messageId)}/attachments`, parseAttachmentList),
    downloadAttachment: async (messageId, index): Promise<AttachmentBinary> => {
      const response = await request(
        `/v1/messages/${encodeURIComponent(messageId)}/attachments/${index}`,
        { accept: "application/octet-stream" },
      );
      const buffer = await response.arrayBuffer();
      const contentType = response.headers.get("X-Attachment-Mime-Type") || response.headers.get("Content-Type") || "application/octet-stream";
      return {
        base64: bytesToBase64(new Uint8Array(buffer)),
        contentType,
      };
    },
    getThread: (messageId, limit) =>
      callJson(`/v1/messages/${encodeURIComponent(messageId)}/thread`, parseThreadResponse, { query: { limit } }),
    moveMessage: (p: MoveMessageParams) =>
      callJson(`/v1/messages/${encodeURIComponent(p.messageId)}/move`, parseMoveMessage, {
        method: "POST",
        body: { target_folder_id: p.targetFolderId },
      }),
    deleteMessage: (p: DeleteMessageParams) =>
      callJson(`/v1/messages/${encodeURIComponent(p.messageId)}`, parseDeleteMessage, {
        method: "DELETE",
        query: { permanent: p.permanent, folder_id: p.folderId },
      }),
    setMessageUnread: (p: SetUnreadParams) =>
      callJson(`/v1/messages/${encodeURIComponent(p.messageId)}/unread`, parseUnreadResponse, {
        method: "POST",
        body: { unread: p.unread },
      }),
    createFolder: (p: CreateFolderParams) =>
      callJson("/v1/folders", parseCreateFolder, {
        method: "POST",
        body: p.parentFolderId ? { name: p.name, parent_folder_id: p.parentFolderId } : { name: p.name },
      }),
    dispose: () => controller.abort(),
  };
}
