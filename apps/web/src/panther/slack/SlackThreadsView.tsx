import { MessagesSquareIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

import { useReadMarks } from "./readState";
import type { SlackConversation } from "./slackApi";
import { useSlack } from "./slackContext";
import { buildStreamRows, compareTs, conversationTitle } from "./slackLogic";
import { useSlackSidebar } from "./slackSidebarStore";
import {
  EMPTY_LIST,
  EMPTY_SEARCH,
  THREADS,
  loadList,
  loadThreads,
  useSlackState,
} from "./slackStore";
import {
  hideThread,
  markThreadRead,
  refreshThreads,
  showThread,
  threadParticipants,
  threadReadKey,
  threadReadTs,
  threadsFromReplies,
  unreadReplies,
  type ThreadRef,
} from "./slackThreads";
import { ConversationIcon } from "./SlackAvatar";
import { SlackComposer } from "./SlackComposer";
import { SlackMessageRow } from "./SlackMessageRow";
import { PendingRow, StreamSkeleton } from "./SlackStream";

/** Slack shows the last two replies under the parent; unread ones beyond that show too, up to this. */
const TAIL_REPLIES = 2;
const MAX_UNREAD_TAIL = 5;
/** Cards this far below the screen start loading, so they're ready by the time you scroll to them. */
const PRELOAD_MARGIN = "800px 0px";

/** Slack's Threads view: one card per thread you've replied in, newest activity first. */
export function SlackThreadsView() {
  const search = useSlackState((state) => state.searches[THREADS] ?? EMPTY_SEARCH);
  const threads = threadsFromReplies(search.matches);
  // A string, so the view re-sorts only when a thread's newest reply changes.
  const activity = useSlackState((state) =>
    threads.map((thread) => state.lists[thread.key]?.messages.at(-1)?.ts ?? "").join(","),
  ).split(",");
  const latest = (index: number) => {
    const loaded = activity[index] ?? "";
    const mine = threads[index]!.myLatestTs;
    return loaded !== "" && compareTs(loaded, mine) > 0 ? loaded : mine;
  };
  const sorted = threads
    .map((thread, index) => ({ thread, latest: latest(index) }))
    .toSorted((a, b) => compareTs(b.latest, a.latest))
    .map(({ thread }) => thread);

  const loadIfIdle = useEffectEvent(() => {
    if (search.status === "idle") void loadThreads();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the Slack search when the view opens from a link or reload
  useEffect(() => loadIfIdle(), []);

  const refresh = () => {
    refreshThreads();
    void loadThreads();
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <h2 className="truncate font-semibold text-sm">Threads</h2>
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {search.status === "error" ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>Couldn't load your threads</EmptyTitle>
            <EmptyDescription>{search.error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : search.status !== "ready" && sorted.length === 0 ? (
        <StreamSkeleton />
      ) : sorted.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyMedia variant="icon">
              <MessagesSquareIcon />
            </EmptyMedia>
            <EmptyTitle>No threads yet</EmptyTitle>
            <EmptyDescription>
              Threads you reply in show up here. Slack doesn't list followed threads for personal
              connections, so this is based on your replies.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          {sorted.map((thread) => (
            <ThreadCard key={thread.key} thread={thread} />
          ))}
        </div>
      )}
    </div>
  );
}

function ThreadCard({ thread }: { readonly thread: ThreadRef }) {
  const { directory, openConversation } = useSlack();
  const list = useSlackState((state) => state.lists[thread.key] ?? EMPTY_LIST);
  const marks = useReadMarks();
  const hasDraft = useSlackSidebar((state) => state.prefs.drafts[thread.key] !== undefined);
  const [expanded, setExpanded] = useState(false);
  const [composing, setComposing] = useState(false);
  const [now] = useState(() => new Date());
  const ref = useRef<HTMLElement>(null);
  const { channel, threadTs } = thread;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the thread from Slack only while its card is near the screen
  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const target = { channel, threadTs };
    const observer = new IntersectionObserver(
      ([entry]) => (entry?.isIntersecting ? showThread(target) : hideThread(target)),
      { root: node.parentElement, rootMargin: PRELOAD_MARGIN },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      hideThread(target);
    };
  }, [channel, threadTs]);

  const me = directory.identity.user_id;
  const team = directory.identity.team_id;
  const conversation: SlackConversation =
    directory.conversationsById.get(channel) ?? thread.channelInfo;
  const title = conversationTitle(conversation, directory.users, me);
  const messages = list.messages;
  const [parent, ...replies] = messages;
  const readTs = threadReadTs(messages, me, marks[threadReadKey(team, thread)]);
  const unread = unreadReplies(messages, me, readTs);
  const tailLength = expanded
    ? replies.length
    : Math.max(TAIL_REPLIES, Math.min(unread, MAX_UNREAD_TAIL));
  const tail = replies.slice(-tailLength);
  const hidden = replies.length - tail.length;
  const rows = buildStreamRows(tail, {
    lastReadTs: unread > 0 && readTs !== undefined ? readTs : null,
    myUserId: me,
    now,
  });

  const markRead = () => {
    const newest = messages.at(-1)?.ts;
    if (newest !== undefined) markThreadRead(team, thread, newest);
  };
  const open = () => {
    markRead();
    openConversation(channel, threadTs, { threadTs, focusTs: null });
  };
  const contextBefore = (ts: string) => () =>
    messages.filter((message) => compareTs(message.ts, ts) < 0);

  return (
    <section
      ref={ref}
      aria-label={`Thread in ${title}`}
      className="mx-4 my-2 rounded-lg border bg-background"
    >
      <button
        type="button"
        onClick={open}
        className="flex w-full items-center gap-2 rounded-t-lg px-5 pt-3 pb-2 text-left outline-none hover:bg-muted/60 focus-visible:bg-muted/60"
      >
        <span className="grid size-5 shrink-0 place-items-center text-muted-foreground">
          <ConversationIcon conversation={conversation} users={directory.users} size="sm" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={cn("truncate text-sm", unread > 0 ? "font-bold" : "font-semibold")}>
              {title}
            </span>
            {unread > 0 ? (
              <span className="shrink-0 rounded-full bg-info px-1.5 font-semibold text-3xs text-white leading-4 tabular-nums">
                {unread} new
              </span>
            ) : null}
          </span>
          <span className="block truncate text-muted-foreground text-xs">
            {threadParticipants(messages, directory.users, me)}
          </span>
        </span>
      </button>

      {list.status === "error" && parent === undefined ? (
        <div className="flex items-center gap-2 px-5 pb-3 text-muted-foreground text-sm">
          <span className="min-w-0 flex-1 truncate">Couldn't load this thread: {list.error}</span>
          <Button size="xs" variant="outline" onClick={() => void loadList({ channel, threadTs })}>
            Retry
          </Button>
        </div>
      ) : parent === undefined ? (
        list.status === "ready" ? (
          <p className="px-5 pb-3 text-muted-foreground text-sm">
            This thread was deleted or isn't available.
          </p>
        ) : (
          <ThreadCardSkeleton />
        )
      ) : (
        <>
          <ParentMessage onOpen={open}>
            <SlackMessageRow
              channel={channel}
              message={parent}
              grouped={false}
              context={() => []}
              inThread
              focused={false}
              withDay
            />
          </ParentMessage>
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => {
                markRead();
                setExpanded(true);
              }}
              className="my-1 ml-17 cursor-pointer font-semibold text-info-foreground text-sm outline-none hover:underline focus-visible:underline"
            >
              Show {hidden} more {hidden === 1 ? "reply" : "replies"}
            </button>
          ) : null}
          {rows.map((row) =>
            row.kind === "unread" ? (
              <div
                key={row.key}
                role="separator"
                className="flex items-center gap-3 px-5 py-1 font-semibold text-destructive-foreground text-xs before:h-px before:flex-1 before:bg-destructive/50"
              >
                New
              </div>
            ) : row.kind === "message" ? (
              <SlackMessageRow
                key={row.key}
                channel={channel}
                message={row.message}
                grouped={row.grouped}
                context={contextBefore(row.message.ts)}
                inThread
                focused={false}
                withDay
              />
            ) : null,
          )}
          {list.pending.map((pending) => (
            <PendingRow key={pending.id} target={{ channel, threadTs }} pending={pending} />
          ))}
        </>
      )}

      <div className="px-4 pt-2 pb-3">
        {composing || hasDraft ? (
          <SlackComposer
            target={{ channel, threadTs }}
            placeholder="Reply…"
            autoFocus={composing}
          />
        ) : (
          <button
            type="button"
            onClick={() => setComposing(true)}
            className="flex h-10 w-full cursor-text items-center rounded-lg border bg-background px-3.5 text-left text-muted-foreground text-sm outline-none hover:border-muted-foreground/40 focus-visible:border-ring"
          >
            Reply…
          </button>
        )}
      </div>
    </section>
  );
}

/** Clicking the parent's body opens the thread, like the header; its own buttons and links still work. */
function ParentMessage({
  onOpen,
  children,
}: {
  readonly onOpen: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="cursor-pointer"
      onClick={(event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("button, a, input, textarea, [role=menu], [data-slot$=popup]")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        onOpen();
      }}
    >
      {children}
    </div>
  );
}

function ThreadCardSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4 px-5 pt-2 pb-3">
      {[0, 1].map((index) => (
        <div key={index} className="flex gap-3">
          <Skeleton shape="card" className="size-9 shrink-0" />
          <div className="flex min-w-0 max-w-xl flex-1 flex-col gap-2 pt-1">
            <Skeleton className="h-3 w-28" />
            <Skeleton className={index === 0 ? "h-3 w-4/5" : "h-3 w-1/2"} />
          </div>
        </div>
      ))}
    </div>
  );
}
