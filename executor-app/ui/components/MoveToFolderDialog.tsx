import { FolderPlus, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Folder } from "../schemas.js";
import type { MailState } from "../store.js";
import { FolderKindIcon } from "./CommandPalette.js";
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
} from "./ui/command.js";

type MoveOption =
  | { kind: "folder"; id: string; folder: Folder; searchText: string }
  | { kind: "create"; id: string; name: string; searchText: string; alwaysMatch: true };

interface FolderGroup {
  value: string;
  items: MoveOption[];
}

function matchesOption(option: MoveOption, rawQuery: string): boolean {
  if (option.kind === "create") return true;
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((token) => option.searchText.includes(token));
}

interface MoveToFolderDialogProps {
  messageId: string | null;
  onClose: () => void;
  state: MailState;
  onSelectFolder: (messageId: string, targetFolderId: string) => void;
  onCreateAndMove: (name: string, messageId: string) => void;
}

export function MoveToFolderDialog({
  messageId,
  onClose,
  state,
  onSelectFolder,
  onCreateAndMove,
}: MoveToFolderDialogProps) {
  const [query, setQuery] = useState("");
  const open = messageId !== null;

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const trimmed = query.trim();

  const groups = useMemo<FolderGroup[]>(() => {
    const movable = state.folders.filter(
      (folder) => !folder.is_label && folder.kind !== "all" && folder.id !== state.activeFolderId,
    );
    const favSet = new Set(state.favoriteFolderIds);
    const toOption = (folder: Folder): MoveOption => ({
      kind: "folder",
      id: `folder:${folder.id}`,
      folder,
      searchText: `${folder.name} ${folder.path} ${folder.kind}`.toLowerCase(),
    });

    const favorites = movable.filter((f) => favSet.has(f.id)).map(toOption);
    const custom = movable.filter((f) => !favSet.has(f.id) && !f.is_system).map(toOption);
    const system = movable.filter((f) => !favSet.has(f.id) && f.is_system).map(toOption);

    const out: FolderGroup[] = [];
    if (favorites.length > 0) out.push({ value: "Favorites", items: favorites });
    if (custom.length > 0) out.push({ value: "Folders", items: custom });
    if (system.length > 0) out.push({ value: "System", items: system });

    const exactExists =
      trimmed !== "" &&
      state.folders.some((f) => f.name.toLowerCase() === trimmed.toLowerCase());
    if (trimmed !== "" && !exactExists && trimmed.length <= 100) {
      out.push({
        value: "Create",
        items: [
          {
            kind: "create",
            id: `create:${trimmed}`,
            name: trimmed,
            searchText: `create folder ${trimmed.toLowerCase()}`,
            alwaysMatch: true,
          },
        ],
      });
    }
    return out;
  }, [state.folders, state.favoriteFolderIds, state.activeFolderId, trimmed]);

  const pick = (option: MoveOption) => {
    if (!messageId) return;
    onClose();
    if (option.kind === "create") onCreateAndMove(option.name, messageId);
    else onSelectFolder(messageId, option.folder.id);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Move to folder"
      description="Choose an existing folder or type a new name to create and move."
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
        itemToStringValue={(option: MoveOption) => option.searchText}
        filter={matchesOption}
      >
        <CommandInput placeholder="Move to folder, or type a new folder name…" aria-label="Move to folder" autoFocus />
        <CommandEmpty>No matching folders.</CommandEmpty>
        <CommandList>
          {(group: FolderGroup) => (
            <CommandGroup key={group.value} items={group.items}>
              <CommandGroupLabel>{group.value}</CommandGroupLabel>
              <CommandCollection>
                {(option: MoveOption) => {
                  if (option.kind === "create") {
                    return (
                      <CommandItem key={option.id} value={option} onClick={() => pick(option)}>
                        <FolderPlus aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">
                          Create folder “{option.name}” &amp; move here
                        </span>
                      </CommandItem>
                    );
                  }
                  const pinned = state.favoriteFolderIds.includes(option.folder.id);
                  return (
                    <CommandItem key={option.id} value={option} onClick={() => pick(option)}>
                      <FolderKindIcon kind={option.folder.kind} />
                      <span className="min-w-0 flex-1 truncate">
                        <span>{option.folder.name}</span>
                        {option.folder.path !== option.folder.name && (
                          <span className="ml-2 text-[11.5px] text-muted-foreground">{option.folder.path}</span>
                        )}
                      </span>
                      {pinned && <Star className="size-3.5 fill-primary text-primary" aria-hidden="true" />}
                    </CommandItem>
                  );
                }}
              </CommandCollection>
            </CommandGroup>
          )}
        </CommandList>
      </CommandRoot>
    </CommandDialog>
  );
}
