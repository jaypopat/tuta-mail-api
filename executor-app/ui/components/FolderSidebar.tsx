import { Keyboard, Mail, RefreshCw, Search, Star } from "lucide-react";
import type { ReactNode } from "react";
import type { Folder } from "../schemas.js";
import type { MailActions, MailState } from "../store.js";
import { FolderKindIcon } from "./CommandPalette.js";
import { Button } from "./ui/button.js";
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

interface Props {
  state: MailState;
  actions: MailActions;
  onOpenPalette: () => void;
  onOpenShortcuts: () => void;
}

function FolderRow({
  folder,
  active,
  pinned,
  indent,
  actions,
}: {
  folder: Folder;
  active: boolean;
  pinned: boolean;
  indent: boolean;
  actions: MailActions;
}) {
  const unread = folder.unread_count ?? 0;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        onClick={() => actions.openFolder(folder.id)}
        title={folder.path}
        style={indent ? { paddingLeft: `${0.625 + Math.min(folder.depth, 6) * 0.875}rem` } : undefined}
      >
        <FolderKindIcon
          kind={folder.kind}
          active={active}
          className={active ? "size-4 text-foreground" : "size-4 text-muted-foreground"}
        />
        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
        {unread > 0 && <SidebarMenuBadge aria-label={`${unread} unread`}>{unread}</SidebarMenuBadge>}
      </SidebarMenuButton>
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{title}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>{children}</SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function FolderSidebar({ state, actions, onOpenPalette, onOpenShortcuts }: Props) {
  const everything = [...state.folders, ...state.labels];
  const favorites = state.favoriteFolderIds
    .map((id) => everything.find((folder) => folder.id === id))
    .filter((folder): folder is Folder => folder !== undefined);

  const row = (folder: Folder, indent: boolean) => (
    <FolderRow
      key={folder.id}
      folder={folder}
      active={folder.id === state.activeFolderId}
      pinned={state.favoriteFolderIds.includes(folder.id)}
      indent={indent}
      actions={actions}
    />
  );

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
          {favorites.length > 0 && <Section title="Favorites">{favorites.map((folder) => row(folder, false))}</Section>}
          <Section title="Folders">{state.folders.map((folder) => row(folder, true))}</Section>
          {state.labels.length > 0 && <Section title="Labels">{state.labels.map((folder) => row(folder, false))}</Section>}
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
