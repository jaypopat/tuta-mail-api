import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AttachmentInfo,
  Folder,
  MailboxIndexResponse,
  MessageDetail,
  MessagePageResponse,
  MessageSummary,
  SearchResponse,
  SearchStopReason,
  ThreadResponse,
} from "./schemas.js";
import { classifyError, type MailError, type MailTransport } from "./transport-contract.js";
import {
  ALL_MAIL_FOLDER_ID,
  decodeBase64ToBytes,
  loadPrefs,
  pickInitialFolderId,
  savePrefs,
  triggerFileDownload,
  type Prefs,
} from "./utils.js";

export { ALL_MAIL_FOLDER_ID };

export const PAGE_SIZE = 50;
export const INDEX_PER_FOLDER = 500;
export const SEARCH_PAGE_SIZE = 30;
export const THREAD_LIMIT = 50;
export const MESSAGE_CACHE_LIMIT = 60;
export const FOCUS_REFRESH_MS = 120_000;
export const TOAST_DURATION_MS = 5_000;

export type IndexStatus = "idle" | "loading" | "ready" | "error";

export interface ToastState {
  id: number;
  message: string;
  undo?: () => void;
}

export type Load<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error"; error: MailError };

export interface FolderPage {
  items: MessageSummary[];
  nextCursor: string | null;
  hasMore: boolean;
  unreadOnly: boolean;
  scrollTop: number;
  fetchedAt: number;
}

export type FolderStatus = "idle" | "loading" | "refreshing" | "older" | "error";

export interface SearchFilters {
  q: string;
  unread: boolean;
  hasAttachments: boolean;
}

export interface SearchState {
  folderId: string;
  filters: SearchFilters;
  status: "loading" | "scanning" | "ready" | "error";
  items: MessageSummary[];
  nextCursor: string | null;
  hasMore: boolean;
  scanned: number;
  stoppedReason: SearchStopReason | null;
  error: MailError | null;
}

export type ReaderPanel = "none" | "thread" | "attachments";
export type Pane = "list" | "reader";

export interface MailState {
  boot: "loading" | "ready" | "error";
  indexStatus: IndexStatus;
  indexedCount: number;
  folders: Folder[];
  labels: Folder[];
  refreshingFolders: boolean;
  error: MailError | null;
  activeFolderId: string | null;
  allMailScrollTop: number;
  folderPages: Map<string, FolderPage>;
  folderStatus: FolderStatus;
  unreadOnly: boolean;
  folderFilter: string;
  favoriteFolderIds: string[];
  search: SearchState | null;
  selectedMessageId: string | null;
  messages: Map<string, MessageDetail>;
  messageError: { key: string; error: MailError } | null;
  remoteAllowed: Set<string>;
  preferPlainText: boolean;
  panel: ReaderPanel;
  attachments: Map<string, Load<AttachmentInfo[]>>;
  downloads: Map<string, Load<true>>;
  threads: Map<string, Load<ThreadResponse>>;
  pane: Pane;
  folderDrawerOpen: boolean;
  toast: ToastState | null;
}

export type MailAction =
  | { type: "booting" }
  | { type: "indexLoading" }
  | { type: "indexLoaded"; index: MailboxIndexResponse; now: number; replace: boolean }
  | { type: "indexFailed" }
  | { type: "foldersRefreshing" }
  | { type: "foldersLoaded"; folders: Folder[]; labels: Folder[] }
  | { type: "foldersFailed"; error: MailError }
  | { type: "folderOpened"; folderId: string; instant?: boolean }
  | { type: "folderRefreshing" }
  | { type: "olderLoading" }
  | { type: "pageLoaded"; folderId: string; page: MessagePageResponse; mode: PageMode; unreadOnly: boolean; now: number }
  | { type: "pageFailed"; folderId: string; error: MailError }
  | { type: "scrollSaved"; folderId: string; scrollTop: number }
  | { type: "unreadOnlyToggled" }
  | { type: "folderFilterChanged"; query: string }
  | { type: "favoriteToggled"; folderId: string }
  | { type: "searchStarted"; folderId: string; filters: SearchFilters }
  | { type: "searchScanning" }
  | { type: "searchLoaded"; response: SearchResponse; append: boolean }
  | { type: "searchFailed"; error: MailError }
  | { type: "searchCleared" }
  | { type: "messageSelected"; id: string; keepPanel: boolean; showReader: boolean }
  | { type: "messageLoaded"; key: string; detail: MessageDetail }
  | { type: "messageFailed"; key: string; error: MailError }
  | { type: "remoteImagesAllowed"; id: string }
  | { type: "plainTextToggled" }
  | { type: "panelSet"; panel: ReaderPanel }
  | { type: "attachmentsChanged"; messageId: string; load: Load<AttachmentInfo[]> }
  | { type: "downloadChanged"; key: string; load: Load<true> | null }
  | { type: "threadChanged"; conversationId: string; load: Load<ThreadResponse> }
  | { type: "paneSet"; pane: Pane }
  | { type: "folderDrawerSet"; open: boolean }
  | { type: "messageRelocated"; messageId: string; targetFolderId: string | null }
  | { type: "messageUnreadChanged"; messageId: string; unread: boolean }
  | { type: "folderCreated"; folder: Folder; now: number }
  | { type: "toastSet"; toast: ToastState | null }
  | {
      type: "mutationReverted";
      folders: Folder[];
      folderPages: Map<string, FolderPage>;
      messages?: Map<string, MessageDetail>;
      search: SearchState | null;
      indexedCount: number;
      error: MailError;
    }
  | { type: "errorDismissed" };

export type PageMode = "replace" | "merge" | "append";

export function initialMailState(prefs: Pick<Prefs, "favoriteFolderIds" | "preferPlainText">): MailState {
  return {
    boot: "loading",
    indexStatus: "idle",
    indexedCount: 0,
    folders: [],
    labels: [],
    refreshingFolders: false,
    error: null,
    activeFolderId: null,
    allMailScrollTop: 0,
    folderPages: new Map(),
    folderStatus: "idle",
    unreadOnly: false,
    folderFilter: "",
    favoriteFolderIds: prefs.favoriteFolderIds,
    search: null,
    selectedMessageId: null,
    messages: new Map(),
    messageError: null,
    remoteAllowed: new Set(),
    preferPlainText: prefs.preferPlainText,
    panel: "none",
    attachments: new Map(),
    downloads: new Map(),
    threads: new Map(),
    pane: "list",
    folderDrawerOpen: false,
    toast: null,
  };
}

