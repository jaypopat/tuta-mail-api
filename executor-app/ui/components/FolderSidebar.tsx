import { ChevronRight, Keyboard, Layers, Mail, RefreshCw, Search, Star } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { Folder } from "../schemas.js";
import { ALL_MAIL_FOLDER_ID, type MailActions, type MailState } from "../store.js";
import { FolderKindIcon } from "./CommandPalette.js";
import { Button } from "./ui/button.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";
import { Kbd } from "./ui/kbd.js";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "./ui/sidebar.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.js";

const COLLAPSED_KEY = "tuta-mail:collapsed:v1";

function loadCollapsedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string"));
  } catch {
    return new Set();
  }
}

function saveCollapsedIds(ids: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ids]));
  } catch {
    return;
  }
}

interface Props {
  state: MailState;
  actions: MailActions;
  onOpenPalette: () => void;
  onOpenShortcuts: () => void;
}

interface TreeNode {
  folder: Folder;
  children: TreeNode[];
}

function buildFolderTree(folders: Folder[]): TreeNode[] {
  const byId = new Map<string, TreeNode>();
  for (const folder of folders) {
    byId.set(folder.id, { folder, children: [] });
  }
  const roots: TreeNode[] = [];
  for (const folder of folders) {
    const node = byId.get(folder.id)!;
    const parent = folder.parent_id ? byId.get(folder.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function FolderRow({
  folder,
  active,
  pinned,
  actions,
  leading,
}: {
  folder: Folder;
  active: boolean;
  pinned: boolean;
  actions: MailActions;
  leading?: ReactNode;
}) {
  const unread = folder.unread_count ?? 0;
  return (
    <SidebarMenuItem>
      <div className="flex items-center">
        {leading}
        <SidebarMenuButton
          isActive={active}
          onClick={() => actions.openFolder(folder.id)}
          title={folder.path}
          className="flex-1"
        >
          <FolderKindIcon
            kind={folder.kind}
            active={active}
            className={active ? "size-4 text-foreground" : "size-4 text-muted-foreground"}
          />
          <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          {unread > 0 && <SidebarMenuBadge aria-label={`${unread} unread`}>{unread}</SidebarMenuBadge>}
        </SidebarMenuButton>
      </div>
      <SidebarMenuAction
        showOnHover={!pinned}
        onClick={() => actions.toggleFavorite(folder.id)}
        aria-label={pinned ? `Unpin ${folder.name}` : `Pin ${folder.name}`}
        aria-pressed={pinned}
      >
        <Star
          className={pinned ? "size-3.5 fill-primary text-primary" : "size-3.5"}
          aria-hidden="true"
        />
      </SidebarMenuAction>
    </SidebarMenuItem>
  );
}

function FolderTreeBranch({
  node,
  activeFolderId,
  favoriteIds,
  collapsedIds,
  onToggleCollapse,
  actions,
}: {
  node: TreeNode;
  activeFolderId: string | null;
  favoriteIds: string[];
  collapsedIds: Set<string>;
  onToggleCollapse: (id: string) => void;
  actions: MailActions;
}) {
  const { folder, children } = node;
  const active = folder.id === activeFolderId;
  const pinned = favoriteIds.includes(folder.id);

  if (children.length === 0) {
    return <FolderRow folder={folder} active={active} pinned={pinned} actions={actions} />;
  }

  const open = !collapsedIds.has(folder.id);
  return (
    <Collapsible open={open} onOpenChange={() => onToggleCollapse(folder.id)}>
      <FolderRow
        folder={folder}
        active={active}
        pinned={pinned}
        actions={actions}
        leading={
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-label={open ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
              className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
            >
              <ChevronRight
                className={`size-3.5 transition-transform duration-150 ${open ? "rotate-90" : ""}`}
                aria-hidden="true"
              />
            </button>
          </CollapsibleTrigger>
        }
      />
      <CollapsibleContent>
        <ul className="ml-3.5 space-y-0.5 border-l border-sidebar-border/80 pl-2 pt-0.5">
          {children.map((child) => (
            <FolderTreeBranch
              key={child.folder.id}
              node={child}
              activeFolderId={activeFolderId}
              favoriteIds={favoriteIds}
              collapsedIds={collapsedIds}
              onToggleCollapse={onToggleCollapse}
              actions={actions}
            />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function CollapsibleSection({
  id,
  title,
  collapsed,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  collapsed: boolean;
  onToggle: (id: string) => void;
  children: ReactNode;
}) {
  const open = !collapsed;
  return (
    <Collapsible open={open} onOpenChange={() => onToggle(id)}>
      <SidebarGroup>
        <SidebarGroupLabel className="p-0">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-label={title}
              className="flex w-full items-center gap-1 rounded px-2 py-1 text-left transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
            >
              <ChevronRight
                className={`size-3 shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`}
                aria-hidden="true"
              />
              <span>{title}</span>
            </button>
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu>{children}</SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

export function FolderSidebar({ state, actions, onOpenPalette, onOpenShortcuts }: Props) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => loadCollapsedIds());

  function toggleCollapsed(id: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveCollapsedIds(next);
      return next;
    });
  }

  const everything = useMemo(() => [...state.folders, ...state.labels], [state.folders, state.labels]);
  const favorites = useMemo(
    () =>
      state.favoriteFolderIds
        .map((id) => everything.find((folder) => folder.id === id))
        .filter((folder): folder is Folder => folder !== undefined),
    [state.favoriteFolderIds, everything],
  );

  const { customTree, systemFolders, allMailUnread } = useMemo(() => {
    const custom: Folder[] = [];
    const system: Folder[] = [];
    let unreadSum = 0;
    for (const folder of state.folders) {
      if (folder.kind !== "trash" && folder.kind !== "spam" && folder.kind !== "all") {
        unreadSum += folder.unread_count ?? 0;
      }
      if (folder.is_system) system.push(folder);
      else custom.push(folder);
    }
    return { customTree: buildFolderTree(custom), systemFolders: system, allMailUnread: unreadSum };
  }, [state.folders]);

  const allMailActive = state.activeFolderId === ALL_MAIL_FOLDER_ID;

  return (
    <Sidebar>
      <nav aria-label="Folders" className="flex h-full min-h-0 flex-col">
        <SidebarHeader>
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <span className="grid size-6 place-items-center rounded-md border border-white/10 bg-white/[0.06] text-primary">
                <Mail className="size-3.5" aria-hidden="true" />
              </span>
              <span className="text-[14.5px] font-semibold tracking-tight text-foreground">Tuta Mail</span>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={actions.refresh}
                  aria-label="Refresh mail"
                >
                  <RefreshCw className={`size-3.5 ${state.refreshingFolders ? "animate-spin" : ""}`} aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <span>Refresh</span>
                <Kbd>r</Kbd>
              </TooltipContent>
            </Tooltip>
          </div>

          <button
            type="button"
            onClick={onOpenPalette}
            aria-label="Open command palette"
            className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-card px-2.5 text-[12.5px] text-muted-foreground transition-colors hover:border-white/15 hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">Search / Jump…</span>
            <Kbd>⌘K</Kbd>
          </button>
        </SidebarHeader>

        <SidebarContent>
          <SidebarGroup className="pb-1">
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={allMailActive}
                    onClick={() => actions.openFolder(ALL_MAIL_FOLDER_ID)}
                    title="All Mail"
                  >
                    <Layers
                      className={allMailActive ? "size-4 text-foreground" : "size-4 text-muted-foreground"}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">All Mail</span>
                    {allMailUnread > 0 && (
                      <SidebarMenuBadge aria-label={`${allMailUnread} unread`}>{allMailUnread}</SidebarMenuBadge>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          {favorites.length > 0 && (
            <CollapsibleSection
              id="section:favorites"
              title="Favorites"
              collapsed={collapsedIds.has("section:favorites")}
              onToggle={toggleCollapsed}
            >
              {favorites.map((folder) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  active={folder.id === state.activeFolderId}
                  pinned
                  actions={actions}
                />
              ))}
            </CollapsibleSection>
          )}

          {customTree.length > 0 && (
            <CollapsibleSection
              id="section:folders"
              title="Folders"
              collapsed={collapsedIds.has("section:folders")}
              onToggle={toggleCollapsed}
            >
              {customTree.map((node) => (
                <FolderTreeBranch
                  key={node.folder.id}
                  node={node}
                  activeFolderId={state.activeFolderId}
                  favoriteIds={state.favoriteFolderIds}
                  collapsedIds={collapsedIds}
                  onToggleCollapse={toggleCollapsed}
                  actions={actions}
                />
              ))}
            </CollapsibleSection>
          )}

          {systemFolders.length > 0 && (
            <CollapsibleSection
              id="section:mailboxes"
              title="Mailboxes"
              collapsed={collapsedIds.has("section:mailboxes")}
              onToggle={toggleCollapsed}
            >
              {systemFolders.map((folder) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  active={folder.id === state.activeFolderId}
                  pinned={state.favoriteFolderIds.includes(folder.id)}
                  actions={actions}
                />
              ))}
            </CollapsibleSection>
          )}

          {state.labels.length > 0 && (
            <CollapsibleSection
              id="section:labels"
              title="Labels"
              collapsed={collapsedIds.has("section:labels")}
              onToggle={toggleCollapsed}
            >
              {state.labels.map((folder) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  active={folder.id === state.activeFolderId}
                  pinned={state.favoriteFolderIds.includes(folder.id)}
                  actions={actions}
                />
              ))}
            </CollapsibleSection>
          )}
        </SidebarContent>

        <SidebarFooter className="flex-col items-stretch gap-1.5">
          {state.indexStatus === "loading" && (
            <p className="flex items-center gap-1.5 px-2 text-[11px] text-muted-foreground">
              <span className="size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
              <span>Caching mailbox…</span>
            </p>
          )}
          {state.indexStatus === "ready" && (
            <p className="flex items-center gap-1.5 px-2 text-[11px] text-muted-foreground tabular-nums">
              <span className="size-1.5 rounded-full bg-primary/70" aria-hidden="true" />
              <span>{state.indexedCount.toLocaleString()} emails cached</span>
            </p>
          )}
          <Button
            variant="ghost"
            size="xs"
            onClick={onOpenShortcuts}
            className="w-full justify-between px-2 text-muted-foreground hover:text-foreground"
          >
            <span className="flex items-center gap-1.5">
              <Keyboard className="size-3.5" aria-hidden="true" />
              <span>Shortcuts</span>
            </span>
            <Kbd>?</Kbd>
          </Button>
        </SidebarFooter>
      </nav>
    </Sidebar>
  );
}
