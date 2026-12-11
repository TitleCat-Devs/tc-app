import { PaperclipIcon, StarIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { mailThreadItem, mailThreadKey } from "../selection/items";
import { SELECTED_ROW_CLASS, useSelectable } from "../selection/useSelectable";
import { SenderAvatar } from "./MailMessageView";
import {
  formatListDate,
  isUnread,
  listDateGroup,
  localeWeekStart,
  type MailView,
  type ThreadSummary,
} from "./mailModel";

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
      {Array.from({ length: 8 }, (_, index) => (
        <li key={index} className="flex gap-3 border-b px-3 py-3">
          <Skeleton shape="pill" className="size-8 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
            <Skeleton className="h-3.5 w-1/2" />
            <Skeleton className="h-3 w-4/5" />
            <Skeleton className="h-3 w-3/5" />
          </span>
        </li>
      ))}
    </ul>
  );
}

function groupByDate(threads: readonly ThreadSummary[], now: Date) {
  const weekStart = localeWeekStart();
  const groups: { label: string; threads: ThreadSummary[] }[] = [];
  for (const thread of threads) {
    const label = listDateGroup(thread.date, now, weekStart);
    const last = groups.at(-1);
    if (last?.label === label) last.threads.push(thread);
    else groups.push({ label, threads: [thread] });
  }
  return groups;
}

export function MailThreadList({
  view,
  threads,
  selectedId,
  hasMore,
  loadingMore,
  fetchedAt,
  onLoadMore,
  onOpen,
  onToggleStar,
}: {
  readonly view: MailView;
  readonly threads: readonly ThreadSummary[];
  readonly selectedId: string | undefined;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly fetchedAt: number;
  readonly onLoadMore: () => void;
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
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

  const now = new Date(fetchedAt);
  return (
    <div>
      {groupByDate(threads, now).map((group) => (
        <section key={group.threads[0]!.id} aria-label={group.label}>
          <h3 className="sticky top-0 z-10 border-b bg-background px-4 py-1.5 font-medium text-muted-foreground text-xs">
            {group.label}
          </h3>
          <ul>
            {group.threads.map((thread) => (
              <ThreadRow
                key={thread.id}
                thread={thread}
                now={now}
                selected={thread.id === selectedId}
                onOpen={onOpen}
                onToggleStar={onToggleStar}
              />
            ))}
          </ul>
        </section>
      ))}
      {hasMore ? (
        <LoadMoreSentinel key={threads.length} loading={loadingMore} onVisible={onLoadMore} />
      ) : null}
    </div>
  );
}

function ThreadRow({
  thread,
  now,
  selected,
  onOpen,
  onToggleStar,
}: {
  readonly thread: ThreadSummary;
  readonly now: Date;
  readonly selected: boolean;
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
}) {
  const unread = isUnread(thread.labelIds);
  const starred = thread.labelIds.includes("STARRED");
  const selectable = useSelectable(mailThreadKey(thread.id), () => mailThreadItem(thread));
  return (
    <li
      data-thread-id={thread.id}
      data-selected={selectable.selected ? "" : undefined}
      onClickCapture={selectable.onClickCapture}
      className={cn(
        "group relative border-b",
        selected
          ? "bg-accent before:absolute before:inset-y-0 before:start-0 before:w-0.5 before:bg-primary"
          : "hover:bg-accent/50",
        selectable.selected && SELECTED_ROW_CLASS,
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onOpen(thread)}
        className="flex w-full gap-3 py-2.5 ps-3 pe-10 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <SenderAvatar address={thread.avatar} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            {unread ? (
              <span className="size-1.5 shrink-0 rounded-full bg-primary">
                <span className="sr-only">Unread</span>
              </span>
            ) : null}
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                unread ? "font-semibold text-foreground" : "font-medium text-foreground/85",
              )}
            >
              {thread.participants}
              {thread.messageCount > 1 ? (
                <span className="ms-1 font-normal text-muted-foreground text-xs">
                  {thread.messageCount}
                </span>
              ) : null}
            </span>
            {thread.hasAttachment ? (
              <PaperclipIcon
                aria-label="Has attachments"
                className="size-3 shrink-0 text-muted-foreground"
              />
            ) : null}
            <span
              className={cn(
                "shrink-0 text-xs tabular-nums",
                unread ? "font-semibold text-foreground" : "text-muted-foreground",
              )}
            >
              {formatListDate(thread.date, now)}
            </span>
          </span>
          <span className={cn("truncate", unread ? "font-semibold" : "text-foreground/85")}>
            {thread.subject || "(no subject)"}
          </span>
          <span className="truncate text-muted-foreground text-xs">{thread.snippet}</span>
        </span>
      </button>
      <span className="absolute end-2 bottom-2">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={starred ? "Unstar" : "Star"}
          aria-pressed={starred}
          onClick={() => onToggleStar(thread)}
        >
          <StarIcon className={starred ? "fill-warning text-warning" : undefined} />
        </Button>
      </span>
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