export function messageKey(id: string, allowRemote: boolean): string {
  return `${id}:${allowRemote ? "remote" : "safe"}`;
}

export function downloadKey(messageId: string, index: number): string {
  return `${messageId}#${index}`;
}

export function usablePage(page: FolderPage | undefined, unreadOnly: boolean): FolderPage | undefined {
  if (!page) return undefined;
  if (page.unreadOnly === unreadOnly) return page;
  if (unreadOnly && !page.unreadOnly && !page.hasMore) {
    return { ...page, items: page.items.filter((item) => item.unread), unreadOnly: true };
  }
  return undefined;
}

export function allMailItems(state: MailState): MessageSummary[] {
  const excluded = new Set(
    state.folders
      .filter((f) => f.kind === "trash" || f.kind === "spam" || f.kind === "all" || f.is_label)
      .map((f) => f.id),
  );
  const seen = new Set<string>();
  const items: MessageSummary[] = [];
  for (const [folderId, page] of state.folderPages.entries()) {
    if (excluded.has(folderId)) continue;
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      if (state.unreadOnly && !item.unread) continue;
      seen.add(item.id);
      items.push(item.folder_id ? item : { ...item, folder_id: folderId });
    }
  }
  items.sort((a, b) => {
    const ta = a.received_at ? Date.parse(a.received_at) || 0 : 0;
    const tb = b.received_at ? Date.parse(b.received_at) || 0 : 0;
    if (tb !== ta) return tb - ta;
    return b.id.localeCompare(a.id);
  });
  return items;
}

export function visibleItems(state: MailState): MessageSummary[] {
  if (state.search) return state.search.items;
  if (!state.activeFolderId) return [];
  if (state.activeFolderId === ALL_MAIL_FOLDER_ID) return allMailItems(state);
  return usablePage(state.folderPages.get(state.activeFolderId), state.unreadOnly)?.items ?? [];
}

export function cacheMessage(
  cache: Map<string, MessageDetail>,
  key: string,
  detail: MessageDetail,
  limit: number = MESSAGE_CACHE_LIMIT,
): Map<string, MessageDetail> {
  const next = new Map(cache);
  next.delete(key);
  next.set(key, detail);
  for (const oldest of next.keys()) {
    if (next.size <= limit) break;
    next.delete(oldest);
  }
  return next;
}

function touchMessage(cache: Map<string, MessageDetail>, id: string): Map<string, MessageDetail> {
  let next = cache;
  for (const key of [messageKey(id, false), messageKey(id, true)]) {
    const detail = next.get(key);
    if (detail) next = cacheMessage(next, key, detail);
  }
  return next;
}

export function mergeFreshPage(previous: FolderPage, fresh: FolderPage): FolderPage {
  const replaced = { ...fresh, scrollTop: previous.scrollTop };
  const last = fresh.items.at(-1);
  if (!last || previous.items.length <= fresh.items.length) return replaced;
  const overlap = previous.items.findIndex((item) => item.id === last.id);
  if (overlap < 0) return replaced;
  const freshIds = new Set(fresh.items.map((item) => item.id));
  return {
    ...replaced,
    items: [...fresh.items, ...previous.items.slice(overlap + 1).filter((item) => !freshIds.has(item.id))],
    nextCursor: previous.nextCursor,
    hasMore: previous.hasMore,
  };
}

