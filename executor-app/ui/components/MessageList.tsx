import { Archive, Command, FolderInput, Lock, Mail, MailOpen, Paperclip, RefreshCw, Search, Trash2, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { MessageSummary } from "../schemas.js";
import { ALL_MAIL_FOLDER_ID, usablePage, visibleItems, type MailActions, type MailState, type SearchFilters } from "../store.js";
import { formatCompactDate, senderLabel } from "../utils.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Kbd } from "./ui/kbd.js";
import { SidebarTrigger, useSidebar } from "./ui/sidebar.js";
import { Skeleton } from "./ui/skeleton.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.js";

interface Props {
  state: MailState;
  actions: MailActions;
  searchRef: RefObject<HTMLInputElement | null>;
  onOpenPalette: () => void;
  onMoveMessage: (messageId: string) => void;
  className: string;
}

const SEARCH_DEBOUNCE_MS = 300;
const SKELETON_ROWS = [0, 1, 2, 3, 4];

function Chip({ label, pressed, onClick }: { label: string; pressed: boolean; onClick: () => void }) {
  return (
    <Button
      variant={pressed ? "accent" : "outline"}
      size="xs"
      aria-pressed={pressed}
      onClick={onClick}
      className="rounded-full px-2.5 font-normal"
    >
      {label}
    </Button>
  );
}

function SearchBar({
  actions,
  searchRef,
  active,
  placeholder,
}: {
  actions: MailActions;
  searchRef: Props["searchRef"];
  active: boolean;
  placeholder: string;
}) {
  const [filters, setFilters] = useState<SearchFilters>({ q: "", unread: false, hasAttachments: false });
  const submitted = useRef(filters);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (filters === submitted.current) return;
    const delay = filters.q === submitted.current.q ? 0 : SEARCH_DEBOUNCE_MS;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (filters === submitted.current) return;
      submitted.current = filters;
      actions.search(filters);
    }, delay);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [filters, actions]);

  useEffect(() => {
    const last = submitted.current;
    if (active || (last.q === "" && !last.unread && !last.hasAttachments)) return;
    const empty = { q: "", unread: false, hasAttachments: false };
    submitted.current = empty;
    setFilters(empty);
  }, [active]);

  const engaged = active || filters.q !== "" || filters.unread || filters.hasAttachments;
  const clear = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const empty = { q: "", unread: false, hasAttachments: false };
    submitted.current = empty;
    setFilters(empty);
    actions.clearSearch();
  };

  return (
    <div className="border-b border-border px-3.5 pb-3">
      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
        <Input
          ref={searchRef}
          type="search"
          maxLength={200}
          value={filters.q}
          onChange={(event) => setFilters({ ...filters, q: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              if (timerRef.current !== null) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
              }
              submitted.current = filters;
              actions.search(filters);
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className="bg-card/70 pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
        />
        {engaged && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={clear}
            aria-label="Clear search"
            className="absolute right-1 size-6 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
      <div className="mt-2 flex gap-1.5">
        <Chip label="Unread" pressed={filters.unread} onClick={() => setFilters({ ...filters, unread: !filters.unread })} />
        <Chip
          label="Attachments"
          pressed={filters.hasAttachments}
          onClick={() => setFilters({ ...filters, hasAttachments: !filters.hasAttachments })}
        />
      </div>
    </div>
  );
}

function MessageSkeletonList({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="divide-y divide-border/70">
      {SKELETON_ROWS.map((row) => (
        <div key={row} className="space-y-2 py-3.5 pr-4 pl-6">
          <div className="flex items-center justify-between gap-4">
            <Skeleton className={row % 2 === 0 ? "h-3.5 w-32" : "h-3.5 w-24"} />
            <Skeleton className="h-3 w-11" />
          </div>
          <Skeleton className={row % 2 === 0 ? "h-3 w-4/5" : "h-3 w-3/5"} />
        </div>
      ))}
    </div>
  );
}

function Row({
  message,
  selected,
  canArchive,
  folderTag,
  onSelect,
  onArchive,
  onMove,
  onToggleUnread,
  onDelete,
}: {
  message: MessageSummary;
  selected: boolean;
  canArchive: boolean;
  folderTag?: string;
  onSelect: () => void;
  onArchive: () => void;
  onMove: () => void;
  onToggleUnread: () => void;
  onDelete: () => void;
}) {
  return (
    <li className="group/row relative border-b border-border/60">
      <button
        type="button"
        data-message-id={message.id}
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={`relative block w-full py-2.5 pr-3.5 pl-6 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset ${
          selected ? "bg-white/[0.08]" : "hover:bg-white/[0.03]"
        }`}
      >
        {message.unread && (
          <motion.span
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.15 }}
            className="absolute top-[15px] left-2.5 size-1.5 rounded-full bg-primary shadow-[0_0_8px_rgba(96,165,250,0.65)]"
            aria-label="Unread"
            role="img"
          />
        )}
        <span className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-[13px] ${message.unread ? "font-semibold text-foreground" : "text-foreground/80"}`}>
            {senderLabel(message.sender)}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0">
            {formatCompactDate(message.received_at)}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <span className={`min-w-0 flex-1 truncate text-[12.5px] ${message.unread ? "text-foreground/95" : "text-muted-foreground"}`}>
            {message.subject || "(no subject)"}
          </span>
          {folderTag && (
            <span className="max-w-[96px] shrink-0 truncate rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {folderTag}
            </span>
          )}
          {message.has_attachments && (
            <Badge
              variant="outline"
              className="shrink-0 px-1.5 py-0.5 text-[10.5px]"
              aria-label={`${message.attachment_count} attachments`}
            >
              <Paperclip className="size-2.5" aria-hidden="true" />
              {message.attachment_count > 0 ? message.attachment_count : ""}
            </Badge>
          )}
          {message.e2e && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="shrink-0 text-primary/75" aria-label="End-to-end encrypted">
                  <Lock className="size-3" aria-hidden="true" />
                </span>
              </TooltipTrigger>
              <TooltipContent>End-to-end encrypted</TooltipContent>
            </Tooltip>
          )}
        </span>
      </button>
      <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-0.5 rounded-md bg-background/95 p-0.5 opacity-0 shadow-sm ring-1 ring-white/10 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100">
        {canArchive && (
          <button
            type="button"
            onClick={onArchive}
            aria-label="Archive message"
            className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
          >
            <Archive className="size-3.5" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={onMove}
          aria-label="Move to folder"
          className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          <FolderInput className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onToggleUnread}
          aria-label={message.unread ? "Mark as read" : "Mark as unread"}
          className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          {message.unread ? (
            <MailOpen className="size-3.5" aria-hidden="true" />
          ) : (
            <Mail className="size-3.5" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label="Delete message"
          className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="px-6 py-10 text-center text-[13px] leading-relaxed text-muted-foreground">{children}</p>;
}

export function MessageList({ state, actions, searchRef, onOpenPalette, onMoveMessage, className }: Props) {
  const { open, isMobile } = useSidebar();
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPosRef = useRef(0);
  const pagesRef = useRef(state.folderPages);
  pagesRef.current = state.folderPages;
  const allMailScrollRef = useRef(state.allMailScrollTop);
  allMailScrollRef.current = state.allMailScrollTop;
  const folderId = state.activeFolderId;
  const isAllMail = folderId === ALL_MAIL_FOLDER_ID;
  const allFolders = [...state.folders, ...state.labels];
  const folderById = new Map(allFolders.map((f) => [f.id, f]));
  const folder = folderId ? folderById.get(folderId) : undefined;
  const archiveFolder = state.folders.find((f) => f.kind === "archive");
  const hasArchive = archiveFolder !== undefined;
  const page = folderId && !isAllMail ? usablePage(state.folderPages.get(folderId), state.unreadOnly) : undefined;
  const items = visibleItems(state);
  const search = state.search;
  const busy = state.folderStatus === "refreshing" || state.refreshingFolders;
  const showCompactPalette = isMobile || !open;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !folderId) return;
    const restored = folderId === ALL_MAIL_FOLDER_ID ? allMailScrollRef.current : (pagesRef.current.get(folderId)?.scrollTop ?? 0);
    element.scrollTop = restored;
    scrollPosRef.current = restored;
    return () => actions.saveScroll(folderId, scrollPosRef.current);
  }, [folderId, actions]);

  useEffect(() => {
    if (!state.selectedMessageId) return;
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${state.selectedMessageId}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [state.selectedMessageId]);

  let body: ReactNode = null;
  if (search?.status === "loading") {
    body = (
      <div>
        <p className="px-4 pt-3 text-[12px] text-muted-foreground">Searching {folder?.name ?? "this folder"}…</p>
        <MessageSkeletonList label="Searching folder" />
      </div>
    );
  } else if (search?.status === "error" && items.length === 0) body = <Notice>{search.error?.message}</Notice>;
  else if (search && items.length === 0)
    body = <Notice>No matches in the {search.scanned} most recent messages.</Notice>;
  else if (!search && state.folderStatus === "loading") body = <MessageSkeletonList label="Loading messages" />;
  else if (!search && state.folderStatus === "error" && !page)
    body = (
      <Notice>
        {state.error?.message ?? "This folder could not be loaded."}{" "}
        <button type="button" onClick={actions.retry} className="font-medium text-primary underline underline-offset-2">
          Retry
        </button>
      </Notice>
    );
  else if (items.length === 0 && folderId)
    body = <Notice>{state.unreadOnly ? "No unread messages here." : "Nothing in this folder."}</Notice>;

  return (
    <section
      aria-label="Messages"
      className={`min-h-0 w-full flex-col border-r border-border bg-background md:w-[340px] md:shrink-0 ${className}`}
    >
      <header className="flex items-center gap-1.5 px-3 pt-3.5 pb-2.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <SidebarTrigger className="-ml-0.5" />
          </TooltipTrigger>
          <TooltipContent>
            <span>Toggle sidebar</span>
            <Kbd>⌘B</Kbd>
          </TooltipContent>
        </Tooltip>
        <h1 className="min-w-0 flex-1 truncate text-[16.5px] font-semibold tracking-tight text-foreground">
          {isAllMail ? "All Mail" : (folder?.name ?? "Mail")}
        </h1>
        {busy && <RefreshCw className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />}
        {showCompactPalette && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={onOpenPalette} aria-label="Open command palette">
                <Command className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <span>Command palette</span>
              <Kbd>⌘K</Kbd>
            </TooltipContent>
          </Tooltip>
        )}
        <Button
          variant={state.unreadOnly ? "accent" : "ghost"}
          size="xs"
          onClick={actions.toggleUnreadOnly}
          aria-pressed={state.unreadOnly}
        >
          Unread only
        </Button>
      </header>
      <SearchBar
        key={folderId ?? "none"}
        actions={actions}
        searchRef={searchRef}
        active={search !== null}
        placeholder={isAllMail ? "Search all mail" : "Search this folder"}
      />
      <div
        ref={scrollRef}
        onScroll={(event) => {
          scrollPosRef.current = event.currentTarget.scrollTop;
        }}
        className="mail-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {body ?? (
          <ul aria-label={search ? "Search results" : "Message list"}>
            {items.map((message) => {
              const messageFolder = message.folder_id ? folderById.get(message.folder_id) : undefined;
              const rowCanArchive = hasArchive && (isAllMail ? messageFolder?.kind !== "archive" : folder?.kind !== "archive");
              return (
                <Row
                  key={message.id}
                  message={message}
                  selected={message.id === state.selectedMessageId}
                  canArchive={rowCanArchive}
                  folderTag={isAllMail ? messageFolder?.name : undefined}
                  onSelect={() => actions.selectMessage(message.id)}
                  onArchive={() => actions.archiveMessage(message.id)}
                  onMove={() => onMoveMessage(message.id)}
                  onToggleUnread={() => actions.toggleMessageUnread(message.id)}
                  onDelete={() => actions.deleteMessage(message.id)}
                />
              );
            })}
          </ul>
        )}
        {search && search.status !== "loading" && items.length > 0 && (
          <div className="px-6 py-4 text-center text-[12px] text-muted-foreground">
            {search.status === "error" && <p className="mb-2">{search.error?.message}</p>}
            <p>
              {items.length} {items.length === 1 ? "match" : "matches"} · scanned {search.scanned}
            </p>
            {search.hasMore && (
              <Button
                variant="outline"
                size="sm"
                onClick={actions.scanMore}
                disabled={search.status === "scanning"}
                className="mt-2"
              >
                {search.status === "scanning" ? "Scanning…" : "Scan more"}
              </Button>
            )}
          </div>
        )}
        {search && search.status === "ready" && items.length === 0 && search.hasMore && (
          <div className="pb-6 text-center">
            <Button variant="outline" size="sm" onClick={actions.scanMore}>
              Scan more
            </Button>
          </div>
        )}
        {!search && page?.hasMore && (
          <div className="py-4 text-center">
            <Button
              variant="outline"
              size="sm"
              onClick={actions.loadOlder}
              disabled={state.folderStatus === "older"}
            >
              {state.folderStatus === "older" ? "Loading…" : "Load older"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
