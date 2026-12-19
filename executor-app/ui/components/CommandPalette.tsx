import {
  Archive,
  CornerDownLeft,
  FileEdit,
  FileText,
  Folder as FolderIcon,
  FolderInput,
  FolderOpen,
  ImageOff,
  Inbox,
  Keyboard,
  Layers,
  Loader2,
  Mail,
  MailOpen,
  MessageSquare,
  PanelLeft,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Star,
  Tag,
  Trash2,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Folder, MessageSummary } from "../schemas.js";
import { ALL_MAIL_FOLDER_ID, readerView, type MailActions, type MailState } from "../store.js";
import { formatCompactDate, senderLabel } from "../utils.js";
import { Badge } from "./ui/badge.js";
import {
  CommandCollection,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
  CommandSeparator,
  CommandShortcut,
} from "./ui/command.js";
import { Kbd } from "./ui/kbd.js";

export function FolderKindIcon({
  kind,
  active = false,
  className = "size-4",
}: {
  kind: Folder["kind"];
  active?: boolean;
  className?: string;
}) {
  switch (kind) {
    case "inbox":
      return <Inbox className={className} aria-hidden="true" />;
    case "sent":
      return <Send className={className} aria-hidden="true" />;
    case "drafts":
      return <FileEdit className={className} aria-hidden="true" />;
    case "archive":
      return <Archive className={className} aria-hidden="true" />;
    case "spam":
      return <ShieldAlert className={className} aria-hidden="true" />;
    case "trash":
      return <Trash2 className={className} aria-hidden="true" />;
    case "label":
      return <Tag className={className} aria-hidden="true" />;
    default:
      return active ? (
        <FolderOpen className={className} aria-hidden="true" />
      ) : (
        <FolderIcon className={className} aria-hidden="true" />
      );
  }
}

interface IndexedEntry {
  folderId: string;
  folderName: string;
  message: MessageSummary;
  searchText: string;
  timestamp: number;
}

interface PaletteItem {
  id: string;
  searchText: string;
  alwaysMatch?: boolean;
  onSelect: () => void;
  render: () => ReactNode;
}

interface PaletteGroup {
  value: string;
  items: PaletteItem[];
}

const IDLE_MESSAGE_CAP = 10;
const SEARCH_MESSAGE_CAP = 20;

function tokenize(rawQuery: string): string[] {
  return rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  return tokens.every((token) => haystack.includes(token));
}

