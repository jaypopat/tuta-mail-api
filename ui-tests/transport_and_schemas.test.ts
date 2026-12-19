import { describe, expect, it, vi } from "vitest";
import {
  parseAttachmentBinary,
  parseAttachmentList,
  parseFolderList,
  parseMessageDetail,
  parseMessagePage,
  parseSearchResponse,
  parseThreadResponse,
} from "../executor-app/ui/schemas.js";
import {
  buildQueryInput,
  classifyError,
  createExecutorTransport,
  MailError,
  toolInputs,
  type QueryClient,
} from "../executor-app/ui/transport.js";
import { createHttpTransport } from "../web/src/http-transport.js";
import { detailFrom, folder, inbox, summary } from "./fixtures.js";

const json = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

function hasUndefined(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(hasUndefined);
}

describe("buildQueryInput", () => {
  it("drops undefined keys and omits an empty query", () => {
    expect(buildQueryInput({})).toEqual({});
    expect(buildQueryInput({ refresh: undefined, cursor: undefined })).toEqual({});
    expect(buildQueryInput({ refresh: false, cursor: undefined, limit: 20 })).toEqual({ query: { refresh: false, limit: 20 } });
  });

  it("builds each tool input with only the parameters that were given", () => {
    const inputs = [
      toolInputs.listFolders(),
      toolInputs.listFolders(true),
      toolInputs.listMessages({ folderId: "f1" }),
      toolInputs.listMessages({ folderId: "f1", cursor: "c", limit: 50, unreadOnly: true, refresh: undefined }),
      toolInputs.searchMessages({ folderId: "f1", q: "invoice", unread: undefined, hasAttachments: true }),
      toolInputs.getMessage({ messageId: "L:E" }),
      toolInputs.getMessage({ messageId: "L:E", allowRemoteImages: true }),
      toolInputs.listAttachments("L:E"),
      toolInputs.downloadAttachment("L:E", 2),
      toolInputs.getThread("L:E"),
      toolInputs.getThread("L:E", 50),
    ];
    for (const input of inputs) expect(hasUndefined(input)).toBe(false);
    expect(inputs).toEqual([
      {},
      { query: { refresh: true } },
      { path: { folder_id: "f1" } },
      { path: { folder_id: "f1" }, query: { cursor: "c", limit: 50, unread_only: true } },
      { path: { folder_id: "f1" }, query: { q: "invoice", has_attachments: true } },
      { path: { message_id: "L:E" } },
      { path: { message_id: "L:E" }, query: { allow_remote_images: true } },
      { path: { message_id: "L:E" } },
      { path: { message_id: "L:E", index: 2 } },
      { path: { message_id: "L:E" } },
      { path: { message_id: "L:E" }, query: { limit: 50 } },
    ]);
  });
});

describe("parsers", () => {
  const s = summary("L:1", { conversation_id: "conv" });
  const attachment = { index: 0, name: "a.pdf", mime_type: "application/pdf", size: 10, cid: null, is_inline: false, error: null };

  it("accept Stage 2 payloads", () => {
    const folders = { folders: [inbox, folder("f", "Receipts")], labels: [], cached: true, fetched_at: "2026-12-19T10:00:00Z" };
    expect(parseFolderList(json(folders))).toEqual(folders);
    const page = { folder_id: "f", folder_name: "Receipts", items: [s], next_cursor: null, has_more: false, cached: false };
    expect(parseMessagePage(json(page))).toEqual(page);
    const search = { ...page, scanned: 12, stopped_reason: "end_of_folder" };
    delete (search as Partial<typeof page>).cached;
    expect(parseSearchResponse(json(search))).toEqual(search);
    const detail = detailFrom(s, { attachments: [attachment], attachments_loaded: true });
    expect(parseMessageDetail(json(detail))).toEqual(detail);
    expect(parseAttachmentList({ message_id: "L:1", attachments: [attachment] }).attachments).toEqual([attachment]);
    expect(parseAttachmentBinary({ base64: "aGk=", contentType: "application/octet-stream" }).base64).toBe("aGk=");
    const thread = { message_id: "L:1", conversation_id: "conv", thread_size: 1, older_omitted: 0, items: [s] };
    expect(parseThreadResponse(json(thread))).toEqual(thread);
  });

  it("fills an omitted attachment error with null", () => {
    const { error: _omit, ...withoutError } = attachment;
    expect(parseAttachmentList({ message_id: "L:1", attachments: [withoutError] }).attachments[0]?.error).toBeNull();
  });

  it("reject malformed payloads", () => {
    expect(() => parseFolderList(null)).toThrow(/folders/);
    expect(() => parseFolderList({ folders: [{ ...inbox, kind: "weird" }], labels: [], cached: true, fetched_at: "x" })).toThrow(
      /kind/,
    );
    expect(() => parseMessagePage({ folder_id: "f", folder_name: "F", items: "nope", next_cursor: null, has_more: false, cached: false })).toThrow(
      /items/,
    );
    expect(() => parseMessageDetail({ ...detailFrom(s), body_html: 7 })).toThrow(/body_html/);
    expect(() => parseSearchResponse({ folder_id: "f", folder_name: "F", items: [], next_cursor: null, has_more: false, scanned: 1, stopped_reason: "bored" })).toThrow(
      /stopped_reason/,
    );
    expect(() => parseThreadResponse({ message_id: "L:1", conversation_id: null, thread_size: 1.5, older_omitted: 0, items: [] })).toThrow(
      /thread_size/,
    );
    expect(() => parseAttachmentBinary({ base64: 1 })).toThrow(/base64/);
  });
});

