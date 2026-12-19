import { describe, expect, it } from "vitest";
import { cacheMessage, mergeFreshPage, type FolderPage } from "../executor-app/ui/store.js";
import {
  decodeBase64ToBytes,
  formatBytes,
  formatCompactDate,
  formatFullDate,
  loadPrefs,
  pickInitialFolder,
  PREFS_KEY,
  savePrefs,
  senderLabel,
} from "../executor-app/ui/utils.js";
import { detailFrom, folder, inbox, sent, summary } from "./fixtures.js";

describe("pickInitialFolder", () => {
  const receipts = folder("r", "Receipts");
  const work = folder("w", "Work", { unread_count: 3 });
  const travel = folder("t", "Travel", { unread_count: 1 });
  const label = folder("l", "Urgent", { kind: "label", is_label: true, unread_count: 9 });

  it("keeps the saved folder while it still exists", () => {
    expect(pickInitialFolder([inbox, receipts, work], "r", [])?.id).toBe("r");
    expect(pickInitialFolder([inbox, receipts, work], "gone", [])?.id).toBe("w");
  });

  it("prefers a custom folder with unread mail over an empty inbox, favorites first", () => {
    expect(pickInitialFolder([inbox, receipts, work, travel, label], null, [])?.id).toBe("w");
    expect(pickInitialFolder([inbox, receipts, work, travel], null, ["t"])?.id).toBe("t");
  });

  it("falls back to the first custom folder, then inbox, then anything", () => {
    expect(pickInitialFolder([inbox, receipts], null, [])?.id).toBe("r");
    expect(pickInitialFolder([sent, inbox], null, [])?.id).toBe("inbox1");
    expect(pickInitialFolder([sent], null, [])?.id).toBe("sent1");
    expect(pickInitialFolder([], null, [])).toBeUndefined();
  });
});

describe("formatting", () => {
  const now = new Date("2026-12-19T16:00:00Z");

  it("formats compact dates relative to now", () => {
    expect(formatCompactDate("2026-12-19T14:20:00Z", now)).toBe("14:20");
    expect(formatCompactDate("2026-12-18T14:20:00Z", now)).toBe("Dec 18");
    expect(formatCompactDate("2025-12-18T14:20:00Z", now)).toBe("Dec 18, 2025");
    expect(formatCompactDate(null, now)).toBe("");
    expect(formatCompactDate("not a date", now)).toBe("");
  });

  it("formats full dates", () => {
    expect(formatFullDate("2025-12-18T14:20:00Z")).toBe("Thu, Dec 18, 2025 at 14:20");
  });

  it("formats byte sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2150)).toBe("2.1 KB");
    expect(formatBytes(1468006)).toBe("1.4 MB");
    expect(formatBytes(null)).toBe("");
  });

  it("labels senders by name, falling back to address", () => {
    expect(senderLabel({ name: " Ada ", address: "ada@x.io", formatted: "Ada <ada@x.io>" })).toBe("Ada");
    expect(senderLabel({ name: "", address: "ada@x.io", formatted: "ada@x.io" })).toBe("ada@x.io");
    expect(senderLabel(null)).toBe("Unknown sender");
  });

  it("decodes base64 into bytes", () => {
    expect(Array.from(decodeBase64ToBytes("AAH/"))).toEqual([0, 1, 255]);
  });
});

describe("prefs", () => {
  it("round-trips only ids and view preferences", () => {
    savePrefs({ lastFolderId: "f", lastMessageId: "L:1", favoriteFolderIds: ["f", "g"], preferPlainText: true });
    expect(loadPrefs()).toEqual({ lastFolderId: "f", lastMessageId: "L:1", favoriteFolderIds: ["f", "g"], preferPlainText: true });
    expect(Object.keys(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}")).sort()).toEqual([
      "favoriteFolderIds",
      "lastFolderId",
      "lastMessageId",
      "preferPlainText",
    ]);
  });

  it("survives corrupt storage", () => {
    localStorage.setItem(PREFS_KEY, "{not json");
    expect(loadPrefs().favoriteFolderIds).toEqual([]);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ favoriteFolderIds: ["ok", 3], preferPlainText: "yes" }));
    expect(loadPrefs()).toEqual({ lastFolderId: null, lastMessageId: null, favoriteFolderIds: ["ok"], preferPlainText: false });
  });
});

describe("cache helpers", () => {
  const page = (ids: string[], extra: Partial<FolderPage> = {}): FolderPage => ({
    items: ids.map((id) => summary(id)),
    nextCursor: null,
    hasMore: false,
    unreadOnly: false,
    scrollTop: 0,
    fetchedAt: 0,
    ...extra,
  });
  const ids = (p: FolderPage) => p.items.map((item) => item.id);

  it("replaces a single cached page with the fresh one", () => {
    const merged = mergeFreshPage(page(["a", "b", "c"], { scrollTop: 120 }), page(["n", "a", "b"], { nextCursor: "x", hasMore: true }));
    expect(ids(merged)).toEqual(["n", "a", "b"]);
    expect(merged.scrollTop).toBe(120);
    expect(merged.nextCursor).toBe("x");
  });

  it("keeps older pages that continue after the fresh first page", () => {
    const loaded = page(["a", "b", "c", "d", "e"], { nextCursor: "older", hasMore: true });
    const merged = mergeFreshPage(loaded, page(["n", "a", "b"], { nextCursor: "p2", hasMore: true }));
    expect(ids(merged)).toEqual(["n", "a", "b", "c", "d", "e"]);
    expect(merged.nextCursor).toBe("older");
  });

  it("drops older pages when the fresh page no longer overlaps them", () => {
    const merged = mergeFreshPage(page(["a", "b", "c", "d"]), page(["x", "y"], { nextCursor: "p2", hasMore: true }));
    expect(ids(merged)).toEqual(["x", "y"]);
    expect(merged.hasMore).toBe(true);
  });

  it("evicts the least recently cached message bodies past the limit", () => {
    let cache = new Map();
    for (const id of ["a", "b", "c"]) cache = cacheMessage(cache, `${id}:safe`, detailFrom(summary(id)), 2);
    expect([...cache.keys()]).toEqual(["b:safe", "c:safe"]);
    cache = cacheMessage(cache, "b:safe", detailFrom(summary("b")), 2);
    cache = cacheMessage(cache, "d:safe", detailFrom(summary("d")), 2);
    expect([...cache.keys()]).toEqual(["b:safe", "d:safe"]);
  });
});
