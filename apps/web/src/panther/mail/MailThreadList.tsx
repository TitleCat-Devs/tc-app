import {
  ArchiveIcon,
  MailIcon,
  MailOpenIcon,
  MessageSquarePlusIcon,
  PaperclipIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import { ItemPresence } from "../links/ItemPresence";
import { usePantherPanelHost } from "../panel/pantherRouter";
import type { GmailLabel, ThreadProgress } from "./gmailApi";
import { formatListDate, isUnread, type MailView, type ThreadSummary } from "./mailModel";

function emptyCopy(view: MailView) {
  if (view.kind === "search")
    return { title: "No results", description: `Nothing matched “${view.q}”.` };
  switch (view.labelId) {
    case "INBOX":
      return { title: "Inbox zero", description: "Nothing left to read here." };
    case "DRAFT":
      return { title: "No drafts", description: "Drafts you save show up here." };
    case "SPAM":
      return { title: "No spam", description: "Nothing caught by Gmail's filters." };
    case "TRASH":
      return { title: "Trash is empty", description: "Gmail deletes trash after 30 days." };
    default:
      return { title: "No conversations", description: "Nothing in this folder yet." };
  }
}

export function MailThreadListSkeleton() {
  return (
    <ul aria-busy="true" aria-label="Loading conversations">
      {Array.from({ length: 12 }, (_, index) => (
        <li key={index} className="flex items-center gap-3 border-b px-3 py-2.5">
          <Skeleton shape="pill" className="size-4 shrink-0" />
          <Skeleton className="h-3.5 w-36 shrink-0" />
          <Skeleton className="h-3.5 flex-1" />
          <Skeleton className="h-3 w-12 shrink-0" />
        </li>
      ))}
    </ul>
  );
}

type AddMailToThread = (
  thread: ThreadSummary,
  signal: AbortSignal,
  newThread: boolean,
  onProgress: ThreadProgress,
) => Promise<void>;

export function MailThreadList({
  view,
  threads,
  labels,
  hasMore,
  loadingMore,
  fetchedAt,
  onLoadMore,
  onOpen,
  onToggleStar,
  onArchive,
  onTrash,
  onToggleRead,
  onAddToThread,
}: {
  readonly view: MailView;
  readonly threads: readonly ThreadSummary[];
  readonly labels: ReadonlyMap<string, GmailLabel>;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly fetchedAt: number;
  readonly onLoadMore: () => void;
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
  readonly onArchive: (thread: ThreadSummary) => void;
  readonly onTrash: (thread: ThreadSummary) => void;
  readonly onToggleRead: (thread: ThreadSummary) => void;
  readonly onAddToThread?: AddMailToThread | undefined;
}) {
  if (threads.length === 0) {
    const copy = emptyCopy(view);
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>{copy.title}</EmptyTitle>
          <EmptyDescription>{copy.description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const activeLabelId = view.kind === "label" ? view.labelId : undefined;
  const now = new Date(fetchedAt);
  return (
    <div>
      <ul aria-label="Conversations">
        {threads.map((thread) => (
          <ThreadRow
            key={thread.id}
            thread={thread}
            labels={labels}
            activeLabelId={activeLabelId}
            now={now}
            onOpen={onOpen}
            onToggleStar={onToggleStar}
            onArchive={onArchive}
            onTrash={onTrash}
            onToggleRead={onToggleRead}
            onAddToThread={onAddToThread}
          />
        ))}
      </ul>
      {hasMore ? (
        <LoadMoreSentinel key={threads.length} loading={loadingMore} onVisible={onLoadMore} />
      ) : null}
    </div>
  );
}

function AddEmailToThreadButton({
  unread,
  busy,
  onClick,
}: {
  readonly unread: boolean;
  readonly busy: boolean;
  readonly onClick: (newThread: boolean) => void;
}) {
  return (
    <div className="relative flex size-6 shrink-0 items-center justify-center">
      {unread ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none size-1.5 rounded-full bg-primary transition-opacity duration-100",
            busy ? "opacity-0" : "group-focus-within:opacity-0 group-hover:opacity-0",
          )}
        />
      ) : null}
      <SharedTooltipTrigger
        label={busy ? "Loading conversation…" : `Add conversation to thread. ${NEW_THREAD_HINT}`}
        side="right"
        render={
          <button
            type="button"
            aria-label="Add conversation to thread"
            disabled={busy}
            onClick={(event) => onClick(event.shiftKey)}
            className={cn(
              "absolute inset-0 inline-flex items-center justify-center rounded-md border shadow-xs transition-[opacity,background-color,border-color,color] duration-100 outline-none focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-info",
              busy
                ? "border-foreground/18 bg-background text-info opacity-100"
                : "pointer-events-none border-foreground/18 bg-background text-info opacity-0 hover:border-info/45 hover:bg-info/15 hover:text-info-foreground group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
            )}
          >
            {busy ? (
              <Spinner size="sm" tone="muted" />
            ) : (
              <MessageSquarePlusIcon className="size-3.5 shrink-0" />
            )}
          </button>
        }
      />
    </div>
  );
}