function withEntry<K, V>(map: Map<K, V>, key: K, value: V | null): Map<K, V> {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

function pageFrom(response: MessagePageResponse, unreadOnly: boolean, now: number, scrollTop: number): FolderPage {
  return {
    items: response.items,
    nextCursor: response.next_cursor,
    hasMore: response.has_more,
    unreadOnly,
    scrollTop,
    fetchedAt: now,
  };
}

function applyPage(previous: FolderPage | undefined, action: Extract<MailAction, { type: "pageLoaded" }>): FolderPage {
  const sameMode = usablePage(previous, action.unreadOnly);
  const fresh = pageFrom(action.page, action.unreadOnly, action.now, sameMode?.scrollTop ?? 0);
  if (!sameMode || action.mode === "replace") return fresh;
  if (action.mode === "merge") return mergeFreshPage(sameMode, fresh);
  const known = new Set(sameMode.items.map((item) => item.id));
  return {
    ...sameMode,
    items: [...sameMode.items, ...fresh.items.filter((item) => !known.has(item.id))],
    nextCursor: fresh.nextCursor,
    hasMore: fresh.hasMore,
  };
}

function statusForCached(state: MailState, folderId: string, unreadOnly: boolean): FolderStatus {
  return usablePage(state.folderPages.get(folderId), unreadOnly) ? "refreshing" : "loading";
}

export function mailReducer(state: MailState, action: MailAction): MailState {
  switch (action.type) {
    case "booting":
      return { ...state, boot: state.boot === "ready" ? "ready" : "loading", error: null };
    case "indexLoading":
      return { ...state, indexStatus: state.indexStatus === "ready" ? "ready" : "loading" };
    case "indexLoaded": {
      const folderPages = new Map(state.folderPages);
      for (const entry of action.index.entries) {
        const previous = folderPages.get(entry.folder_id);
        const keepLonger = !action.replace && previous && !previous.unreadOnly && previous.items.length > entry.items.length;
        if (keepLonger) continue;
        folderPages.set(entry.folder_id, {
          items: entry.items,
          nextCursor: entry.next_cursor,
          hasMore: entry.has_more,
          unreadOnly: false,
          scrollTop: previous?.scrollTop ?? 0,
          fetchedAt: action.now,
        });
      }
      const activeReady =
        state.activeFolderId === ALL_MAIL_FOLDER_ID ||
        (state.activeFolderId !== null && usablePage(folderPages.get(state.activeFolderId), state.unreadOnly) !== undefined);
      return {
        ...state,
        boot: "ready",
        indexStatus: "ready",
        indexedCount: action.index.total_messages,
        folders: action.index.folders,
        labels: action.index.labels,
        refreshingFolders: false,
        folderPages,
        folderStatus: activeReady && (state.folderStatus === "loading" || state.folderStatus === "refreshing") ? "idle" : state.folderStatus,
      };
    }
    case "indexFailed":
      return { ...state, indexStatus: state.indexStatus === "ready" ? "ready" : "error" };
    case "foldersRefreshing":
      return { ...state, refreshingFolders: true };
    case "foldersLoaded":
      return { ...state, boot: "ready", folders: action.folders, labels: action.labels, refreshingFolders: false };
    case "foldersFailed":
      return state.boot === "ready"
        ? { ...state, refreshingFolders: false, error: action.error }
        : { ...state, boot: "error", refreshingFolders: false, error: action.error };
    case "folderOpened":
      return {
        ...state,
        activeFolderId: action.folderId,
        folderStatus:
          action.folderId === ALL_MAIL_FOLDER_ID
            ? state.indexStatus === "ready"
              ? "idle"
              : "loading"
            : action.instant
              ? "idle"
              : statusForCached(state, action.folderId, state.unreadOnly),
        search: null,
        selectedMessageId: null,
        messageError: null,
        panel: "none",
        pane: "list",
        folderDrawerOpen: false,
      };
    case "folderRefreshing":
      return state.activeFolderId
        ? { ...state, folderStatus: statusForCached(state, state.activeFolderId, state.unreadOnly) }
        : state;
    case "olderLoading":
      return { ...state, folderStatus: "older" };
    case "pageLoaded": {
      const folderPages = withEntry(state.folderPages, action.folderId, applyPage(state.folderPages.get(action.folderId), action));
      const active = action.folderId === state.activeFolderId && action.unreadOnly === state.unreadOnly;
      return { ...state, folderPages, folderStatus: active ? "idle" : state.folderStatus };
    }
    case "pageFailed": {
      if (action.folderId !== state.activeFolderId) return state;
      const cached = usablePage(state.folderPages.get(action.folderId), state.unreadOnly);
      return { ...state, folderStatus: cached ? "idle" : "error", error: cached ? action.error : null };
    }
    case "scrollSaved": {
      if (action.folderId === ALL_MAIL_FOLDER_ID) {
        if (state.allMailScrollTop === action.scrollTop) return state;
        return { ...state, allMailScrollTop: action.scrollTop };
      }
      const page = state.folderPages.get(action.folderId);
      if (!page || page.scrollTop === action.scrollTop) return state;
      return { ...state, folderPages: withEntry(state.folderPages, action.folderId, { ...page, scrollTop: action.scrollTop }) };
    }
    case "unreadOnlyToggled": {
      const unreadOnly = !state.unreadOnly;
      const isAllMail = state.activeFolderId === ALL_MAIL_FOLDER_ID;
      const basePage = state.activeFolderId && !isAllMail ? state.folderPages.get(state.activeFolderId) : undefined;
      const localReady =
        isAllMail || (state.indexStatus === "ready" && basePage !== undefined && !basePage.unreadOnly && !basePage.hasMore);
      const folderStatus =
        state.activeFolderId && !localReady
          ? statusForCached(state, state.activeFolderId, unreadOnly)
          : "idle";
      return { ...state, unreadOnly, folderStatus, search: null };
    }
    case "folderFilterChanged":
      return { ...state, folderFilter: action.query };
    case "favoriteToggled": {
      const pinned = state.favoriteFolderIds.includes(action.folderId);
      return {
        ...state,
        favoriteFolderIds: pinned
          ? state.favoriteFolderIds.filter((id) => id !== action.folderId)
          : [...state.favoriteFolderIds, action.folderId],
      };
    }
    case "searchStarted":
      return {
        ...state,
        search: {
          folderId: action.folderId,
          filters: action.filters,
          status: "loading",
          items: [],
          nextCursor: null,
          hasMore: false,
          scanned: 0,
          stoppedReason: null,
          error: null,
        },
      };
    case "searchScanning":
      return state.search ? { ...state, search: { ...state.search, status: "scanning", error: null } } : state;
    case "searchLoaded": {
      if (!state.search) return state;
      const { response } = action;
      const known = new Set(action.append ? state.search.items.map((item) => item.id) : []);
      const items = action.append
        ? [...state.search.items, ...response.items.filter((item) => !known.has(item.id))]
        : response.items;
      return {
        ...state,
        search: {
          ...state.search,
          status: "ready",
          items,
          nextCursor: response.next_cursor,
          hasMore: response.has_more,
          scanned: (action.append ? state.search.scanned : 0) + response.scanned,
          stoppedReason: response.stopped_reason,
          error: null,
        },
      };
    }
    case "searchFailed":
      return state.search ? { ...state, search: { ...state.search, status: "error", error: action.error } } : state;
    case "searchCleared":
      return { ...state, search: null };
    case "messageSelected":
      return {
        ...state,
        selectedMessageId: action.id,
        messageError: null,
        messages: touchMessage(state.messages, action.id),
        panel: action.keepPanel ? state.panel : "none",
        pane: action.showReader ? "reader" : state.pane,
      };
    case "messageLoaded":
      return { ...state, messages: cacheMessage(state.messages, action.key, action.detail) };
    case "messageFailed":
      return { ...state, messageError: { key: action.key, error: action.error } };
    case "remoteImagesAllowed":
      return { ...state, remoteAllowed: new Set(state.remoteAllowed).add(action.id), messageError: null };
    case "plainTextToggled":
      return { ...state, preferPlainText: !state.preferPlainText };
    case "panelSet":
      return { ...state, panel: action.panel };
    case "attachmentsChanged":
      return { ...state, attachments: withEntry(state.attachments, action.messageId, action.load) };
    case "downloadChanged":
      return { ...state, downloads: withEntry(state.downloads, action.key, action.load) };
    case "threadChanged":
      return { ...state, threads: withEntry(state.threads, action.conversationId, action.load) };
    case "paneSet":
      return { ...state, pane: action.pane };
    case "folderDrawerSet":
      return { ...state, folderDrawerOpen: action.open };
    case "messageRelocated": {
      const { messageId, targetFolderId } = action;
      let movedItem: MessageSummary | undefined;
      let sourceFolderId: string | null = null;
      const folderPages = new Map(state.folderPages);

      for (const [folderId, page] of state.folderPages.entries()) {
        const hit = page.items.find((item) => item.id === messageId);
        if (!hit) continue;
        if (!movedItem) {
          movedItem = hit;
          sourceFolderId = folderId;
        }
        folderPages.set(folderId, { ...page, items: page.items.filter((item) => item.id !== messageId) });
      }

      if (movedItem && targetFolderId) {
        const targetPage = folderPages.get(targetFolderId);
        if (targetPage && (!targetPage.unreadOnly || movedItem.unread)) {
          const updated: MessageSummary = { ...movedItem, folder_id: targetFolderId };
          const items = [updated, ...targetPage.items.filter((item) => item.id !== messageId)].sort((a, b) => {
            const ta = a.received_at ? Date.parse(a.received_at) || 0 : 0;
            const tb = b.received_at ? Date.parse(b.received_at) || 0 : 0;
            return tb - ta;
          });
          folderPages.set(targetFolderId, { ...targetPage, items });
        }
      }

      const search = state.search
        ? { ...state.search, items: state.search.items.filter((item) => item.id !== messageId) }
        : null;

      let folders = state.folders;
      if (movedItem?.unread) {
        folders = state.folders.map((f) => {
          if (f.id === sourceFolderId && typeof f.unread_count === "number") {
            return { ...f, unread_count: Math.max(0, f.unread_count - 1) };
          }
          if (f.id === targetFolderId && typeof f.unread_count === "number") {
            return { ...f, unread_count: f.unread_count + 1 };
          }
          return f;
        });
      }

      let selectedMessageId = state.selectedMessageId;
      let pane = state.pane;
      if (selectedMessageId === messageId) {
        const oldItems = visibleItems(state);
        const oldIndex = oldItems.findIndex((item) => item.id === messageId);
        const remaining = oldItems.filter((item) => item.id !== messageId);
        const nextItem = remaining[oldIndex] ?? remaining[oldIndex - 1] ?? null;
        selectedMessageId = nextItem?.id ?? null;
        if (!selectedMessageId) pane = "list";
      }

      const targetExcluded =
        targetFolderId === null ||
        state.folders.some((f) => f.id === targetFolderId && (f.kind === "trash" || f.kind === "spam"));
      const indexedCount =
        state.indexStatus === "ready" && movedItem && targetExcluded
          ? Math.max(0, state.indexedCount - 1)
          : state.indexedCount;

      return {
        ...state,
        folders,
        folderPages,
        search,
        selectedMessageId,
        pane,
        panel: state.selectedMessageId === messageId ? "none" : state.panel,
        indexedCount,
      };
    }
    case "messageUnreadChanged": {
      const { messageId, unread } = action;
      let changedFrom: boolean | null = null;
      let ownerFolderId: string | null = null;
      const folderPages = new Map(state.folderPages);
      for (const [folderId, page] of state.folderPages.entries()) {
        const idx = page.items.findIndex((item) => item.id === messageId);
        if (idx < 0) continue;
        const item = page.items[idx]!;
        if (changedFrom === null) {
          changedFrom = item.unread;
          ownerFolderId = folderId;
        }
        const nextItems = page.items.map((m) => (m.id === messageId ? { ...m, unread } : m));
        folderPages.set(folderId, { ...page, items: nextItems });
      }
      const search = state.search
        ? { ...state.search, items: state.search.items.map((m) => (m.id === messageId ? { ...m, unread } : m)) }
        : null;
      const messages = new Map(state.messages);
      for (const key of [messageKey(messageId, false), messageKey(messageId, true)]) {
        const detail = messages.get(key);
        if (detail) messages.set(key, { ...detail, unread });
      }
      let folders = state.folders;
      if (changedFrom !== null && changedFrom !== unread && ownerFolderId) {
        const delta = unread ? 1 : -1;
        folders = state.folders.map((f) =>
          f.id === ownerFolderId && typeof f.unread_count === "number"
            ? { ...f, unread_count: Math.max(0, f.unread_count + delta) }
            : f,
        );
      }
      return { ...state, folders, folderPages, search, messages };
    }
    case "folderCreated": {
      const exists = state.folders.some((f) => f.id === action.folder.id);
      const folders = exists ? state.folders : [...state.folders, action.folder];
      const folderPages = new Map(state.folderPages);
      if (!folderPages.has(action.folder.id)) {
        folderPages.set(action.folder.id, {
          items: [],
          nextCursor: null,
          hasMore: false,
          unreadOnly: false,
          scrollTop: 0,
          fetchedAt: action.now,
        });
      }
      return { ...state, folders, folderPages };
    }
    case "toastSet":
      return { ...state, toast: action.toast };
    case "mutationReverted":
      return {
        ...state,
        folders: action.folders,
        folderPages: action.folderPages,
        messages: action.messages ?? state.messages,
        search: action.search,
        indexedCount: action.indexedCount,
        error: action.error,
      };
    case "errorDismissed":
      return { ...state, error: null };
  }
}

export type ReaderView =
  | { status: "empty" }
  | { status: "loading"; summary: MessageSummary | undefined }
  | { status: "error"; summary: MessageSummary | undefined; error: MailError }
  | { status: "ready"; detail: MessageDetail; remoteAllowed: boolean };

export function readerView(state: MailState): ReaderView {
  const id = state.selectedMessageId;
  if (!id) return { status: "empty" };
  const remoteAllowed = state.remoteAllowed.has(id);
  const key = messageKey(id, remoteAllowed);
  const detail = state.messages.get(key);
  if (detail) return { status: "ready", detail, remoteAllowed };
  const summary = visibleItems(state).find((item) => item.id === id);
  if (state.messageError?.key === key) return { status: "error", summary, error: state.messageError.error };
  return { status: "loading", summary };
}

export interface MailActions {
  retry(): void;
  refresh(): void;
  openFolder(folderId: string): void;
  loadOlder(): void;
  toggleUnreadOnly(): void;
  setFolderFilter(query: string): void;
  toggleFavorite(folderId: string): void;
  saveScroll(folderId: string, scrollTop: number): void;
  search(filters: SearchFilters): void;
  scanMore(): void;
  clearSearch(): void;
  selectMessage(id: string, options?: { keepPanel?: boolean; showReader?: boolean }): void;
  selectMessageInFolder(folderId: string, messageId: string): void;
  selectNextMessage(): void;
  selectPrevMessage(): void;
  allowRemoteImages(): void;
  togglePlainText(): void;
  togglePanel(panel: Exclude<ReaderPanel, "none">): void;
  closePanel(): void;
  downloadAttachment(messageId: string, attachment: AttachmentInfo): void;
  moveMessage(messageId: string, targetFolderId: string, options?: { toastMessage?: string; allowUndo?: boolean }): void;
  archiveMessage(messageId: string): void;
  deleteMessage(messageId: string): void;
  setMessageUnread(messageId: string, unread: boolean): void;
  toggleMessageUnread(messageId: string): void;
  createFolder(name: string, options?: { parentFolderId?: string; moveMessageId?: string }): Promise<Folder | null>;
  undoToast(): void;
  dismissToast(): void;
  setPane(pane: Pane): void;
  setFolderDrawer(open: boolean): void;
  dismissError(): void;
}

function isEmptySearch(filters: SearchFilters): boolean {
  return filters.q.trim() === "" && !filters.unread && !filters.hasAttachments;
}

function filterLocalMessages(items: MessageSummary[], filters: SearchFilters): MessageSummary[] {
  const tokens = filters.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (filters.unread && !item.unread) return false;
    if (filters.hasAttachments && !item.has_attachments) return false;
    if (tokens.length === 0) return true;
    const recipient = item.first_recipient?.formatted ?? "";
    const haystack = `${item.subject}\n${item.sender.formatted}\n${recipient}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function useMailReader(transport: MailTransport): { state: MailState; actions: MailActions } {
  const [initial] = useState(() => {
    const prefs = loadPrefs();
    return { prefs, state: initialMailState(prefs) };
  });
  const live = useRef(initial.state);
  const lastSyncRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState(initial.state);

  const actions = useMemo<MailActions>(() => {
    const saved = initial.prefs;
    const current = () => live.current;
    const dispatch = (action: MailAction) => {
      live.current = mailReducer(live.current, action);
      setState(live.current);
    };
    let foldersReq = 0;
    let indexReq = 0;
    let pageReq = 0;
    let searchReq = 0;
    let messageReq = 0;
    let toastId = 0;
    const latestPage = new Map<string, number>();
    const inflight = new Map<string, Promise<MessageDetail>>();

    function clearToastTimer() {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    }

    function showToast(message: string, undo?: () => void) {
      clearToastTimer();
      const id = ++toastId;
      dispatch({ type: "toastSet", toast: { id, message, undo } });
      toastTimerRef.current = setTimeout(() => {
        toastTimerRef.current = null;
        if (current().toast?.id === id) dispatch({ type: "toastSet", toast: null });
      }, TOAST_DURATION_MS);
    }

    function findFolderOf(s: MailState, messageId: string): string | null {
      for (const [folderId, page] of s.folderPages.entries()) {
        if (page.items.some((item) => item.id === messageId)) return folderId;
      }
      return s.activeFolderId;
    }

    function isUnread(s: MailState, messageId: string): boolean | null {
      for (const page of s.folderPages.values()) {
        const hit = page.items.find((item) => item.id === messageId);
        if (hit) return hit.unread;
      }
      const searchHit = s.search?.items.find((item) => item.id === messageId);
      if (searchHit) return searchHit.unread;
      const detail = s.messages.get(messageKey(messageId, s.remoteAllowed.has(messageId)));
      return detail ? detail.unread : null;
    }

    async function loadIndex(refresh: boolean) {
      if (!transport.getMailboxIndex) return;
      const req = ++indexReq;
      dispatch({ type: "indexLoading" });
      try {
        const index = await transport.getMailboxIndex({ maxPerFolder: INDEX_PER_FOLDER, refresh: refresh || undefined });
        if (req !== indexReq) return;
        lastSyncRef.current = Date.now();
        dispatch({ type: "indexLoaded", index, now: lastSyncRef.current, replace: refresh });
        if (!current().activeFolderId) {
          const all = [...index.folders, ...index.labels];
          const firstId = pickInitialFolderId(all, saved.lastFolderId, current().favoriteFolderIds, true);
          if (firstId) openFolder(firstId, firstId === saved.lastFolderId ? saved.lastMessageId : null);
        } else {
          const s = current();
          const restore = s.activeFolderId === saved.lastFolderId ? saved.lastMessageId : null;
          const activeItems = visibleItems(s);
          if (restore && !s.selectedMessageId && activeItems.some((m) => m.id === restore)) {
            api.selectMessage(restore, { showReader: false });
          }
        }
      } catch {
        if (req === indexReq) dispatch({ type: "indexFailed" });
      }
    }

    async function loadPage(
      folderId: string,
      options: { mode: PageMode; unreadOnly: boolean; cursor?: string; refresh?: boolean; restoreMessageId?: string | null },
    ) {
      const req = ++pageReq;
      latestPage.set(folderId, req);
      try {
        const page = await transport.listMessages({
          folderId,
          cursor: options.cursor,
          limit: PAGE_SIZE,
          unreadOnly: options.unreadOnly || undefined,
          refresh: options.refresh || undefined,
        });
        if (latestPage.get(folderId) !== req) return;
        dispatch({ type: "pageLoaded", folderId, page, mode: options.mode, unreadOnly: options.unreadOnly, now: Date.now() });
        const restore = options.restoreMessageId;
        const s = current();
        if (restore && s.activeFolderId === folderId && !s.selectedMessageId && page.items.some((m) => m.id === restore)) {
          api.selectMessage(restore, { showReader: false });
        }
      } catch (error) {
        if (latestPage.get(folderId) === req) dispatch({ type: "pageFailed", folderId, error: classifyError(error) });
      }
    }

    async function loadFolders(refresh: boolean) {
      const req = ++foldersReq;
      dispatch(refresh ? { type: "foldersRefreshing" } : { type: "booting" });
      try {
        const response = await transport.listFolders(refresh || undefined);
        if (req !== foldersReq) return;
        dispatch({ type: "foldersLoaded", folders: response.folders, labels: response.labels });
        if (current().activeFolderId) return;
        const all = [...response.folders, ...response.labels];
        const firstId = pickInitialFolderId(
          all,
          saved.lastFolderId,
          current().favoriteFolderIds,
          Boolean(transport.getMailboxIndex),
        );
        if (firstId) openFolder(firstId, firstId === saved.lastFolderId ? saved.lastMessageId : null);
      } catch (error) {
        if (req === foldersReq) dispatch({ type: "foldersFailed", error: classifyError(error) });
      }
    }

    function openFolder(folderId: string, restoreMessageId: string | null = null) {
      const s = current();
      if (folderId === ALL_MAIL_FOLDER_ID) {
        dispatch({ type: "folderOpened", folderId, instant: s.indexStatus === "ready" });
        if (restoreMessageId && allMailItems(current()).some((m) => m.id === restoreMessageId)) {
          api.selectMessage(restoreMessageId, { showReader: false });
        }
        return;
      }
      const cached = usablePage(s.folderPages.get(folderId), s.unreadOnly);
      const instant = s.indexStatus === "ready" && cached !== undefined;
      dispatch({ type: "folderOpened", folderId, instant });
      if (instant) {
        if (restoreMessageId && cached.items.some((m) => m.id === restoreMessageId)) {
          api.selectMessage(restoreMessageId, { showReader: false });
        }
        return;
      }
      void loadPage(folderId, { mode: cached ? "merge" : "replace", unreadOnly: s.unreadOnly, restoreMessageId });
    }

    function ensureMessage(id: string, allowRemote: boolean): Promise<MessageDetail> | undefined {
      const key = messageKey(id, allowRemote);
      if (current().messages.has(key)) return undefined;
      const existing = inflight.get(key);
      if (existing) return existing;
      const pending = transport.getMessage({ messageId: id, allowRemoteImages: allowRemote || undefined });
      inflight.set(key, pending);
      pending.then(
        (detail) => {
          inflight.delete(key);
          dispatch({ type: "messageLoaded", key, detail });
        },
        () => inflight.delete(key),
      );
      return pending;
    }

    async function openMessage(id: string, allowRemote: boolean) {
      const req = ++messageReq;
      const pending = ensureMessage(id, allowRemote);
      if (!pending) return;
      try {
        await pending;
      } catch (error) {
        if (req === messageReq) dispatch({ type: "messageFailed", key: messageKey(id, allowRemote), error: classifyError(error) });
      }
    }

    function step(offset: 1 | -1) {
      const s = current();
      const items = visibleItems(s);
      if (items.length === 0) return;
      if (s.selectedMessageId === null) {
        api.selectMessage(items[0].id);
        return;
      }
      const index = items.findIndex((item) => item.id === s.selectedMessageId);
      if (index < 0) return;
      const target = items[index + offset];
      if (target) api.selectMessage(target.id);
    }

    async function runSearch(folderId: string, filters: SearchFilters, cursor?: string) {
      const req = ++searchReq;
      try {
        const response = await transport.searchMessages({
          folderId,
          q: filters.q.trim() || undefined,
          unread: filters.unread || undefined,
          hasAttachments: filters.hasAttachments || undefined,
          cursor,
          limit: SEARCH_PAGE_SIZE,
        });
        if (req === searchReq) dispatch({ type: "searchLoaded", response, append: cursor !== undefined });
      } catch (error) {
        if (req === searchReq) dispatch({ type: "searchFailed", error: classifyError(error) });
      }
    }

    async function loadAttachments(messageId: string) {
      dispatch({ type: "attachmentsChanged", messageId, load: { status: "loading" } });
      try {
        const response = await transport.listAttachments(messageId);
        dispatch({ type: "attachmentsChanged", messageId, load: { status: "ready", value: response.attachments } });
      } catch (error) {
        dispatch({ type: "attachmentsChanged", messageId, load: { status: "error", error: classifyError(error) } });
      }
    }

    async function loadThread(messageId: string, conversationId: string) {
      dispatch({ type: "threadChanged", conversationId, load: { status: "loading" } });
      try {
        const value = await transport.getThread(messageId, THREAD_LIMIT);
        dispatch({ type: "threadChanged", conversationId, load: { status: "ready", value } });
      } catch (error) {
        dispatch({ type: "threadChanged", conversationId, load: { status: "error", error: classifyError(error) } });
      }
    }

    const api: MailActions = {
      retry() {
        if (current().boot === "ready") api.refresh();
        else {
          void loadFolders(false);
          void loadIndex(false);
        }
      },
      refresh() {
        const s = current();
        dispatch({ type: "errorDismissed" });
        void loadFolders(true);
        void loadIndex(true);
        if (!s.activeFolderId || s.activeFolderId === ALL_MAIL_FOLDER_ID) return;
        dispatch({ type: "folderRefreshing" });
        void loadPage(s.activeFolderId, { mode: "merge", unreadOnly: s.unreadOnly, refresh: true });
        if (s.search) {
          dispatch({ type: "searchStarted", folderId: s.search.folderId, filters: s.search.filters });
          void runSearch(s.search.folderId, s.search.filters);
        }
      },
      openFolder(folderId) {
        if (folderId === current().activeFolderId) {
          dispatch({ type: "folderDrawerSet", open: false });
          api.refresh();
        } else {
          openFolder(folderId);
        }
      },
      loadOlder() {
        const s = current();
        const page = s.activeFolderId ? usablePage(s.folderPages.get(s.activeFolderId), s.unreadOnly) : undefined;
        if (!s.activeFolderId || !page?.nextCursor || s.folderStatus === "older") return;
        dispatch({ type: "olderLoading" });
        void loadPage(s.activeFolderId, { mode: "append", unreadOnly: s.unreadOnly, cursor: page.nextCursor });
      },
      toggleUnreadOnly() {
        const s = current();
        const unreadOnly = !s.unreadOnly;
        const isAllMail = s.activeFolderId === ALL_MAIL_FOLDER_ID;
        const basePage = s.activeFolderId && !isAllMail ? s.folderPages.get(s.activeFolderId) : undefined;
        const localReady =
          isAllMail || (s.indexStatus === "ready" && basePage !== undefined && !basePage.unreadOnly && !basePage.hasMore);
        dispatch({ type: "unreadOnlyToggled" });
        if (!s.activeFolderId || localReady) return;
        const cached = usablePage(s.folderPages.get(s.activeFolderId), unreadOnly);
        void loadPage(s.activeFolderId, { mode: cached ? "merge" : "replace", unreadOnly });
      },
      setFolderFilter: (query) => dispatch({ type: "folderFilterChanged", query }),
      toggleFavorite: (folderId) => dispatch({ type: "favoriteToggled", folderId }),
      saveScroll: (folderId, scrollTop) => dispatch({ type: "scrollSaved", folderId, scrollTop }),
      search(filters) {
        const s = current();
        const folderId = s.activeFolderId;
        if (!folderId) return;
        if (isEmptySearch(filters)) {
          api.clearSearch();
          return;
        }
        dispatch({ type: "searchStarted", folderId, filters });
        if (folderId === ALL_MAIL_FOLDER_ID) {
          searchReq += 1;
          const pool = allMailItems({ ...s, unreadOnly: false });
          const items = filterLocalMessages(pool, filters);
          dispatch({
            type: "searchLoaded",
            append: false,
            response: {
              folder_id: folderId,
              folder_name: "All Mail",
              items,
              next_cursor: null,
              has_more: false,
              scanned: pool.length,
              stopped_reason: "end_of_folder",
            },
          });
          return;
        }
        const basePage = s.folderPages.get(folderId);
        if (s.indexStatus === "ready" && basePage && !basePage.unreadOnly && !basePage.hasMore) {
          searchReq += 1;
          const folderName = [...s.folders, ...s.labels].find((f) => f.id === folderId)?.name ?? "Folder";
          const items = filterLocalMessages(basePage.items, filters);
          dispatch({
            type: "searchLoaded",
            append: false,
            response: {
              folder_id: folderId,
              folder_name: folderName,
              items,
              next_cursor: null,
              has_more: false,
              scanned: basePage.items.length,
              stopped_reason: "end_of_folder",
            },
          });
          return;
        }
        void runSearch(folderId, filters);
      },
      scanMore() {
        const search = current().search;
        if (!search?.nextCursor || search.status === "scanning" || search.status === "loading") return;
        dispatch({ type: "searchScanning" });
        void runSearch(search.folderId, search.filters, search.nextCursor);
      },
      clearSearch() {
        searchReq += 1;
        dispatch({ type: "searchCleared" });
      },
      selectMessage(id, options = {}) {
        const showReader = options.showReader ?? true;
        const wasUnread = showReader && isUnread(current(), id) === true;
        dispatch({ type: "messageSelected", id, keepPanel: options.keepPanel ?? false, showReader });
        const s = current();
        void openMessage(id, s.remoteAllowed.has(id));
        if (wasUnread && transport.setMessageUnread) {
          api.setMessageUnread(id, false);
        }
        const items = visibleItems(s);
        const index = items.findIndex((item) => item.id === id);
        if (index < 0) return;
        for (const neighbor of [items[index + 1], items[index - 1]]) {
          if (neighbor) ensureMessage(neighbor.id, false);
        }
      },
      selectMessageInFolder(folderId, messageId) {
        if (current().activeFolderId !== folderId) openFolder(folderId);
        api.selectMessage(messageId);
      },
      selectNextMessage: () => step(1),
      selectPrevMessage: () => step(-1),
      allowRemoteImages() {
        const id = current().selectedMessageId;
        if (!id) return;
        dispatch({ type: "remoteImagesAllowed", id });
        void openMessage(id, true);
      },
      togglePlainText: () => dispatch({ type: "plainTextToggled" }),
      togglePanel(panel) {
        const s = current();
        if (s.panel === panel) {
          dispatch({ type: "panelSet", panel: "none" });
          return;
        }
        const view = readerView(s);
        if (view.status !== "ready") return;
        const { detail } = view;
        if (panel === "thread") {
          if (!detail.conversation_id) return;
          dispatch({ type: "panelSet", panel });
          const load = s.threads.get(detail.conversation_id);
          if (!load || load.status === "error") void loadThread(detail.id, detail.conversation_id);
          return;
        }
        if (!detail.has_attachments) return;
        dispatch({ type: "panelSet", panel });
        const load = s.attachments.get(detail.id);
        if (!load || load.status === "error") void loadAttachments(detail.id);
      },
      closePanel: () => dispatch({ type: "panelSet", panel: "none" }),
      downloadAttachment(messageId, attachment) {
        const key = downloadKey(messageId, attachment.index);
        if (current().downloads.get(key)?.status === "loading") return;
        dispatch({ type: "downloadChanged", key, load: { status: "loading" } });
        transport.downloadAttachment(messageId, attachment.index).then(
          (binary) => {
            triggerFileDownload(decodeBase64ToBytes(binary.base64), attachment.name, attachment.mime_type || binary.contentType);
            dispatch({ type: "downloadChanged", key, load: null });
          },
          (error: unknown) =>
            dispatch({ type: "downloadChanged", key, load: { status: "error", error: classifyError(error) } }),
        );
      },
      moveMessage(messageId, targetFolderId, options = {}) {
        if (!transport.moveMessage) return;
        const snapshot = current();
        const sourceFolderId = findFolderOf(snapshot, messageId);
        const targetFolder = snapshot.folders.find((f) => f.id === targetFolderId);
        const prevSelected = snapshot.selectedMessageId;
        dispatch({ type: "messageRelocated", messageId, targetFolderId });
        const after = current();
        if (prevSelected === messageId && after.selectedMessageId) {
          void openMessage(after.selectedMessageId, after.remoteAllowed.has(after.selectedMessageId));
        }
        const allowUndo = options.allowUndo !== false && sourceFolderId !== null && sourceFolderId !== targetFolderId;
        showToast(
          options.toastMessage ?? `Moved to ${targetFolder?.name ?? "folder"}`,
          allowUndo
            ? () => api.moveMessage(messageId, sourceFolderId, { toastMessage: "Move undone", allowUndo: false })
            : undefined,
        );
        transport.moveMessage({ messageId, targetFolderId }).catch((error: unknown) => {
          clearToastTimer();
          dispatch({ type: "toastSet", toast: null });
          dispatch({
            type: "mutationReverted",
            folders: snapshot.folders,
            folderPages: snapshot.folderPages,
            search: snapshot.search,
            indexedCount: snapshot.indexedCount,
            error: classifyError(error),
          });
        });
      },
      archiveMessage(messageId) {
        const archive = current().folders.find((f) => f.kind === "archive");
        if (!archive) return;
        api.moveMessage(messageId, archive.id, { toastMessage: "Archived" });
      },
      deleteMessage(messageId) {
        if (!transport.deleteMessage) return;
        const snapshot = current();
        const sourceFolderId = findFolderOf(snapshot, messageId);
        const activeFolder = snapshot.folders.find((f) => f.id === snapshot.activeFolderId);
        const permanent = activeFolder?.kind === "trash";
        const trashFolder = snapshot.folders.find((f) => f.kind === "trash");
        const prevSelected = snapshot.selectedMessageId;
        dispatch({ type: "messageRelocated", messageId, targetFolderId: permanent ? null : (trashFolder?.id ?? null) });
        const after = current();
        if (prevSelected === messageId && after.selectedMessageId) {
          void openMessage(after.selectedMessageId, after.remoteAllowed.has(after.selectedMessageId));
        }
        showToast(
          permanent ? "Deleted permanently" : "Moved to Trash",
          !permanent && sourceFolderId && transport.moveMessage
            ? () => api.moveMessage(messageId, sourceFolderId, { toastMessage: "Restored from Trash", allowUndo: false })
            : undefined,
        );
        transport
          .deleteMessage({
            messageId,
            permanent: permanent || undefined,
            folderId: permanent ? activeFolder?.id : undefined,
          })
          .catch((error: unknown) => {
            clearToastTimer();
            dispatch({ type: "toastSet", toast: null });
            dispatch({
              type: "mutationReverted",
              folders: snapshot.folders,
              folderPages: snapshot.folderPages,
              search: snapshot.search,
              indexedCount: snapshot.indexedCount,
              error: classifyError(error),
            });
          });
      },
      setMessageUnread(messageId, unread) {
        if (!transport.setMessageUnread) return;
        const snapshot = current();
        if (isUnread(snapshot, messageId) === unread) return;
        dispatch({ type: "messageUnreadChanged", messageId, unread });
        transport.setMessageUnread({ messageId, unread }).catch((error: unknown) => {
          dispatch({
            type: "mutationReverted",
            folders: snapshot.folders,
            folderPages: snapshot.folderPages,
            messages: snapshot.messages,
            search: snapshot.search,
            indexedCount: snapshot.indexedCount,
            error: classifyError(error),
          });
        });
      },
      toggleMessageUnread(messageId) {
        const unread = isUnread(current(), messageId);
        if (unread === null) return;
        const next = !unread;
        api.setMessageUnread(messageId, next);
        showToast(next ? "Marked unread" : "Marked read");
      },
      async createFolder(name, options = {}) {
        const cleaned = name.trim();
        if (!cleaned || !transport.createFolder) return null;
        try {
          const { folder } = await transport.createFolder({ name: cleaned, parentFolderId: options.parentFolderId });
          dispatch({ type: "folderCreated", folder, now: Date.now() });
          if (options.moveMessageId) {
            api.moveMessage(options.moveMessageId, folder.id, { toastMessage: `Created ${folder.name} & moved` });
          } else {
            showToast(`Created folder ${folder.name}`);
          }
          return folder;
        } catch (error) {
          dispatch({
            type: "mutationReverted",
            folders: current().folders,
            folderPages: current().folderPages,
            search: current().search,
            indexedCount: current().indexedCount,
            error: classifyError(error),
          });
          return null;
        }
      },
      undoToast() {
        const undo = current().toast?.undo;
        if (!undo) return;
        clearToastTimer();
        dispatch({ type: "toastSet", toast: null });
        undo();
      },
      dismissToast() {
        clearToastTimer();
        dispatch({ type: "toastSet", toast: null });
      },
      setPane: (pane) => dispatch({ type: "paneSet", pane }),
      setFolderDrawer: (open) => dispatch({ type: "folderDrawerSet", open }),
      dismissError: () => dispatch({ type: "errorDismissed" }),
    };

    return api;
  }, [transport, initial]);

  useEffect(() => actions.retry(), [actions]);

  useEffect(() => {
    function maybeSync() {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (live.current.indexStatus !== "ready") return;
      if (Date.now() - lastSyncRef.current < FOCUS_REFRESH_MS) return;
      lastSyncRef.current = Date.now();
      if (!transport.getMailboxIndex) return;
      transport
        .getMailboxIndex({ maxPerFolder: INDEX_PER_FOLDER, refresh: true })
        .then((index) => {
          lastSyncRef.current = Date.now();
          live.current = mailReducer(live.current, { type: "indexLoaded", index, now: lastSyncRef.current, replace: true });
          setState(live.current);
        })
        .catch(() => undefined);
    }
    window.addEventListener("focus", maybeSync);
    document.addEventListener("visibilitychange", maybeSync);
    return () => {
      window.removeEventListener("focus", maybeSync);
      document.removeEventListener("visibilitychange", maybeSync);
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    };
  }, [transport]);

  useEffect(() => {
    if (state.boot !== "ready" || !state.activeFolderId) return;
    savePrefs({
      lastFolderId: state.activeFolderId,
      lastMessageId: state.selectedMessageId,
      favoriteFolderIds: state.favoriteFolderIds,
      preferPlainText: state.preferPlainText,
    });
  }, [state.boot, state.activeFolderId, state.selectedMessageId, state.favoriteFolderIds, state.preferPlainText]);

  return { state, actions };
}
