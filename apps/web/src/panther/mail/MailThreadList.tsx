import { PaperclipIcon, StarIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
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
      {Array.from({ length: 8 }, (_, index) => (
        <li key={index} className="flex flex-col gap-2 border-b px-4 py-3">
          <Skeleton className="h-3.5 w-1/2" />
          <Skeleton className="h-3 w-4/5" />
          <Skeleton className="h-3 w-3/5" />
        </li>
      ))}
    </ul>
  );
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
    <ul aria-label="Conversations">
      {threads.map((thread) => {
        const unread = isUnread(thread.labelIds);
        const starred = thread.labelIds.includes("STARRED");
        const selected = thread.id === selectedId;
        return (
          <li
            key={thread.id}
            data-thread-id={thread.id}
            className={cn(
              "group relative border-b",
              selected ? "bg-primary/8" : "hover:bg-accent/60",
            )}
          >
            <button
              type="button"
              aria-current={selected ? "true" : undefined}
              onClick={() => onOpen(thread)}
              className="flex w-full flex-col gap-0.5 py-2.5 ps-4 pe-10 text-left text-sm outline-none focus-visible:bg-accent"
            >
              <span className="flex items-center gap-1.5">
                {unread ? (
                  <span aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-primary" />
                ) : null}
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    unread ? "font-semibold" : "font-medium",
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
              <span className={cn("truncate", unread ? "font-semibold" : undefined)}>
                {thread.subject || "(no subject)"}
              </span>
              <span className="truncate text-muted-foreground text-xs">{thread.snippet}</span>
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
      })}
      {hasMore ? (
        <LoadMoreSentinel key={threads.length} loading={loadingMore} onVisible={onLoadMore} />
      ) : null}
    </ul>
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
  const sentinel = useRef<HTMLLIElement>(null);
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
    <li ref={sentinel} className="flex justify-center py-4">
      {loading ? <Spinner /> : null}
    </li>
  );
}