function matchesQuery(item: PaletteItem, rawQuery: string): boolean {
  if (item.alwaysMatch) return true;
  return matchesTokens(item.searchText.toLowerCase(), tokenize(rawQuery));
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: MailState;
  actions: MailActions;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
  onMoveMessage: (messageId: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  state,
  actions,
  onToggleSidebar,
  onOpenShortcuts,
  onMoveMessage,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const allFolders = useMemo(() => [...state.folders, ...state.labels], [state.folders, state.labels]);
  const folderById = useMemo(() => new Map(allFolders.map((folder) => [folder.id, folder])), [allFolders]);
  const activeFolder = state.activeFolderId ? folderById.get(state.activeFolderId) : undefined;
  const activePage = state.activeFolderId ? state.folderPages.get(state.activeFolderId) : undefined;
  const activePinned = activeFolder ? state.favoriteFolderIds.includes(activeFolder.id) : false;

  const allIndexedMessages = useMemo<IndexedEntry[]>(() => {
    const seen = new Set<string>();
    const entries: IndexedEntry[] = [];
    const folderIds: string[] = [];
    if (state.activeFolderId && state.folderPages.has(state.activeFolderId)) {
      folderIds.push(state.activeFolderId);
    }
    for (const id of state.folderPages.keys()) {
      if (id !== state.activeFolderId) folderIds.push(id);
    }
    for (const folderId of folderIds) {
      const page = state.folderPages.get(folderId);
      if (!page) continue;
      const folderName = folderById.get(folderId)?.name ?? "Folder";
      for (const message of page.items) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        const recipient = message.first_recipient?.formatted ?? "";
        const timestamp = message.received_at ? Date.parse(message.received_at) || 0 : 0;
        entries.push({
          folderId,
          folderName,
          message,
          timestamp,
          searchText: `message ${message.sender.formatted} ${message.subject} ${recipient} ${folderName} ${message.id}`.toLowerCase(),
        });
      }
    }
    entries.sort((a, b) => b.timestamp - a.timestamp);
    return entries;
  }, [state.activeFolderId, state.folderPages, folderById]);

  const trimmed = query.trim();
  const tokens = useMemo(() => tokenize(trimmed), [trimmed]);

  const matchedMessages = useMemo(() => {
    if (tokens.length === 0) return { total: allIndexedMessages.length, shown: allIndexedMessages.slice(0, IDLE_MESSAGE_CAP) };
    const hits: IndexedEntry[] = [];
    for (const entry of allIndexedMessages) {
      if (matchesTokens(entry.searchText, tokens)) hits.push(entry);
    }
    return { total: hits.length, shown: hits.slice(0, SEARCH_MESSAGE_CAP) };
  }, [allIndexedMessages, tokens]);

  const view = readerView(state);
  const activeDetail = view.status === "ready" ? view.detail : undefined;
  const canLoadRemote = activeDetail?.has_remote_images && view.status === "ready" && !view.remoteAllowed;
  const showServerFallback = trimmed !== "" && state.activeFolderId !== null && (state.indexStatus !== "ready" || Boolean(activePage?.hasMore));

  const groups = useMemo<PaletteGroup[]>(() => {
    const result: PaletteGroup[] = [];

    const messageGroup: PaletteGroup | null =
      matchedMessages.shown.length > 0
        ? {
            value:
              trimmed === ""
                ? "Recent Messages"
                : matchedMessages.total > matchedMessages.shown.length
                  ? `Messages (${matchedMessages.shown.length} of ${matchedMessages.total})`
                  : `Messages (${matchedMessages.total})`,
            items: matchedMessages.shown.map(({ folderId, folderName, message, searchText }) => ({
              id: `message:${message.id}`,
              searchText,
              alwaysMatch: trimmed !== "",
              onSelect: () => actions.selectMessageInFolder(folderId, message.id),
              render: () => (
                <>
                  <span
                    className={`size-2 shrink-0 rounded-full ${message.unread ? "bg-primary" : "bg-transparent"}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    <span className={message.unread ? "font-semibold" : "font-medium"}>{senderLabel(message.sender)}</span>
                    <span className="mx-1.5 text-muted-foreground">·</span>
                    <span className="text-muted-foreground">{message.subject || "(no subject)"}</span>
                  </span>
                  {message.received_at && (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {formatCompactDate(message.received_at)}
                    </span>
                  )}
                  <Badge variant="outline" className="shrink-0">
                    {folderName}
                  </Badge>
                </>
              ),
            })),
          }
        : null;

    if (trimmed !== "" && messageGroup) {
      result.push(messageGroup);
    }

    if (showServerFallback && state.activeFolderId) {
      const folderName = activeFolder?.name ?? "current folder";
      result.push({
        value: "Search",
        items: [
          {
            id: "__search__",
            searchText: `search ${folderName} ${trimmed}`,
            alwaysMatch: true,
            onSelect: () => {
              actions.setPane("list");
              actions.search({ q: trimmed, unread: false, hasAttachments: false });
            },
            render: () => (
              <>
                <Search aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">
                  Search {folderName} for “{trimmed}”
                </span>
                <CommandShortcut>
                  <CornerDownLeft className="size-3.5" aria-hidden="true" />
                </CommandShortcut>
              </>
            ),
          },
        ],
      });
    }

    if (allFolders.length > 0) {
      const folderItems: PaletteItem[] = [
        {
          id: `folder:${ALL_MAIL_FOLDER_ID}`,
          searchText: "folder all mail unified everything",
          onSelect: () => actions.openFolder(ALL_MAIL_FOLDER_ID),
          render: () => (
            <>
              <Layers className="size-4" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">All Mail</span>
            </>
          ),
        },
        ...allFolders.map((folder) => {
          const pinned = state.favoriteFolderIds.includes(folder.id);
          const unread = folder.unread_count ?? 0;
          return {
            id: `folder:${folder.id}`,
            searchText: `folder ${folder.name} ${folder.path} ${folder.id}`,
            onSelect: () => actions.openFolder(folder.id),
            render: () => (
              <>
                <FolderKindIcon kind={folder.kind} active={folder.id === state.activeFolderId} />
                <span className="min-w-0 flex-1 truncate">
                  <span>{folder.name}</span>
                  {folder.path !== folder.name && (
                    <span className="ml-2 text-[11.5px] text-muted-foreground">{folder.path}</span>
                  )}
                </span>
                {pinned && <Star className="size-3.5 fill-primary text-primary" aria-hidden="true" />}
                {unread > 0 && (
                  <Badge variant="accent" aria-label={`${unread} unread`}>
                    {unread}
                  </Badge>
                )}
              </>
            ),
          };
        }),
      ];
      result.push({ value: "Folders & Labels", items: folderItems });
    }

    if (trimmed === "" && messageGroup) {
      result.push(messageGroup);
    }

    const actionItems: PaletteItem[] = [];

    if (state.toast?.undo) {
      actionItems.push({
        id: "action:undo",
        searchText: "action undo revert last move archive trash",
        onSelect: actions.undoToast,
        render: () => (
          <>
            <RotateCcw aria-hidden="true" />
            <span>Undo ({state.toast?.message})</span>
            <CommandShortcut>
              <Kbd>z</Kbd>
            </CommandShortcut>
          </>
        ),
      });
    }

    if (state.selectedMessageId) {
      const targetId = state.selectedMessageId;
      const canArchive = activeFolder?.kind !== "archive" && state.folders.some((f) => f.kind === "archive");
      if (canArchive) {
        actionItems.push({
          id: "action:archive",
          searchText: "action archive message done",
          onSelect: () => actions.archiveMessage(targetId),
          render: () => (
            <>
              <Archive aria-hidden="true" />
              <span>Archive message</span>
              <CommandShortcut>
                <Kbd>e</Kbd>
              </CommandShortcut>
            </>
          ),
        });
      }
      actionItems.push(
        {
          id: "action:move",
          searchText: "action move message folder file organize",
          onSelect: () => onMoveMessage(targetId),
          render: () => (
            <>
              <FolderInput aria-hidden="true" />
              <span>Move message to folder…</span>
              <CommandShortcut>
                <Kbd>m</Kbd>
              </CommandShortcut>
            </>
          ),
        },
        {
          id: "action:toggle-unread",
          searchText: "action mark read unread toggle status",
          onSelect: () => actions.toggleMessageUnread(targetId),
          render: () => (
            <>
              <MailOpen aria-hidden="true" />
              <span>Mark read / unread</span>
              <CommandShortcut>
                <Kbd>u</Kbd>
              </CommandShortcut>
            </>
          ),
        },
        {
          id: "action:delete",
          searchText: "action delete trash remove message",
          onSelect: () => actions.deleteMessage(targetId),
          render: () => (
            <>
              <Trash2 aria-hidden="true" />
              <span>Delete message</span>
              <CommandShortcut>
                <Kbd>#</Kbd>
              </CommandShortcut>
            </>
          ),
        },
      );
    }

    actionItems.push(
      {
        id: "action:refresh",
        searchText: "action refresh mailbox reload",
        onSelect: actions.refresh,
        render: () => (
          <>
            <RefreshCw aria-hidden="true" />
            <span>Refresh mailbox</span>
            <CommandShortcut>
              <Kbd>r</Kbd>
            </CommandShortcut>
          </>
        ),
      },
      {
        id: "action:unread",
        searchText: "action toggle unread only filter",
        onSelect: actions.toggleUnreadOnly,
        render: () => (
          <>
            <Mail aria-hidden="true" />
            <span>Toggle unread only</span>
            {state.unreadOnly && <Badge variant="accent">On</Badge>}
          </>
        ),
      },
      {
        id: "action:plain-text",
        searchText: "action toggle plain text html",
        onSelect: actions.togglePlainText,
        render: () => (
          <>
            <FileText aria-hidden="true" />
            <span>Toggle plain text / HTML</span>
            {state.preferPlainText && <Badge variant="accent">Plain</Badge>}
          </>
        ),
      },
      {
        id: "action:sidebar",
        searchText: "action toggle sidebar navigation",
        onSelect: onToggleSidebar,
        render: () => (
          <>
            <PanelLeft aria-hidden="true" />
            <span>Toggle sidebar</span>
            <CommandShortcut>
              <Kbd>⌘B</Kbd>
            </CommandShortcut>
          </>
        ),
      },
    );

    if (activeFolder) {
      actionItems.push({
        id: "action:pin",
        searchText: `action ${activePinned ? "unpin" : "pin"} favorite ${activeFolder.name}`,
        onSelect: () => actions.toggleFavorite(activeFolder.id),
        render: () => (
          <>
            <Star className={activePinned ? "fill-primary text-primary" : undefined} aria-hidden="true" />
            <span>
              {activePinned ? "Unpin" : "Pin"} {activeFolder.name}
            </span>
          </>
        ),
      });
    }

    if (activeDetail?.conversation_id) {
      actionItems.push({
        id: "action:thread",
        searchText: "action toggle thread conversation",
        onSelect: () => actions.togglePanel("thread"),
        render: () => (
          <>
            <MessageSquare aria-hidden="true" />
            <span>Toggle thread</span>
            <CommandShortcut>
              <Kbd>t</Kbd>
            </CommandShortcut>
          </>
        ),
      });
    }

    if (activeDetail?.has_attachments) {
      actionItems.push({
        id: "action:attachments",
        searchText: "action toggle attachments files",
        onSelect: () => actions.togglePanel("attachments"),
        render: () => (
          <>
            <Paperclip aria-hidden="true" />
            <span>Toggle attachments</span>
            <CommandShortcut>
              <Kbd>a</Kbd>
            </CommandShortcut>
          </>
        ),
      });
    }

    if (canLoadRemote) {
      actionItems.push({
        id: "action:remote-images",
        searchText: "action load remote images",
        onSelect: actions.allowRemoteImages,
        render: () => (
          <>
            <ImageOff aria-hidden="true" />
            <span>Load remote images</span>
          </>
        ),
      });
    }

    actionItems.push({
      id: "action:shortcuts",
      searchText: "action keyboard shortcuts help",
      onSelect: onOpenShortcuts,
      render: () => (
        <>
          <Keyboard aria-hidden="true" />
          <span>Keyboard shortcuts</span>
          <CommandShortcut>
            <Kbd>?</Kbd>
          </CommandShortcut>
        </>
      ),
    });

    result.push({ value: "Actions", items: actionItems });
    return result;
  }, [
    trimmed,
    showServerFallback,
    matchedMessages,
    state.activeFolderId,
    state.selectedMessageId,
    state.toast,
    state.folders,
    state.favoriteFolderIds,
    state.unreadOnly,
    state.preferPlainText,
    activeFolder,
    activePinned,
    allFolders,
    activeDetail,
    canLoadRemote,
    actions,
    onToggleSidebar,
    onOpenShortcuts,
    onMoveMessage,
  ]);

  const runAndClose = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => onOpenChange(next)}
      title="Command palette"
      description="Search all emails, folders, or run commands."
    >
      <CommandRoot
        inline
        open
        autoHighlight="always"
        items={groups}
        value={query}
        onValueChange={(next, details) => {
          if (details.reason === "item-press") return;
          setQuery(next);
        }}
        itemToStringValue={(item: PaletteItem) => item.searchText}
        filter={matchesQuery}
      >
        <CommandInput
          placeholder={
            state.indexStatus === "ready"
              ? `Search ${state.indexedCount.toLocaleString()} emails, folders, or commands…`
              : "Jump to a folder, message, or command…"
          }
          aria-label="Command palette"
          autoFocus
        />
        <CommandEmpty>No matching emails, folders, or commands.</CommandEmpty>
        <CommandList>
          {(group: PaletteGroup, groupIndex: number) => (
            <Fragment key={group.value}>
              {groupIndex > 0 && <CommandSeparator />}
              <CommandGroup items={group.items}>
                <CommandGroupLabel>{group.value}</CommandGroupLabel>
                <CommandCollection>
                  {(item: PaletteItem) => (
                    <CommandItem key={item.id} value={item} onClick={() => runAndClose(item.onSelect)}>
                      {item.render()}
                    </CommandItem>
                  )}
                </CommandCollection>
              </CommandGroup>
            </Fragment>
          )}
        </CommandList>
        {state.indexStatus === "loading" && (
          <div className="flex items-center gap-2 border-t border-border px-3.5 py-2 text-[11.5px] text-muted-foreground">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            <span>Caching all folders for instant search…</span>
          </div>
        )}
      </CommandRoot>
    </CommandDialog>
  );
}
