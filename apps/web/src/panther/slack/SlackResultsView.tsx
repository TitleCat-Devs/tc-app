import { LegendList } from "@legendapp/list/react";
import {
  ArrowLeftIcon,
  AtSignIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";

import type { SearchMatch } from "./slackApi";
import { useSlack } from "./slackContext";
import { dayLabel, threadTsFromPermalink, tsToDate, userDisplayName } from "./slackLogic";
import { EMPTY_SEARCH, useSlackState } from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";
import { formatTime } from "./SlackMessageRow";
import { SlackMrkdwn } from "./SlackMrkdwn";
import { StreamLoading } from "./SlackStream";

export type ResultsKind = "mentions" | "threads" | "search";

const COPY: Readonly<
  Record<ResultsKind, { readonly title: string; readonly empty: string; readonly icon: ReactNode }>
> = {
  mentions: {
    title: "Mentions",
    empty: "Nobody has mentioned you recently.",
    icon: <AtSignIcon />,
  },
  threads: {
    title: "Threads",
    empty:
      "Threads you reply in show up here. Slack doesn't list followed threads for personal connections, so this is based on your replies.",
    icon: <MessagesSquareIcon />,
  },
  search: { title: "Search", empty: "No messages match that search.", icon: <SearchIcon /> },
};

/** One row per thread for the Threads view: your newest reply in each. */
function latestPerThread(matches: ReadonlyArray<SearchMatch>) {
  const seen = new Set<string>();
  return matches.filter((match) => {
    const thread = `${match.channel?.id}/${threadTsFromPermalink(match.permalink) ?? match.ts}`;
    if (seen.has(thread)) return false;
    seen.add(thread);
    return true;
  });
}

function ResultRow({ match, now }: { readonly match: SearchMatch; readonly now: Date }) {
  const { directory, openConversation, openThread } = useSlack();
  const user = match.user ? directory.users.get(match.user) : undefined;
  const name = userDisplayName(user) ?? match.username ?? "Unknown";
  const channel = match.channel;
  const known = channel ? directory.conversationsById.get(channel.id) : undefined;
  const where = channel?.is_im
    ? "Direct message"
    : channel?.is_mpim
      ? "Group message"
      : `#${known?.name ?? channel?.name ?? "channel"}`;
  const threadTs = threadTsFromPermalink(match.permalink);
  const date = tsToDate(match.ts);
  const open = () => {
    if (!channel) return;
    if (threadTs !== null && threadTs !== match.ts) {
      openConversation(channel.id, threadTs);
      openThread(channel.id, threadTs, match.ts);
    } else {
      openConversation(channel.id, match.ts);
    }
  };
  return (
    <button
      type="button"
      onClick={open}
      className="flex w-full gap-3 border-b px-5 py-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
    >
      <SlackAvatar name={name} image={user?.profile?.image_48} />
      <span className="min-w-0 flex-1 text-sm">
        <span className="flex items-baseline gap-2">
          <span className="truncate font-semibold">{name}</span>
          <span className="truncate text-muted-foreground text-xs">
            {where}
            {threadTs !== null && threadTs !== match.ts ? " · in a thread" : ""}
          </span>
          <span className="ml-auto shrink-0 text-muted-foreground text-xs tabular-nums">
            {dayLabel(date, now)} {formatTime(match.ts)}
          </span>
        </span>
        <SlackMrkdwn text={match.text ?? ""} className="line-clamp-4 text-foreground/90" />
      </span>
    </button>
  );
}

export function SlackResultsView({
  kind,
  searchKey,
  onRefresh,
  onBack,
  onSeen,
}: {
  readonly kind: ResultsKind;
  readonly searchKey: string;
  readonly onRefresh: () => void;
  readonly onBack: () => void;
  /** Called with the newest result's ts while it's on screen, to mark mentions seen. */
  readonly onSeen?: (ts: string) => void;
}) {
  const search = useSlackState((state) => state.searches[searchKey] ?? EMPTY_SEARCH);
  const copy = COPY[kind];
  const matches = kind === "threads" ? latestPerThread(search.matches) : search.matches;
  const newest = search.matches[0]?.ts;
  const [now] = useState(() => new Date());

  const refreshIfIdle = useEffectEvent(() => {
    if (search.status === "idle") onRefresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the Slack search when the view is restored without results
  useEffect(() => refreshIfIdle(), []);

  const markSeen = useEffectEvent((ts: string) => onSeen?.(ts));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the local "seen" mark (localStorage) when newer results show
  useEffect(() => {
    if (newest !== undefined) markSeen(newest);
  }, [newest]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Back to conversations"
          className="md:hidden"
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <h2 className="truncate font-semibold text-sm">
          {kind === "search" && search.query ? `Results for “${search.query}”` : copy.title}
        </h2>
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={onRefresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {search.status === "error" ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>Search failed</EmptyTitle>
            <EmptyDescription>{search.error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : search.status !== "ready" ? (
        <StreamLoading />
      ) : matches.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyMedia variant="icon">{copy.icon}</EmptyMedia>
            <EmptyTitle>Nothing here</EmptyTitle>
            <EmptyDescription>{copy.empty}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <LegendList<SearchMatch>
          data={[...matches]}
          keyExtractor={(match) => `${match.channel?.id}-${match.ts}`}
          estimatedItemSize={88}
          className="h-full min-h-0 flex-1"
          renderItem={({ item }) => <ResultRow match={item} now={now} />}
        />
      )}
    </div>
  );
}
