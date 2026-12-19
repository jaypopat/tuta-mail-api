import type { Address, Folder } from "./schemas.js";

export const ALL_MAIL_FOLDER_ID = "__all__";

function firstOf(folders: Folder[], favoriteIds: readonly string[], match: (folder: Folder) => boolean): Folder | undefined {
  const candidates = folders.filter(match);
  return candidates.find((folder) => favoriteIds.includes(folder.id)) ?? candidates[0];
}

export function pickInitialFolder(
  folders: Folder[],
  savedFolderId: string | null,
  favoriteIds: readonly string[],
): Folder | undefined {
  const saved = savedFolderId ? folders.find((folder) => folder.id === savedFolderId) : undefined;
  return (
    saved ??
    firstOf(folders, favoriteIds, (f) => f.kind === "custom" && !f.is_system && (f.unread_count ?? 0) > 0) ??
    firstOf(folders, favoriteIds, (f) => f.kind === "custom" && !f.is_system) ??
    folders.find((folder) => folder.kind === "inbox") ??
    folders[0]
  );
}

export function pickInitialFolderId(
  folders: Folder[],
  savedFolderId: string | null,
  favoriteIds: readonly string[],
  allowAllMail: boolean,
): string | undefined {
  if (allowAllMail) {
    if (savedFolderId === ALL_MAIL_FOLDER_ID) return ALL_MAIL_FOLDER_ID;
    const saved = savedFolderId ? folders.find((folder) => folder.id === savedFolderId) : undefined;
    if (saved && !(saved.kind === "inbox" && (saved.unread_count ?? 0) === 0)) {
      return saved.id;
    }
    return folders.length > 0 ? ALL_MAIL_FOLDER_ID : undefined;
  }
  return pickInitialFolder(folders, savedFolderId, favoriteIds)?.id;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parseDate(iso: string | null): Date | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function formatCompactDate(iso: string | null, now: Date = new Date()): string {
  const date = parseDate(iso);
  if (!date) return "";
  const sameYear = date.getFullYear() === now.getFullYear();
  if (sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return clock(date);
  const day = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return sameYear ? day : `${day}, ${date.getFullYear()}`;
}

export function formatFullDate(iso: string | null): string {
  const date = parseDate(iso);
  if (!date) return "";
  return `${WEEKDAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} at ${clock(date)}`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export function senderLabel(address: Address | null): string {
  if (!address) return "Unknown sender";
  return address.name.trim() || address.address.trim() || address.formatted.trim() || "Unknown sender";
}

export function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const UNSAFE_FILENAME = /[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069"\\/:*?<>|]+/g;

export function safeFilename(name: string): string {
  const base = (name || "").replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(UNSAFE_FILENAME, "_").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  return cleaned.slice(0, 200) || "attachment";
}

export function triggerFileDownload(bytes: Uint8Array<ArrayBuffer>, filename: string, _mimeType: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = safeFilename(filename);
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export interface Prefs {
  lastFolderId: string | null;
  lastMessageId: string | null;
  favoriteFolderIds: string[];
  preferPlainText: boolean;
}

export const PREFS_KEY = "tuta-mail:prefs:v1";

export const DEFAULT_PREFS: Prefs = {
  lastFolderId: null,
  lastMessageId: null,
  favoriteFolderIds: [],
  preferPlainText: false,
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const value = JSON.parse(raw) as Partial<Record<keyof Prefs, unknown>>;
    return {
      lastFolderId: typeof value.lastFolderId === "string" ? value.lastFolderId : null,
      lastMessageId: typeof value.lastMessageId === "string" ? value.lastMessageId : null,
      favoriteFolderIds: Array.isArray(value.favoriteFolderIds)
        ? value.favoriteFolderIds.filter((id): id is string => typeof id === "string")
        : [],
      preferPlainText: value.preferPlainText === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: Prefs): void {
  const stored: Prefs = {
    lastFolderId: prefs.lastFolderId,
    lastMessageId: prefs.lastMessageId,
    favoriteFolderIds: prefs.favoriteFolderIds,
    preferPlainText: prefs.preferPlainText,
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(stored));
  } catch {
    return;
  }
}
