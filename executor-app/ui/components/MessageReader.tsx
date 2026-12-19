import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  FolderInput,
  ImageOff,
  Lock,
  Mail,
  MailOpen,
  MessageSquare,
  Moon,
  Paperclip,
  Sun,
  Trash2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState, type MouseEvent, type TouchEvent } from "react";
import type { Address, AttachmentInfo, MessageDetail } from "../schemas.js";
import { downloadKey, readerView, visibleItems, type MailActions, type MailState } from "../store.js";
import { formatBytes, formatCompactDate, formatFullDate, senderLabel } from "../utils.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";
import { Kbd } from "./ui/kbd.js";
import { Separator } from "./ui/separator.js";
import { Skeleton } from "./ui/skeleton.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.js";

interface Props {
  state: MailState;
  actions: MailActions;
  onMoveMessage: (messageId: string) => void;
  className: string;
}

const SWIPE_DISTANCE = 70;

function openExternalLink(event: MouseEvent<HTMLElement>) {
  const target = event.target instanceof Element ? event.target.closest("a") : null;
  if (!target) return;
  const href = target.getAttribute("href") ?? "";
  if (href.startsWith("#")) return;
  if (/^mailto:/i.test(href)) return;
  event.preventDefault();
  if (/^https?:\/\//i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
}

function Recipients({ detail }: { detail: MessageDetail }) {
  const [open, setOpen] = useState(false);
  const rows: [string, Address[]][] = [
    ["To", detail.to],
    ["Cc", detail.cc],
    ["Bcc", detail.bcc],
  ];
  const all = rows.flatMap(([, list]) => list);
  if (all.length === 0) return null;
  const first = all[0] ? senderLabel(all[0]) : "";
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-0.5 text-[12.5px] text-muted-foreground">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-sm transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          <span>
            to {first}
            {all.length > 1 ? ` +${all.length - 1}` : ""}
          </span>
          <ChevronDown
            className={`size-3.5 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md border border-border/70 bg-sidebar/60 px-3 py-2">
          {rows
            .filter(([, list]) => list.length > 0)
            .map(([label, list]) => (
              <div key={label} className="contents">
                <dt className="font-medium text-muted-foreground">{label}</dt>
                <dd className="break-all text-foreground/85">{list.map((a) => a.formatted || a.address).join(", ")}</dd>
              </div>
            ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ThreadPanel({ state, actions, detail }: { state: MailState; actions: MailActions; detail: MessageDetail }) {
  const load = detail.conversation_id ? state.threads.get(detail.conversation_id) : undefined;
  return (
    <motion.section
      key="thread-panel"
      aria-label="Thread"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="mb-6 overflow-hidden rounded-lg border border-border bg-card/75 shadow-2xs"
    >
      {(!load || load.status === "loading") && (
        <div className="space-y-2 p-3.5">
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-3.5 w-1/2" />
        </div>
      )}
      {load?.status === "error" && <p className="px-4 py-3 text-[12.5px] text-muted-foreground">{load.error.message}</p>}
      {load?.status === "ready" && (
        <>
          {load.value.older_omitted > 0 && (
            <p className="border-b border-border px-4 py-2 text-[11.5px] text-muted-foreground">
              {load.value.older_omitted} older messages not shown
            </p>
          )}
          <ul>
            {load.value.items.map((item) => {
              const current = item.id === detail.id;
              return (
                <li key={item.id} className="border-b border-border/70 last:border-b-0">
                  <button
                    type="button"
                    aria-current={current ? "true" : undefined}
                    onClick={() => actions.selectMessage(item.id, { keepPanel: true })}
                    className={`flex w-full items-baseline gap-3 px-4 py-2 text-left text-[12.5px] transition-colors ${
                      current ? "bg-accent text-accent-foreground" : "hover:bg-white/[0.04]"
                    }`}
                  >
                    <span className={`w-32 shrink-0 truncate ${item.unread ? "font-semibold" : ""}`}>
                      {senderLabel(item.sender)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.subject || "(no subject)"}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {formatCompactDate(item.received_at)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </motion.section>
  );
}

function AttachmentPanel({ state, actions, detail }: { state: MailState; actions: MailActions; detail: MessageDetail }) {
  const load = state.attachments.get(detail.id);
  const row = (attachment: AttachmentInfo) => {
    const download = state.downloads.get(downloadKey(detail.id, attachment.index));
    return (
      <li key={attachment.index} className="flex items-center gap-3 border-b border-border/70 px-4 py-2.5 last:border-b-0">
        <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-foreground">
            <bdi>{attachment.name}</bdi>
          </span>
          <span className="block text-[11.5px] text-muted-foreground">
            {[formatBytes(attachment.size), attachment.mime_type].filter(Boolean).join(" · ")}
            {download?.status === "error" && <span className="text-destructive"> · {download.error.message}</span>}
            {attachment.error && <span className="text-destructive"> · {attachment.error}</span>}
          </span>
        </span>
        <Button
          variant="outline"
          size="xs"
          onClick={() => actions.downloadAttachment(detail.id, attachment)}
          disabled={download?.status === "loading" || attachment.error !== null}
          aria-label={`Download ${attachment.name}`}
        >
          <Download className="size-3" aria-hidden="true" />
          <span>{download?.status === "loading" ? "Downloading…" : "Download"}</span>
        </Button>
      </li>
    );
  };
  return (
    <motion.section
      key="attachments-panel"
      aria-label="Attachments"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="mb-6 overflow-hidden rounded-lg border border-border bg-card/75 shadow-2xs"
    >
      {(!load || load.status === "loading") && (
        <div className="space-y-2 p-3.5">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {load?.status === "error" && <p className="px-4 py-3 text-[12.5px] text-muted-foreground">{load.error.message}</p>}
      {load?.status === "ready" &&
        (load.value.length === 0 ? (
          <p className="px-4 py-3 text-[12.5px] text-muted-foreground">No downloadable attachments.</p>
        ) : (
          <ul>{load.value.map(row)}</ul>
        ))}
    </motion.section>
  );
}

function ReaderBodySkeleton() {
  return (
    <div role="status" aria-label="Loading message" className="max-w-[44rem] space-y-3 pt-1">
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-11/12" />
      <Skeleton className="h-3.5 w-4/5" />
      <Skeleton className="h-3.5 w-9/12" />
      <div className="pt-3" />
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-2/3" />
    </div>
  );
}

function Body({ detail, plain, darkBody }: { detail: MessageDetail; plain: boolean; darkBody: boolean }) {
  if (plain || detail.body_html.trim() === "") {
    return <div className="mail-plain">{detail.body_text || "(empty message)"}</div>;
  }
  return (
    <div
      className={`mail-body ${darkBody ? "mail-body-dark" : "mail-body-paper"}`}
      onClick={openExternalLink}
      dangerouslySetInnerHTML={{ __html: detail.body_html }}
    />
  );
}

function inHorizontalScroll(target: EventTarget | null, boundary: Element): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== boundary) {
    if (node.scrollWidth > node.clientWidth + 1) return true;
    node = node.parentElement;
  }
  return false;
}

export function MessageReader({ state, actions, onMoveMessage, className }: Props) {
  const [darkBody, setDarkBody] = useState(false);
  const view = readerView(state);
  const activeFolder = state.folders.find((f) => f.id === state.activeFolderId);
  const inTrash = activeFolder?.kind === "trash";
  const inArchive = activeFolder?.kind === "archive";
  const hasArchive = state.folders.some((f) => f.kind === "archive");
  const items = visibleItems(state);
  const index = state.selectedMessageId ? items.findIndex((item) => item.id === state.selectedMessageId) : -1;
  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < items.length - 1;
  const touch = useRef<{ x: number; y: number } | null>(null);

  const onTouchStart = (event: TouchEvent<HTMLElement>) => {
    if (inHorizontalScroll(event.target, event.currentTarget)) {
      touch.current = null;
      return;
    }
    const point = event.touches[0];
    touch.current = point ? { x: point.clientX, y: point.clientY } : null;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = touch.current;
    const point = event.changedTouches[0];
    touch.current = null;
    if (!start || !point) return;
    const dx = point.clientX - start.x;
    const dy = point.clientY - start.y;
    if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return;
    if (dx < 0) actions.selectNextMessage();
    else if (hasPrev) actions.selectPrevMessage();
    else actions.setPane("list");
  };

  if (view.status === "empty") {
    return (
      <main aria-label="Reader" className={`min-h-0 min-w-0 flex-1 items-center justify-center bg-background ${className}`}>
        <div className="px-6 text-center text-muted-foreground">
          <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full border border-border bg-sidebar">
            <Mail className="size-4 text-muted-foreground" aria-hidden="true" />
          </div>
          <p className="text-[16px] font-medium tracking-tight text-foreground/85">Nothing selected</p>
          <p className="mt-1.5 flex items-center justify-center gap-1.5 text-[12.5px]">
            <span>Pick a message, or press</span>
            <Kbd>j</Kbd>
            <span>to start reading.</span>
          </p>
        </div>
      </main>
    );
  }

  const summary = view.status === "ready" ? undefined : view.summary;
  const detail = view.status === "ready" ? view.detail : undefined;
  const head = detail ?? summary;
  const articleKey = detail?.id ?? state.selectedMessageId ?? "message";
  const showBlockedBanner = Boolean(detail && view.status === "ready" && detail.has_remote_images && !view.remoteAllowed && !state.preferPlainText);

  return (
    <main
      aria-label="Reader"
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      className={`min-h-0 min-w-0 flex-1 flex-col bg-background ${className}`}
    >
      <div className="flex items-center gap-1 border-b border-border px-3 py-2 md:px-6">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => actions.setPane("list")}
          aria-label="Back to messages"
          className="md:hidden"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={actions.selectPrevMessage}
              disabled={!hasPrev}
              aria-label="Previous message"
            >
              <ChevronUp className="size-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <span>Previous message</span>
            <Kbd>k</Kbd>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={actions.selectNextMessage}
              disabled={!hasNext}
              aria-label="Next message"
            >
              <ChevronDown className="size-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <span>Next message</span>
            <Kbd>j</Kbd>
          </TooltipContent>
        </Tooltip>

        {state.selectedMessageId && (
          <div className="ml-1 flex items-center gap-1 border-l border-border pl-2">
            {hasArchive && !inArchive && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => state.selectedMessageId && actions.archiveMessage(state.selectedMessageId)}
                    aria-label="Archive message"
                  >
                    <Archive className="size-3.5" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <span>Archive</span>
                  <Kbd>e</Kbd>
                </TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => state.selectedMessageId && onMoveMessage(state.selectedMessageId)}
                  aria-label="Move to folder"
                  className="px-2"
                >
                  <FolderInput className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Move</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>Move to folder</span>
                <Kbd>m</Kbd>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => state.selectedMessageId && actions.toggleMessageUnread(state.selectedMessageId)}
                  aria-label={head?.unread ? "Mark as read" : "Mark as unread"}
                >
                  {head?.unread ? (
                    <MailOpen className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Mail className="size-3.5" aria-hidden="true" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>{head?.unread ? "Mark as read" : "Mark as unread"}</span>
                <Kbd>u</Kbd>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => state.selectedMessageId && actions.deleteMessage(state.selectedMessageId)}
                  aria-label={inTrash ? "Delete permanently" : "Delete message"}
                  className="hover:bg-destructive/15 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>{inTrash ? "Delete permanently" : "Move to Trash"}</span>
                <Kbd>#</Kbd>
              </TooltipContent>
            </Tooltip>
          </div>
        )}

        {detail && (
          <div className="ml-auto flex items-center gap-1.5">
            {detail.body_html.trim() !== "" && !state.preferPlainText && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={darkBody ? "accent" : "outline"}
                    size="icon-sm"
                    aria-pressed={darkBody}
                    aria-label={darkBody ? "Use light paper surface" : "Use dark surface"}
                    onClick={() => setDarkBody((prev) => !prev)}
                  >
                    {darkBody ? <Sun className="size-3.5" aria-hidden="true" /> : <Moon className="size-3.5" aria-hidden="true" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{darkBody ? "Switch email to paper canvas" : "Switch email to dark canvas"}</TooltipContent>
              </Tooltip>
            )}
            {detail.body_html.trim() !== "" && (
              <Button
                variant={state.preferPlainText ? "accent" : "outline"}
                size="sm"
                aria-pressed={state.preferPlainText}
                onClick={actions.togglePlainText}
              >
                <FileText className="size-3.5" aria-hidden="true" />
                <span>Plain text</span>
              </Button>
            )}
            {detail.conversation_id && (
              <Button
                variant={state.panel === "thread" ? "accent" : "outline"}
                size="sm"
                aria-pressed={state.panel === "thread"}
                onClick={() => actions.togglePanel("thread")}
              >
                <MessageSquare className="size-3.5" aria-hidden="true" />
                <span>Thread</span>
              </Button>
            )}
            {detail.has_attachments && (
              <Button
                variant={state.panel === "attachments" ? "accent" : "outline"}
                size="sm"
                aria-pressed={state.panel === "attachments"}
                aria-label={detail.attachment_count > 0 ? `Attachments (${detail.attachment_count})` : "Attachments"}
                onClick={() => actions.togglePanel("attachments")}
              >
                <Paperclip className="size-3.5" aria-hidden="true" />
                <span>Attachments</span>
                {detail.attachment_count > 0 && (
                  <Badge variant={state.panel === "attachments" ? "default" : "secondary"} className="px-1.5 py-0.5 text-[10.5px]">
                    {detail.attachment_count}
                  </Badge>
                )}
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="mail-scroll min-h-0 flex-1 overflow-y-auto">
        <AnimatePresence mode="wait" initial={false}>
          <motion.article
            key={articleKey}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.14, ease: "easeOut" }}
            className="mx-auto max-w-[46rem] px-5 pt-8 pb-16 md:px-10"
          >
            <h1 className="text-[22px] font-semibold leading-snug tracking-[-0.02em] text-foreground md:text-[25px]">
              {head?.subject || "(no subject)"}
            </h1>
            {head && (
              <>
                <div className="mt-4 mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                  <div className="min-w-0">
                    <p className="text-[14px]">
                      <span className="font-semibold text-foreground">{senderLabel(head.sender)}</span>{" "}
                      <span className="text-[12.5px] text-muted-foreground">{head.sender.address}</span>
                    </p>
                    {detail && <Recipients key={detail.id} detail={detail} />}
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
                    {head.e2e && (
                      <Badge variant="accent">
                        <Lock className="size-3" aria-hidden="true" />
                        <span>End-to-end encrypted</span>
                      </Badge>
                    )}
                    <time className="font-mono text-[11.5px] tabular-nums" dateTime={head.received_at ?? undefined}>{formatFullDate(head.received_at)}</time>
                  </div>
                </div>
                <Separator className="mb-6" />
              </>
            )}

            {view.status === "loading" && <ReaderBodySkeleton />}
            {view.status === "error" && (
              <p className="text-[13px] text-muted-foreground">
                {view.error.message}{" "}
                <button
                  type="button"
                  onClick={() => state.selectedMessageId && actions.selectMessage(state.selectedMessageId, { keepPanel: true })}
                  className="font-medium text-primary underline underline-offset-2"
                >
                  Retry
                </button>
              </p>
            )}
            {detail && view.status === "ready" && (
              <>
                <AnimatePresence initial={false}>
                  {showBlockedBanner && (
                    <motion.div
                      key="blocked-images"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.15, ease: "easeOut" }}
                      className="mb-6 overflow-hidden"
                    >
                      <div className="flex items-center gap-3 rounded-lg border border-border bg-sidebar px-4 py-2.5 text-[12.5px] text-muted-foreground">
                        <ImageOff className="size-4 shrink-0" aria-hidden="true" />
                        <span className="flex-1">Remote images blocked</span>
                        <Button variant="outline" size="xs" onClick={actions.allowRemoteImages}>
                          Load images
                        </Button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                <AnimatePresence initial={false}>
                  {state.panel === "thread" && <ThreadPanel state={state} actions={actions} detail={detail} />}
                  {state.panel === "attachments" && <AttachmentPanel state={state} actions={actions} detail={detail} />}
                </AnimatePresence>

                {detail.body_truncated && (
                  <p className="mb-4 text-[12px] text-muted-foreground">
                    This message is long; only the beginning is shown.
                  </p>
                )}
                <Body detail={detail} plain={state.preferPlainText} darkBody={darkBody} />
              </>
            )}
          </motion.article>
        </AnimatePresence>
      </div>
    </main>
  );
}
