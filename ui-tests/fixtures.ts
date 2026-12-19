import type {
  AttachmentBinary,
  AttachmentInfo,
  AttachmentListResponse,
  CreateFolderResponse,
  DeleteMessageResponse,
  Folder,
  FolderListResponse,
  MailboxIndexResponse,
  MessageDetail,
  MessagePageResponse,
  MessageSummary,
  MoveMessageResponse,
  SearchResponse,
  ThreadResponse,
  UnreadResponse,
} from "../executor-app/ui/schemas.js";
import type {
  CreateFolderParams,
  DeleteMessageParams,
  GetMessageParams,
  ListMessagesParams,
  MailboxIndexParams,
  MailTransport,
  MoveMessageParams,
  SearchParams,
  SetUnreadParams,
} from "../executor-app/ui/transport.js";

export function folder(id: string, name: string, overrides: Partial<Folder> = {}): Folder {
  return {
    id,
    folder_list_id: "fl",
    entries_list_id: `entries-${id}`,
    name,
    kind: "custom",
    parent_id: null,
    path: name,
    depth: 0,
    unread_count: 0,
    is_system: false,
    is_label: false,
    ...overrides,
  };
}

export const inbox = folder("inbox1", "Inbox", { kind: "inbox", is_system: true });
export const sent = folder("sent1", "Sent", { kind: "sent", is_system: true });

export function summary(id: string, overrides: Partial<MessageSummary> = {}): MessageSummary {
  return {
    id,
    list_id: id.split(":")[0] ?? "L",
    element_id: id.split(":")[1] ?? id,
    folder_id: null,
    subject: `Subject ${id}`,
    sender: { name: `Sender ${id}`, address: `${id.replace(":", "-")}@example.com`, formatted: `Sender ${id}` },
    first_recipient: { name: "Me", address: "me@example.com", formatted: "Me <me@example.com>" },
    received_at: "2026-12-18T09:30:00Z",
    unread: false,
    has_attachments: false,
    attachment_count: 0,
    e2e: false,
    recipient_count: 1,
    conversation_id: null,
    label_ids: [],
    ...overrides,
  };
}

export function detailFrom(s: MessageSummary, overrides: Partial<MessageDetail> = {}): MessageDetail {
  return {
    id: s.id,
    list_id: s.list_id,
    element_id: s.element_id,
    subject: s.subject,
    sender: s.sender,
    to: [{ name: "Me", address: "me@example.com", formatted: "Me <me@example.com>" }],
    cc: [],
    bcc: [],
    received_at: s.received_at,
    unread: s.unread,
    e2e: s.e2e,
    conversation_id: s.conversation_id,
    label_ids: s.label_ids,
    has_attachments: s.has_attachments,
    attachment_count: s.attachment_count,
    attachments_loaded: false,
    attachments: null,
    body_text: `Plain body of ${s.id}`,
    body_html: `<p>HTML body of ${s.id}</p>`,
    has_remote_images: false,
    body_truncated: false,
    ...overrides,
  };
}

interface Deferred {
  promise: Promise<void>;
  release: () => void;
}

