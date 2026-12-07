import { LegendList } from "@legendapp/list/react";
import {
  AtSignIcon,
  BellIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Toggle } from "~/components/ui/toggle";
import { cn } from "~/lib/utils";

import { markKey, useReadMarks } from "./readState";
import {
  activityText,
  buildActivity,
  filterActivity,
  type ActivityItem,
  type ActivityTab,
} from "./slackActivity";
import type { SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { compareTs, conversationTitle, dayLabel, messageAuthor, tsToDate } from "./slackLogic";
import { useSlackSidebar } from "./slackSidebarStore";
import {
  EMPTY_SEARCH,
  MENTIONS,
  THREADS,
  loadMentions,
  loadThreads,
  markMentionsSeen,
  useSlackState,
} from "./slackStore";
import {
  hideThread,
  refreshThreads,
  showThread,
  threadReadKey,
  threadReadTs,
  threadsFromReplies,
} from "./slackThreads";
import { useSlackUserGroups } from "./slackUserGroups";
import { SlackAvatar } from "./SlackAvatar";
import { formatTime } from "./SlackMessageRow";
import { SlackMrkdwn } from "./SlackMrkdwn";
import { StreamSkeleton } from "./SlackStream";
import { SlackTabs } from "./SlackTabs";
import { useVisibleInterval } from "./useVisibleInterval";

/** Your most recent threads whose replies Activity loads; the Threads view has the rest. */
const THREAD_ROWS = 8;
const MAX_ITEMS = 200;
const THREAD_REFRESH_MS = 120_000;

// Kept for the session, so coming back to Activity shows the same tab and filter.
let lastTab: ActivityTab = "all";
let lastUnreadsOnly = false;

const EMPTY_COPY: Readonly<Record<ActivityTab, string>> = {
  all: "Mentions, direct messages and replies in your threads show up here.",
  dms: "New direct messages show up here.",
  mentions: "Mentions of you, your groups, @channel and @here show up here.",
  threads: "Replies in threads you're in show up here.",
};

type Row =
  | { readonly kind: "day"; readonly key: string; readonly label: string }
  | { readonly kind: "item"; readonly key: string; readonly item: ActivityItem };

/** Slack's Activity: mentions, direct messages and thread replies in one list, newest first. */
export function SlackActivityView() {
  const { directory } = useSlack();
  const marks = useReadMarks();
  const mentions = useSlackState((state) => state.searches[MENTIONS] ?? EMPTY_SEARCH);
  const threadSearch = useSlackState((state) => state.searches[THREADS] ?? EMPTY_SEARCH);
  const lists = useSlackState((state) => state.lists);
  const latestMessages = useSlackState((state) => state.latestMessages);
  const hidden = useSlackSidebar((state) => state.prefs.hidden);
  const groups = useSlackUserGroups();
  const [tab, setTab] = useState(lastTab);
  const [unreadsOnly, setUnreadsOnly] = useState(lastUnreadsOnly);
  const [now] = useState(() => new Date());

  const me = directory.identity.user_id;
  const team = directory.identity.team_id;
  const topThreads = threadsFromReplies(threadSearch.matches)
    .toSorted((a, b) => compareTs(b.myLatestTs, a.myLatestTs))
    .slice(0, THREAD_ROWS);

  const items = buildActivity({
    me,
    myGroups: new Set(
      groups.filter((group) => group.users?.includes(me) === true).map((group) => group.id),
    ),
    conversations: directory.conversationsById,
    hidden: new Set(hidden),
    mentions: mentions.matches,
    messages: [
      ...Object.entries(latestMessages).map(([channel, message]) => ({ channel, message })),
      ...Object.entries(lists).flatMap(([key, list]) => {
        const channel = key.split("/")[0]!;
        return list.messages.map((message) => ({ channel, message }));
      }),
    ],
    threads: topThreads.flatMap((thread) => {
      const messages = lists[thread.key]?.messages ?? [];
      return messages.length === 0
        ? []
        : [
            {
              channel: thread.channel,
              threadTs: thread.threadTs,
              messages,
              readTs: threadReadTs(messages, me, marks[threadReadKey(team, thread)]),
            },
          ];
    }),
    readTs: (channel, threadTs) =>
      marks[
        threadTs === null ? markKey(team, channel) : threadReadKey(team, { channel, threadTs })
      ],
  }).slice(0, MAX_ITEMS);
  const shown = filterActivity(items, tab, unreadsOnly);
  const unreadCounts = {
    dms: items.filter((item) => item.unread && item.kind === "dm").length,
    mentions: items.filter((item) => item.unread && item.kind === "mention").length,
    threads: items.filter((item) => item.unread && item.kind === "thread").length,
  };

  const rows: Row[] = [];
  let day = "";
  for (const item of shown) {
    const label = dayLabel(tsToDate(item.message.ts), now);
    if (label !== day) {
      day = label;
      rows.push({ kind: "day", key: `day:${label}`, label });
    }
    rows.push({ kind: "item", key: item.key, item });
  }

  const loadIfIdle = useEffectEvent(() => {
    if (mentions.status === "idle") void loadMentions();
    if (threadSearch.status === "idle") void loadThreads();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the Slack searches when Activity opens from a link or reload
  useEffect(() => loadIfIdle(), []);

  const threadKeys = topThreads.map((thread) => thread.key).join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads your recent threads' replies from Slack while Activity is open
  useEffect(() => {
    const targets = threadTargets(threadKeys);
    for (const target of targets) showThread(target);
    return () => {
      for (const target of targets) hideThread(target);
    };
  }, [threadKeys]);
  // Recently loaded threads are skipped, so this refetches each about once per interval.
  useVisibleInterval(() => {
    for (const target of threadTargets(threadKeys)) showThread(target);
  }, THREAD_REFRESH_MS);

  const newestMention = mentions.matches[0]?.ts;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the local "seen" mark (localStorage) that clears the sidebar's mention badge
  useEffect(() => {
    if (newestMention !== undefined) markMentionsSeen(newestMention);
  }, [newestMention]);

  const refresh = () => {
    void loadMentions();
    void loadThreads();
    refreshThreads();
  };
  const changeTab = (next: ActivityTab) => {
    lastTab = next;
    setTab(next);
  };
  const toggleUnreads = (pressed: boolean) => {
    lastUnreadsOnly = pressed;
    setUnreadsOnly(pressed);
  };
  const loading =
    items.length === 0 && (mentions.status === "loading" || mentions.status === "idle");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 px-4">
        <h2 className="truncate font-semibold text-sm">Activity</h2>
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      <div className="flex shrink-0 items-end gap-2 border-b px-2">
        <SlackTabs
          label="Activity"
          value={tab}
          onChange={changeTab}
          tabs={[
            { value: "all", label: "All" },
            {
              value: "dms",
              label: "DMs",
              icon: <MessageCircleIcon />,
              ...countOf(unreadCounts.dms),
            },
            {
              value: "mentions",
              label: "Mentions",
              icon: <AtSignIcon />,
              ...countOf(unreadCounts.mentions),
            },
            {
              value: "threads",
              label: "Threads",
              icon: <MessagesSquareIcon />,
              ...countOf(unreadCounts.threads),
            },
          ]}
        />
      </div>
      <div className="flex shrink-0 items-center gap-2 px-4 py-2">
        <Toggle
          size="sm"
          variant="outline"
          pressed={unreadsOnly}
          onPressedChange={toggleUnreads}
          aria-label="Show only unread activity"
        >
          Unreads
        </Toggle>
      </div>
      {mentions.status === "error" && items.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>Couldn't load your activity</EmptyTitle>
            <EmptyDescription>{mentions.error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : loading ? (
        <StreamSkeleton />
      ) : rows.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyMedia variant="icon">
              <BellIcon />
            </EmptyMedia>
            <EmptyTitle>{unreadsOnly ? "You're all caught up" : "Nothing here yet"}</EmptyTitle>
            <EmptyDescription>{EMPTY_COPY[tab]}</EmptyDescription>
            {unreadsOnly ? (
              <div className="mt-4 flex justify-center">
                <Button size="sm" variant="outline" onClick={() => toggleUnreads(false)}>
                  Show all activity
                </Button>
              </div>
            ) : null}
          </EmptyHeader>
        </Empty>
      ) : (
        <LegendList<Row>
          data={rows}
          keyExtractor={(row) => row.key}
          getItemType={(row) => row.kind}
          estimatedItemSize={96}
          className="h-full min-h-0 flex-1"
          renderItem={({ item: row }) =>
            row.kind === "day" ? (
              <h3 className="px-5 pt-4 pb-1 font-semibold text-sm">{row.label}</h3>
            ) : (
              <ActivityRow item={row.item} groups={groups} />
            )
          }
        />
      )}
    </div>
  );
}

const threadTargets = (keys: string) =>
  keys
    .split(",")
    .filter((key) => key !== "")
    .map((key) => {
      const [channel = "", threadTs = ""] = key.split("/");
      return { channel, threadTs };
    });

const countOf = (count: number) => (count > 0 ? { count } : {});

function ActivityRow({
  item,
  groups,
}: {
  readonly item: ActivityItem;
  readonly groups: ReturnType<typeof useSlackUserGroups>;
}) {
  const { directory, openConversation } = useSlack();
  const me = directory.identity.user_id;
  const author = messageAuthor(item.message, directory.users, directory.bots);
  const conversation = directory.conversationsById.get(item.channel);
  // conversationTitle already prefixes channels with #.
  const place = conversation
    ? conversationTitle(conversation, directory.users, me)
    : `#${item.channelName ?? "channel"}`;
  const via =
    item.via === null
      ? null
      : item.via.startsWith("@")
        ? item.via
        : `@${groups.find((group) => group.id === item.via)?.handle ?? "group"}`;
  const context =
    item.kind === "thread"
      ? `${item.newReplies > 1 ? `${item.newReplies} new replies` : "Reply"} in thread · ${place}`
      : item.kind === "dm"
        ? conversation?.is_mpim
          ? `Group message · ${place}`
          : "Direct message"
        : `Mention in ${place}${item.threadTs !== null ? " · in a thread" : ""}${via === null ? "" : ` · ${via}`}`;
  const open = () => {
    if (item.threadTs !== null) {
      openConversation(item.channel, item.threadTs, {
        threadTs: item.threadTs,
        focusTs: item.message.ts,
      });
    } else {
      openConversation(item.channel, item.message.ts);
    }
  };
  return (
    // The name's button stretches over the whole row, so links and mentions in the text stay
    // clickable without nesting buttons.
    <div className="relative flex w-full gap-3 border-b px-5 py-3 text-left hover:bg-muted/60 has-[button[data-open-activity]:focus-visible]:bg-muted/60">
      <SlackAvatar name={author.name} image={author.image} bot={author.isBot} />
      <span className="min-w-0 flex-1 text-sm">
        <span className="flex items-baseline gap-2">
          <button
            type="button"
            data-open-activity=""
            onClick={open}
            className={cn(
              "truncate outline-none after:absolute after:inset-0",
              item.unread ? "font-bold" : "font-semibold",
            )}
          >
            {author.name}
          </button>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {formatTime(item.message.ts)}
          </span>
          <span className="flex-1" />
          {item.unread ? (
            <span className="size-2 shrink-0 self-center rounded-full bg-primary">
              <span className="sr-only">Unread</span>
            </span>
          ) : null}
        </span>
        <span className="block [&_a]:relative [&_button]:relative">
          <ActivitySnippet message={item.message} />
        </span>
        <span className="mt-1 flex items-center gap-1.5 text-muted-foreground text-xs">
          <ContextIcon kind={item.kind} />
          <span className="truncate">{context}</span>
        </span>
      </span>
    </div>
  );
}

function ActivitySnippet({ message }: { readonly message: SlackMessage }) {
  const text = activityText(message);
  const files = message.files?.length ?? 0;
  if (text === "" && files > 0) {
    return (
      <span className="block text-muted-foreground">
        {files === 1 ? "Shared a file" : `Shared ${files} files`}
      </span>
    );
  }
  return <SlackMrkdwn text={text} className="line-clamp-3 text-foreground/90" />;
}

function ContextIcon({ kind }: { readonly kind: ActivityItem["kind"] }) {
  const className = "size-3.5 shrink-0";
  if (kind === "dm") return <MessageCircleIcon className={className} />;
  if (kind === "thread") return <MessagesSquareIcon className={className} />;
  return <AtSignIcon className={className} />;
}
