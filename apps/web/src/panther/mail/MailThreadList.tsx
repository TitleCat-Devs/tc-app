import {
  ArchiveIcon,
  EllipsisIcon,
  MailIcon,
  MailOpenIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import type { GmailLabel, ThreadProgress } from "./gmailApi";
import { MailList, MailListRow, MailRowAction } from "./MailList";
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
  const touch = useMediaQuery({ pointer: "coarse" });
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
            touch={touch}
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

function ThreadRow({
  thread,
  touch,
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
  readonly touch: boolean;
  readonly labels: ReadonlyMap<string, GmailLabel>;
  readonly activeLabelId: string | undefined;
  readonly onOpen: (thread: ThreadSummary) => void;
  readonly onToggleStar: (thread: ThreadSummary) => void;
  readonly onArchive: (thread: ThreadSummary) => void;
  readonly onTrash: (thread: ThreadSummary) => void;
  readonly onToggleRead: (thread: ThreadSummary) => void;
  readonly onAddToThread?: AddMailToThread | undefined;
}) {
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
  const star = (
    <MailRowAction label={starLabel} pressed={starred} onClick={() => onToggleStar(thread)}>
      <StarIcon className={cn(starred && "fill-warning text-warning")} />
    </MailRowAction>
  );
  const secondary = [
    inInbox && { label: "Archive", Icon: ArchiveIcon, run: () => onArchive(thread) },
    {
      label: unread ? "Mark as read" : "Mark as unread",
      Icon: unread ? MailOpenIcon : MailIcon,
      run: () => onToggleRead(thread),
    },
    !trashed && {
      label: activeLabelId === "DRAFT" ? "Discard draft" : "Move to Trash",
      Icon: Trash2Icon,
      run: () => onTrash(thread),
      destructive: true,
    },
  ].filter((action) => action !== false);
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
      itemId={thread.itemIds?.length ? thread.itemIds : null}
      onOpen={() => onOpen(thread)}
      metadata={
        rowLabels.length > 0 &&
        rowLabels.map((label) => (
          <span key={label.id} className="flex min-w-0 @max-4xl/threads:not-first:hidden">
            <Badge size="sm" variant="secondary" className="max-w-full">
              <SharedTooltipTrigger label={label.name} render={<span className="truncate" />}>
                {label.name}
              </SharedTooltipTrigger>
            </Badge>
          </span>
        ))
      }
      starred={starred}
      onAddToThread={
        onAddToThread
          ? (signal, newThread, progress) => onAddToThread(thread, signal, newThread, progress)
          : undefined
      }
      actions={
        touch ? (
          <>
            {star}
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="ghost-muted" aria-label="More actions" />}
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                {secondary.map(({ label, Icon, run, destructive }) => (
                  <MenuItem
                    key={label}
                    density="touch"
                    variant={destructive ? "destructive" : "default"}
                    onClick={run}
                  >
                    <Icon />
                    {label}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </>
        ) : (
          <>
            {secondary.map(({ label, Icon, run, destructive }) => (
              <MailRowAction key={label} label={label} destructive={!!destructive} onClick={run}>
                <Icon />
              </MailRowAction>
            ))}
            {star}
          </>
        )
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
      { rootMargin: "32px" },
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