function deferred(): Deferred {
  let release = () => undefined as void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

type Method = Exclude<keyof MailTransport, "dispose">;

interface Hold {
  method: Method;
  match: (args: unknown[]) => boolean;
  gate: Deferred;
}

export interface Call {
  method: Method;
  args: unknown[];
}

export class FakeTransport implements MailTransport {
  calls: Call[] = [];
  folders: Folder[] = [];
  labels: Folder[] = [];
  messages = new Map<string, MessageSummary[]>();
  details = new Map<string, MessageDetail>();
  remoteDetails = new Map<string, MessageDetail>();
  attachments = new Map<string, AttachmentInfo[]>();
  binaries = new Map<string, AttachmentBinary>();
  threads = new Map<string, ThreadResponse>();
  failures = new Map<Method, unknown>();
  pageSize = 50;
  searchBatch = 2;
  private holds: Hold[] = [];
  getMailboxIndex?: (params?: MailboxIndexParams) => Promise<MailboxIndexResponse>;

  enableIndex(): this {
    this.getMailboxIndex = async (params?: MailboxIndexParams): Promise<MailboxIndexResponse> => {
      await this.record("getMailboxIndex", [params]);
      const entries = this.folders.map((f) => {
        const items = this.messages.get(f.id) ?? [];
        return { folder_id: f.id, folder_name: f.name, items, next_cursor: null, has_more: false };
      });
      const total_messages = entries.reduce((sum, entry) => sum + entry.items.length, 0);
      return {
        folders: [...this.folders],
        labels: [...this.labels],
        entries,
        total_messages,
        cached: false,
        fetched_at: "2026-12-19T15:00:00Z",
      };
    };
    return this;
  }

  addFolder(f: Folder, items: MessageSummary[] = []): this {
    this.folders.push(f);
    this.messages.set(f.id, items);
    for (const item of items) if (!this.details.has(item.id)) this.details.set(item.id, detailFrom(item));
    return this;
  }

  hold(method: Method, match: (args: unknown[]) => boolean = () => true): () => void {
    const gate = deferred();
    this.holds.push({ method, match, gate });
    return gate.release;
  }

  count(method: Method, match: (args: unknown[]) => boolean = () => true): number {
    return this.calls.filter((call) => call.method === method && match(call.args)).length;
  }

  private async record(method: Method, args: unknown[]): Promise<void> {
    this.calls.push({ method, args });
    const index = this.holds.findIndex((hold) => hold.method === method && hold.match(args));
    if (index >= 0) {
      const [hold] = this.holds.splice(index, 1);
      await hold?.gate.promise;
    }
    const failure = this.failures.get(method);
    if (failure !== undefined) throw failure;
  }

  async listFolders(refresh?: boolean): Promise<FolderListResponse> {
    await this.record("listFolders", [refresh]);
    return { folders: [...this.folders], labels: [...this.labels], cached: false, fetched_at: "2026-12-19T10:00:00Z" };
  }

  async listMessages(params: ListMessagesParams): Promise<MessagePageResponse> {
    await this.record("listMessages", [params]);
    const all = (this.messages.get(params.folderId) ?? []).filter((m) => !params.unreadOnly || m.unread);
    const start = params.cursor ? Number(params.cursor) : 0;
    const end = start + (params.limit ?? this.pageSize);
    const items = all.slice(start, Math.min(end, start + this.pageSize));
    const next = start + items.length;
    const name = this.folders.find((f) => f.id === params.folderId)?.name ?? params.folderId;
    return {
      folder_id: params.folderId,
      folder_name: name,
      items,
      next_cursor: next < all.length ? String(next) : null,
      has_more: next < all.length,
      cached: false,
    };
  }

  async searchMessages(params: SearchParams): Promise<SearchResponse> {
    await this.record("searchMessages", [params]);
    const all = this.messages.get(params.folderId) ?? [];
    const start = params.cursor ? Number(params.cursor) : 0;
    const scannedItems = all.slice(start, start + this.searchBatch);
    const q = params.q?.toLowerCase();
    const items = scannedItems.filter(
      (m) =>
        (!q || m.subject.toLowerCase().includes(q) || m.sender.name.toLowerCase().includes(q)) &&
        (!params.unread || m.unread) &&
        (!params.hasAttachments || m.has_attachments),
    );
    const next = start + scannedItems.length;
    const more = next < all.length;
    return {
      folder_id: params.folderId,
      folder_name: params.folderId,
      items,
      next_cursor: more ? String(next) : null,
      has_more: more,
      scanned: scannedItems.length,
      stopped_reason: more ? "scan_budget_reached" : "end_of_folder",
    };
  }

  async getMessage(params: GetMessageParams): Promise<MessageDetail> {
    await this.record("getMessage", [params]);
    const detail = (params.allowRemoteImages ? this.remoteDetails.get(params.messageId) : undefined) ?? this.details.get(params.messageId);
    if (!detail) throw new Error(`no detail for ${params.messageId}`);
    return detail;
  }

  async listAttachments(messageId: string): Promise<AttachmentListResponse> {
    await this.record("listAttachments", [messageId]);
    return { message_id: messageId, attachments: this.attachments.get(messageId) ?? [] };
  }

  async downloadAttachment(messageId: string, index: number): Promise<AttachmentBinary> {
    await this.record("downloadAttachment", [messageId, index]);
    const binary = this.binaries.get(`${messageId}#${index}`);
    if (!binary) throw new Error("missing binary");
    return binary;
  }

  async getThread(messageId: string, limit?: number): Promise<ThreadResponse> {
    await this.record("getThread", [messageId, limit]);
    const thread = this.threads.get(messageId);
    if (!thread) throw new Error("missing thread");
    return thread;
  }

  async moveMessage(params: MoveMessageParams): Promise<MoveMessageResponse> {
    await this.record("moveMessage", [params]);
    let moved: MessageSummary | undefined;
    for (const [fid, items] of this.messages.entries()) {
      const hit = items.find((m) => m.id === params.messageId);
      if (hit) {
        moved = hit;
        this.messages.set(fid, items.filter((m) => m.id !== params.messageId));
      }
    }
    if (moved) {
      const target = this.messages.get(params.targetFolderId) ?? [];
      this.messages.set(params.targetFolderId, [{ ...moved, folder_id: params.targetFolderId }, ...target]);
    }
    const targetFolder = this.folders.find((f) => f.id === params.targetFolderId);
    return {
      message_id: params.messageId,
      target_folder_id: params.targetFolderId,
      target_folder_name: targetFolder?.name ?? "Folder",
      moved: true,
    };
  }

  async deleteMessage(params: DeleteMessageParams): Promise<DeleteMessageResponse> {
    await this.record("deleteMessage", [params]);
    for (const [fid, items] of this.messages.entries()) {
      this.messages.set(fid, items.filter((m) => m.id !== params.messageId));
    }
    return { message_id: params.messageId, action: params.permanent ? "deleted" : "trashed" };
  }

  async setMessageUnread(params: SetUnreadParams): Promise<UnreadResponse> {
    await this.record("setMessageUnread", [params]);
    for (const [fid, items] of this.messages.entries()) {
      this.messages.set(
        fid,
        items.map((m) => (m.id === params.messageId ? { ...m, unread: params.unread } : m)),
      );
    }
    const detail = this.details.get(params.messageId);
    if (detail) this.details.set(params.messageId, { ...detail, unread: params.unread });
    return { message_id: params.messageId, unread: params.unread };
  }

  async createFolder(params: CreateFolderParams): Promise<CreateFolderResponse> {
    await this.record("createFolder", [params]);
    const id = `created-${this.folders.length + 1}`;
    const created = folder(id, params.name);
    this.addFolder(created, []);
    return { folder: created };
  }

  dispose(): void {}
}

export const getMessageFor = (id: string) => (args: unknown[]) => (args[0] as GetMessageParams).messageId === id;
export const listFor = (folderId: string) => (args: unknown[]) => (args[0] as ListMessagesParams).folderId === folderId;
