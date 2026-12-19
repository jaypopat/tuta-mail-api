import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog.js";
import { Kbd } from "./ui/kbd.js";

const SHORTCUTS: [string, string][] = [
  ["⌘K", "Search & jump anywhere"],
  ["⌘B", "Toggle sidebar"],
  ["j", "Next message"],
  ["k", "Previous message"],
  ["e", "Archive message"],
  ["m", "Move message to folder"],
  ["u", "Mark read / unread"],
  ["#", "Delete / move to Trash"],
  ["z", "Undo last move or delete"],
  ["/", "Search this folder"],
  ["r", "Refresh"],
  ["t", "Toggle thread"],
  ["a", "Toggle attachments"],
  ["Esc", "Close panel, clear search, go back"],
  ["?", "Show shortcuts"],
];

export function ShortcutsModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel="Close shortcuts" className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Navigate folders, messages, and reader panels without leaving the keyboard.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[4.5rem_1fr] items-center gap-y-2 text-[13px]">
          {SHORTCUTS.map(([keys, label]) => (
            <div key={keys} className="contents">
              <dt>
                <Kbd>{keys}</Kbd>
              </dt>
              <dd className="text-foreground/85">{label}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