describe("classifyError", () => {
  it.each([
    [{ _tag: "UiFailed", reason: "account_required" }, "account_required"],
    [{ _tag: "UiFailed", reason: "unavailable" }, "unavailable"],
    [{ _tag: "UiFailed", reason: "operation_failed" }, "unknown"],
    [{ _tag: "UiUnauthorized" }, "unauthorized"],
    [{ _tag: "Unauthorized", message: "bad token" }, "unauthorized"],
    [{ _tag: "RateLimited" }, "rate_limited"],
    [{ _tag: "SessionCooldown" }, "rate_limited"],
    [{ _tag: "NotFound" }, "not_found"],
    [{ status: 401 }, "unauthorized"],
    [{ status: 429 }, "rate_limited"],
    [{ status: 502 }, "unavailable"],
    [{ name: "FiberFailure", cause: { _tag: "UiFailed", reason: "account_required" } }, "account_required"],
    [new TypeError("Failed to fetch"), "unavailable"],
    [new Error("boom"), "unknown"],
    ["weird", "unknown"],
  ])("maps %o to %s", (error, kind) => {
    expect(classifyError(error).kind).toBe(kind);
  });
});

describe("createExecutorTransport", () => {
  function fakeClient(result: () => Promise<unknown>) {
    const query = vi.fn((_reference: { name: string; kind: "query" }, _input: unknown) => result());
    const client: QueryClient = { query, dispose: vi.fn(async () => undefined) };
    return { client, query };
  }

  it("calls the mail tool by name with a clean input and parses the output", async () => {
    const page = { folder_id: "f", folder_name: "Receipts", items: [summary("L:1")], next_cursor: "n", has_more: true, cached: false };
    const { client, query } = fakeClient(async () => json(page));
    const transport = createExecutorTransport(client);
    await expect(transport.listMessages({ folderId: "f", limit: 50, cursor: undefined })).resolves.toEqual(page);
    expect(query).toHaveBeenCalledTimes(1);
    const [reference, input] = query.mock.calls[0]!;
    expect(reference).toEqual({ name: "mail.listMessages", kind: "query" });
    expect(input).toEqual({ path: { folder_id: "f" }, query: { limit: 50 } });
  });

  it("raises account_required when Executor has no connected account", async () => {
    const { client } = fakeClient(async () => {
      throw { _tag: "UiFailed", reason: "account_required" };
    });
    const failure = await createExecutorTransport(client).listFolders().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MailError);
    expect((failure as MailError).kind).toBe("account_required");
  });

  it("raises unknown for a response that does not match the contract", async () => {
    const { client } = fakeClient(async () => ({ folders: "nope" }));
    const failure = await createExecutorTransport(client).listFolders().catch((error: unknown) => error);
    expect((failure as MailError).kind).toBe("unknown");
  });
});

describe("createHttpTransport", () => {
  it("sends bearer auth, serializes queries and mutations, and converts attachment bytes to base64", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/v1/folders?refresh=true")) {
        return new Response(
          JSON.stringify({ folders: [folder("inbox", "Inbox", { kind: "inbox" })], labels: [], cached: false, fetched_at: "2026-01-01T00:00:00Z" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/messages/L%3A1/move")) {
        return new Response(
          JSON.stringify({ message_id: "L:1", target_folder_id: "work", target_folder_name: "Work", moved: true }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/messages/L%3A1/attachments/0")) {
        return new Response(new Uint8Array([72, 105]), {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Attachment-Mime-Type": "text/plain",
          },
        });
      }
      return new Response(JSON.stringify({ _tag: "NotFound", message: "missing" }), { status: 404 });
    }) as unknown as typeof fetch;

    const transport = createHttpTransport({ baseUrl: "http://127.0.0.1:8767", token: "t".repeat(32), fetchImpl });

    const folders = await transport.listFolders(true);
    expect(folders.folders).toHaveLength(1);
    expect(calls[0]?.init?.headers).toMatchObject({ Authorization: `Bearer ${"t".repeat(32)}` });

    const moved = await transport.moveMessage!({ messageId: "L:1", targetFolderId: "work" });
    expect(moved.target_folder_id).toBe("work");
    expect(calls[1]?.init?.method).toBe("POST");
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ target_folder_id: "work" }));

    const binary = await transport.downloadAttachment("L:1", 0);
    expect(binary).toEqual({ base64: "SGk=", contentType: "text/plain" });
  });

  it("classifies _tag errors and invokes onUnauthorized on 401", async () => {
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ _tag: "Unauthorized", message: "bad token" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const transport = createHttpTransport({ token: "bad", fetchImpl, onUnauthorized });
    const failure = await transport.listFolders().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MailError);
    expect((failure as MailError).kind).toBe("unauthorized");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
