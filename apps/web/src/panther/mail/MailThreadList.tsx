import {
  ArchiveIcon,
  MailIcon,
  MailOpenIcon,
  MessageSquarePlusIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import { usePantherPanelHost } from "../panel/pantherRouter";
import type { GmailLabel, ThreadProgress } from "./gmailApi";
import { MailList, MailListRow } from "./MailList";
import { isUnread, type MailView, type ThreadSummary } from "./mailModel";
import { MailListEmpty } from "./MailStates";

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
  onLoadMore,
  onEditSearch,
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
  readonly onLoadMore: () => void;
  readonly onEditSearch: () => void;
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
  readonly onArchive: (thread: ThreadSummary) => void;
  readonly onTrash: (thread: ThreadSummary) => void;
  readonly onToggleRead: (thread: ThreadSummary) => void;
  readonly onAddToThread?: AddMailToThread | undefined;
}) {
  if (threads.length === 0) {
    return (
      <MailListEmpty
        {...emptyCopy(view)}
        onEditSearch={view.kind === "search" ? onEditSearch : undefined}
      />
    );
  }

  const activeLabelId = view.kind === "label" ? view.labelId : undefined;
  return (
    <div>
      <MailList label="Conversations">
        {threads.map((thread) => (
          <ThreadRow
            key={thread.id}
            thread={thread}
            labels={labels}
            activeLabelId={activeLabelId}
            onOpen={onOpen}
            onToggleStar={onToggleStar}
            onArchive={onArchive}
            onTrash={onTrash}
            onToggleRead={onToggleRead}
            onAddToThread={onAddToThread}
          />
        ))}
      </MailList>
      {hasMore ? (
        <LoadMoreSentinel key={threads.length} loading={loadingMore} onVisible={onLoadMore} />
      ) : null}
    </div>
  );
}

function RowAction({
  label,
  hint,
  pressed,
  destructive,
  onClick,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly pressed?: boolean;
  readonly destructive?: boolean;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={hint ?? label}
      side="left"
      render={
        <Button
          size="icon-sm"
          variant={destructive ? "ghost-destructive" : "ghost-muted"}
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

function ThreadRow({
  thread,
  labels,
  activeLabelId,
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
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
  readonly onArchive: (thread: ThreadSummary) => void;
  readonly onTrash: (thread: ThreadSummary) => void;
  readonly onToggleRead: (thread: ThreadSummary) => void;
  readonly onAddToThread?: AddMailToThread | undefined;
}) {
  const panel = usePantherPanelHost();
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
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

  const starLabel = starred ? "Unstar" : "Star";
  const readLabel = unread ? "Mark as read" : "Mark as unread";
  return (
    <MailListRow
      id={thread.id}
      sender={thread.participants}
      count={thread.messageCount}
      subject={thread.subject}
      snippet={thread.snippet}
      timestamp={thread.date}
      attachment={thread.hasAttachment}
      unread={unread}
      itemId={panel?.active !== false && thread.itemIds?.length ? thread.itemIds : null}
      onOpen={() => onOpen(thread)}
      metadata={
        rowLabels.length > 0 &&
        rowLabels.map((label) => (
          <Badge
            key={label.id}
            variant="secondary"
            className={rowLabels.length > 1 ? "max-w-[48%]" : "max-w-full"}
          >
            <SharedTooltipTrigger label={label.name} render={<span className="truncate" />}>
              {label.name}
            </SharedTooltipTrigger>
          </Badge>
        ))
      }
      quickActions={
        !progress && (
          <>
            {inInbox ? (
              <RowAction label="Archive" onClick={() => onArchive(thread)}>
                <ArchiveIcon />
              </RowAction>
            ) : null}
            <RowAction label={readLabel} onClick={() => onToggleRead(thread)}>
              {unread ? <MailOpenIcon /> : <MailIcon />}
            </RowAction>
            {trashed ? null : (
              <RowAction destructive label="Move to Trash" onClick={() => onTrash(thread)}>
                <Trash2Icon />
              </RowAction>
            )}
          </>
        )
      }
      actions={
        <div className="-me-1.5 flex items-center justify-end">
          {progress ? (
            <div className="flex items-center gap-1 text-muted-foreground text-xs tabular-nums">
              {progress.total > 0 && progress.loaded < progress.total ? (
                <span
                  role="progressbar"
                  aria-label="Loading conversation"
                  aria-valuenow={progress.loaded}
                  aria-valuemax={progress.total}
                >
                  {progress.loaded}/{progress.total}
                </span>
              ) : (
                <span role="status">{progress.total ? "Preparing…" : "Loading…"}</span>
              )}
              <RowAction
                label="Cancel loading conversation"
                onClick={() => request.current?.abort()}
              >
                <XIcon />
              </RowAction>
            </div>
          ) : onAddToThread ? (
            <div className="pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
              <RowAction
                label="Add conversation to thread"
                hint={`Add conversation to thread. ${NEW_THREAD_HINT}`}
                onClick={(event) => void handleClick(event.shiftKey)}
              >
                <MessageSquarePlusIcon className="text-info-foreground" />
              </RowAction>
            </div>
          ) : null}
          <RowAction label={starLabel} pressed={starred} onClick={() => onToggleStar(thread)}>
            <StarIcon className={cn(starred && "fill-warning text-warning")} />
          </RowAction>
        </div>
      }
    />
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
