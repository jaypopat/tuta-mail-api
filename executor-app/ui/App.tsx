import { AlertCircle, RotateCcw, X } from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CommandPalette } from "./components/CommandPalette.js";
import { FolderSidebar } from "./components/FolderSidebar.js";
import { MessageList } from "./components/MessageList.js";
import { MessageReader } from "./components/MessageReader.js";
import { MoveToFolderDialog } from "./components/MoveToFolderDialog.js";
import { ShortcutsModal } from "./components/ShortcutsModal.js";
import { Button } from "./components/ui/button.js";
import { Kbd } from "./components/ui/kbd.js";
import { SidebarProvider, useSidebar } from "./components/ui/sidebar.js";
import { TooltipProvider } from "./components/ui/tooltip.js";
import { useMailReader, type MailActions, type MailState } from "./store.js";
import type { MailTransport } from "./transport-contract.js";

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function handleEscape(state: MailState, actions: MailActions) {
  if (state.panel !== "none") actions.closePanel();
  else if (state.folderDrawerOpen) actions.setFolderDrawer(false);
  else if (state.search) actions.clearSearch();
  else if (state.pane === "reader") actions.setPane("list");
}

function FullScreen({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid h-full place-items-center bg-background p-6 text-center text-foreground">
      <div className="max-w-sm">
        <p className="text-[20px] font-semibold tracking-tight text-foreground">{title}</p>
        {children}
      </div>
    </div>
  );
}

function MailShell({ state, actions }: { state: MailState; actions: MailActions }) {
  const sidebar = useSidebar();
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [moveTargetId, setMoveTargetId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ state, showShortcuts, showPalette, moveTargetId, sidebar });
  latest.current = { state, showShortcuts, showPalette, moveTargetId, sidebar };

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat) return;

      const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
      const lower = event.key.toLowerCase();

      if (mod && lower === "k") {
        event.preventDefault();
        setShowShortcuts(false);
        setMoveTargetId(null);
        setShowPalette((prev) => !prev);
        return;
      }

      if (mod && lower === "b") {
        event.preventDefault();
        latest.current.sidebar.toggleSidebar();
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const {
        state: current,
        showShortcuts: modalOpen,
        showPalette: paletteOpen,
        moveTargetId: moving,
      } = latest.current;
      if (paletteOpen || moving !== null) return;

      if (isTyping(event.target)) {
        if (event.key === "Escape") (event.target as HTMLElement).blur();
        return;
      }

      if (modalOpen) {
        if (event.key === "Escape" || event.key === "?") {
          event.preventDefault();
          setShowShortcuts(false);
        }
        return;
      }

      const commands: Record<string, () => void> = {
        j: actions.selectNextMessage,
        k: actions.selectPrevMessage,
        "/": () => {
          if (current.pane === "reader") actions.setPane("list");
          setTimeout(() => searchRef.current?.focus(), 0);
        },
        g: () => {
          setShowShortcuts(false);
          setShowPalette(true);
        },
        m: () => {
          if (current.selectedMessageId) setMoveTargetId(current.selectedMessageId);
        },
        e: () => {
          if (current.selectedMessageId) actions.archiveMessage(current.selectedMessageId);
        },
        u: () => {
          if (current.selectedMessageId) actions.toggleMessageUnread(current.selectedMessageId);
        },
        z: () => {
          if (current.toast?.undo) actions.undoToast();
        },
        "#": () => {
          if (current.selectedMessageId) actions.deleteMessage(current.selectedMessageId);
        },
        Delete: () => {
          if (current.selectedMessageId) actions.deleteMessage(current.selectedMessageId);
        },
        r: actions.refresh,
        t: () => actions.togglePanel("thread"),
        a: () => actions.togglePanel("attachments"),
        Escape: () => handleEscape(current, actions),
        "?": () => setShowShortcuts(true),
      };
      const command = commands[event.key];
      if (!command) return;
      event.preventDefault();
      command();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {state.error && (
        <div
          role="alert"
          className="flex items-center gap-2.5 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-[12.5px] text-amber-200"
        >
          <AlertCircle className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="flex-1">{state.error.message} Showing what was already loaded.</span>
          <button type="button" onClick={actions.retry} className="font-medium underline underline-offset-2 hover:text-amber-100">
            Retry
          </button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={actions.dismissError}
            aria-label="Dismiss"
            className="size-6 text-amber-200/75 hover:bg-amber-400/15 hover:text-amber-100"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <FolderSidebar
          state={state}
          actions={actions}
          onOpenPalette={() => setShowPalette(true)}
          onOpenShortcuts={() => setShowShortcuts(true)}
        />
        <MessageList
          state={state}
          actions={actions}
          searchRef={searchRef}
          onOpenPalette={() => setShowPalette(true)}
          onMoveMessage={(id) => setMoveTargetId(id)}
          className={state.pane === "reader" ? "hidden md:flex" : "flex"}
        />
        <MessageReader
          state={state}
          actions={actions}
          onMoveMessage={(id) => setMoveTargetId(id)}
          className={state.pane === "list" ? "hidden md:flex" : "flex"}
        />
      </div>

      <CommandPalette
        open={showPalette}
        onOpenChange={setShowPalette}
        state={state}
        actions={actions}
        onToggleSidebar={sidebar.toggleSidebar}
        onOpenShortcuts={() => setShowShortcuts(true)}
        onMoveMessage={(id) => setMoveTargetId(id)}
      />
      <MoveToFolderDialog
        messageId={moveTargetId}
        onClose={() => setMoveTargetId(null)}
        state={state}
        onSelectFolder={actions.moveMessage}
        onCreateAndMove={(name, id) => void actions.createFolder(name, { moveMessageId: id })}
      />
      <ShortcutsModal open={showShortcuts} onOpenChange={setShowShortcuts} />

      <AnimatePresence>
        {state.toast && (
          <motion.div
            key={state.toast.id}
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="fixed right-4 bottom-4 z-50 flex items-center gap-2.5 rounded-lg border border-white/10 bg-popover/95 px-3.5 py-2.5 text-[13px] text-foreground shadow-[0_16px_48px_rgba(0,0,0,0.65)] backdrop-blur-xl"
          >
            <span>{state.toast.message}</span>
            {state.toast.undo && (
              <Button variant="secondary" size="xs" onClick={actions.undoToast} className="gap-1.5">
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>Undo</span>
                <Kbd>z</Kbd>
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={actions.dismissToast}
              aria-label="Dismiss notification"
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function App({ transport }: { transport: MailTransport }) {
  const { state, actions } = useMailReader(transport);

  if (state.boot === "loading" && state.folders.length === 0) {
    return <FullScreen title="Opening your mailbox…" />;
  }
  if (state.boot === "error") {
    const accountMissing = state.error?.kind === "account_required";
    return (
      <FullScreen title={accountMissing ? "Connect your mailbox" : "Mail is unavailable"}>
        <p className="mt-2 text-[13.5px] leading-relaxed text-muted-foreground">
          {accountMissing
            ? "Connect your Tuta Mail API account in Executor to open your mailbox."
            : (state.error?.message ?? "The mail service could not be reached.")}
        </p>
        <Button variant="outline" onClick={actions.retry} className="mt-5">
          {accountMissing ? "I've connected it" : "Try again"}
        </Button>
      </FullScreen>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={250}>
        <SidebarProvider openMobile={state.folderDrawerOpen} onOpenMobileChange={actions.setFolderDrawer}>
          <MailShell state={state} actions={actions} />
        </SidebarProvider>
      </TooltipProvider>
    </MotionConfig>
  );
}