function ThreadRow({
  thread,
  labels,
  activeLabelId,
  now,
  onOpen,
  onToggleStar,
  onArchive,
  onTrash,
  onToggleRead,
  onAddToThread,
}: {
  readonly thread: ThreadSummary;
  readonly labels: ReadonlyMap<string, GmailLabel>;
  readonly activeLabelId: string | undefined;
  readonly now: Date;
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
  readonly onArchive: (thread: ThreadSummary) => void;
  readonly onTrash: (thread: ThreadSummary) => void;
  readonly onToggleRead: (thread: ThreadSummary) => void;
  readonly onAddToThread?: AddMailToThread | undefined;
}) {
  const panel = usePantherPanelHost();
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const busy = progress !== null;
  const request = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel a pending Gmail read when its row goes away
  useEffect(() => {
    if (panel?.active === false) return;
    return () => request.current?.abort();
  }, [panel?.active]);

  const handleClick = async (newThread: boolean) => {
    if (!onAddToThread || request.current || panel?.active === false) return;
    const controller = new AbortController();
    request.current = controller;
    setProgress({ loaded: 0, total: 0 });
    await onAddToThread(thread, controller.signal, newThread, (loaded, total) =>
      setProgress({ loaded, total }),
    );
    request.current = null;
    setProgress(null);
  };

  const unread = isUnread(thread.labelIds);
  const starred = thread.labelIds.includes("STARRED");
  const inInbox = thread.labelIds.includes("INBOX");
  const trashed = thread.labelIds.includes("TRASH");
  const rowLabels = thread.labelIds
    .filter((id) => id !== activeLabelId)
    .map((id) => labels.get(id))
    .filter((label): label is GmailLabel => label !== undefined && label.type === "user")
    .slice(0, 2);

  return (
    <li
      data-thread-id={thread.id}
      className={cn(
        "group flex items-center border-b transition-colors hover:bg-accent/50",
        unread ? "bg-card/60" : "bg-background",
      )}
    >
      <div className="flex shrink-0 items-center gap-0.5 ps-2">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={starred ? "Unstar" : "Star"}
          aria-pressed={starred}
          onClick={() => onToggleStar(thread)}
        >
          <StarIcon
            className={cn(
              "size-3.5",
              starred ? "fill-warning text-warning" : "text-muted-foreground/60",
            )}
          />
        </Button>
        {onAddToThread ? (
          <AddEmailToThreadButton
            unread={unread}
            busy={busy}
            onClick={(newThread) => void handleClick(newThread)}
          />
        ) : (
          <span
            aria-hidden
            className={cn(
              "mx-1.5 size-1.5 shrink-0 rounded-full",
              unread ? "bg-primary" : "bg-transparent",
            )}
          />
        )}
      </div>
      <button
        type="button"
        onClick={() => onOpen(thread)}
        className="flex min-w-0 flex-1 items-center gap-3 py-2 ps-1.5 pe-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:flex-col max-sm:items-stretch max-sm:gap-0.5"
      >
        <span className="flex min-w-0 shrink-0 items-center gap-1.5 sm:w-40 md:w-48">
          {unread ? <span className="sr-only">Unread</span> : null}
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              unread ? "font-semibold text-foreground" : "font-normal text-foreground/85",
            )}
          >
            {thread.participants}
            {thread.messageCount > 1 ? (
              <span className="ms-1 font-normal text-muted-foreground text-xs">
                {thread.messageCount}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums sm:hidden",
              busy && "hidden",
              unread ? "font-semibold text-foreground" : "text-muted-foreground",
            )}
          >
            {formatListDate(thread.date, now)}
          </span>
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {rowLabels.map((label) => (
            <Badge key={label.id} size="sm" variant="secondary" className="shrink-0">
              {label.name}
            </Badge>
          ))}
          <span className="min-w-0 flex-1 truncate">
            <span className={cn(unread ? "font-semibold text-foreground" : "text-foreground/90")}>
              {thread.subject || "(no subject)"}
            </span>
            {thread.snippet ? (
              <span className="text-muted-foreground"> - {thread.snippet}</span>
            ) : null}
          </span>
          {thread.hasAttachment ? (
            <PaperclipIcon
              aria-label="Has attachments"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
      </button>
      {thread.itemId && <ItemPresence itemId={thread.itemId} compact className="shrink-0 pe-3" />}
      {progress && (
        <div className="flex min-w-[88px] shrink-0 items-center justify-end gap-1 pe-3 text-muted-foreground text-xs tabular-nums">
          {progress.total > 0 && progress.loaded < progress.total ? (
            <>
              <span
                role="progressbar"
                aria-label="Loading conversation"
                aria-valuenow={progress.loaded}
                aria-valuemax={progress.total}
              >
                {progress.loaded}/{progress.total}
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Cancel loading conversation"
                title="Cancel loading conversation"
                onClick={() => request.current?.abort()}
              >
                <XIcon />
              </Button>
            </>
          ) : (
            <span role="status">{progress.total ? "Preparing…" : "Loading…"}</span>
          )}
        </div>
      )}
      <div
        className={cn("hidden w-[88px] shrink-0 items-center justify-end pe-3", !busy && "sm:flex")}
      >
        <span
          className={cn(
            "text-xs tabular-nums group-focus-within:hidden group-hover:hidden",
            unread ? "font-semibold text-foreground" : "text-muted-foreground",
          )}
        >
          {formatListDate(thread.date, now)}
        </span>
        <div className="hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
          {inInbox ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Archive"
              onClick={() => onArchive(thread)}
            >
              <ArchiveIcon />
            </Button>
          ) : null}
          {trashed ? null : (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Move to Trash"
              onClick={() => onTrash(thread)}
            >
              <Trash2Icon />
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={unread ? "Mark as read" : "Mark as unread"}
            onClick={() => onToggleRead(thread)}
          >
            {unread ? <MailOpenIcon /> : <MailIcon />}
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Remounted per page so a sentinel still in view after a short page asks for the next one. */
function LoadMoreSentinel({
  loading,
  onVisible,
}: {
  readonly loading: boolean;
  readonly onVisible: () => void;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const visible = useEffectEvent(onVisible);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pages in more threads when the end of the list scrolls into view
  useEffect(() => {
    const element = sentinel.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) visible();
      },
      { rootMargin: "400px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={sentinel} className="flex justify-center py-4">
      {loading ? <Spinner /> : null}
    </div>
  );
}
