import { LegendList } from "@legendapp/list/react";
import { useNavigate } from "@tanstack/react-router";
import {
  AtSignIcon,
  CalendarIcon,
  ChevronDownIcon,
  HashIcon,
  LinkIcon,
  MessagesSquareIcon,
  RefreshCwIcon,
  SearchIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { use, useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Group } from "~/components/ui/group";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSearchInput,
  MenuTrigger,
} from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";

import type { SearchMatch, SearchSort } from "./slackApi";
import { useSlack } from "./slackContext";
import {
  conversationTitle,
  dayLabel,
  threadTsFromPermalink,
  tsToDate,
  userDisplayName,
  userLabel,
} from "./slackLogic";
import {
  DATE_KEYS,
  datePresets,
  highlightPattern,
  searchModifiers,
  searchSnippet,
  searchTerms,
  toggleToken,
  withModifier,
  withoutToken,
  type SearchModifier,
} from "./slackSearchQuery";
import {
  EMPTY_SEARCH,
  loadMoreSearch,
  runSearch,
  useSlackState,
  type SearchState,
  type SlackDirectory,
} from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";
import { formatTime } from "./SlackMessageRow";
import { SlackMrkdwn } from "./SlackMrkdwn";
import { SearchHighlightContext } from "./SlackSearchHighlight";
import { StreamSkeleton } from "./SlackStream";

export type ResultsKind = "mentions" | "search";

const COPY: Readonly<
  Record<ResultsKind, { readonly title: string; readonly empty: string; readonly icon: ReactNode }>
> = {
  mentions: {
    title: "Mentions",
    empty: "Nobody has mentioned you recently.",
    icon: <AtSignIcon />,
  },
  search: { title: "Search", empty: "No messages match that search.", icon: <SearchIcon /> },
};

export interface MatchPlace {
  readonly kind: "im" | "mpim" | "channel";
  /** The other person in a direct message. */
  readonly partner: string | undefined;
  readonly name: string;
  readonly isPrivate: boolean;
  /** The parent's ts when the match is a thread reply. */
  readonly threadTs: string | null;
}

/** Where a search match was posted, named the way Slack's results and Sent list name it. */
export function matchPlace(match: SearchMatch, directory: SlackDirectory): MatchPlace {
  const channel = match.channel;
  const known = channel ? directory.conversationsById.get(channel.id) : undefined;
  const parent = threadTsFromPermalink(match.permalink);
  const threadTs = parent !== null && parent !== match.ts ? parent : null;
  const me = directory.identity.user_id;
  if (channel?.is_im || known?.is_im) {
    // For a DM, search returns the other person's ID as the channel name.
    const partner = known?.user ?? channel?.name;
    return {
      kind: "im",
      partner,
      name: userLabel(partner, directory.users),
      isPrivate: true,
      threadTs,
    };
  }
  if (channel?.is_mpim || known?.is_mpim) {
    return {
      kind: "mpim",
      partner: undefined,
      name: known ? conversationTitle(known, directory.users, me) : "Group message",
      isPrivate: true,
      threadTs,
    };
  }
  return {
    kind: "channel",
    partner: undefined,
    name: `#${known?.name ?? channel?.name ?? "channel"}`,
    isPrivate: known?.is_private ?? channel?.is_private ?? false,
    threadTs,
  };
}

/** Opens a match where it was posted, in its thread when it's a reply. */
export function useOpenMatch() {
  const { openConversation } = useSlack();
  return (match: SearchMatch, threadTs: string | null) => {
    const channel = match.channel?.id;
    if (channel === undefined) return;
    if (threadTs !== null) openConversation(channel, threadTs, { threadTs, focusTs: match.ts });
    else openConversation(channel, match.ts);
  };
}

function ResultRow({ match, now }: { readonly match: SearchMatch; readonly now: Date }) {
  const { directory } = useSlack();
  const openMatch = useOpenMatch();
  const highlight = use(SearchHighlightContext);
  const user = match.user ? directory.users.get(match.user) : undefined;
  const name = userDisplayName(user) ?? match.username ?? userLabel(match.user, directory.users);
  const place = matchPlace(match, directory);
  const where =
    place.kind === "im"
      ? `Direct message with ${match.user === place.partner ? "you" : place.name}`
      : place.name;
  return (
    // The name's button stretches over the whole row, so links and mentions in the text stay
    // clickable without nesting buttons.
    <div className="relative flex w-full gap-3 border-b px-5 py-3 text-left hover:bg-muted/60 has-[button[data-open-match]:focus-visible]:bg-muted/60">
      <SlackAvatar
        name={name}
        image={user?.profile?.image_48}
        bot={match.user === undefined || user?.is_bot === true}
      />
      <span className="min-w-0 flex-1 text-sm">
        <span className="flex items-baseline gap-2">
          <button
            type="button"
            data-open-match=""
            onClick={() => openMatch(match, place.threadTs)}
            className="truncate font-semibold outline-none after:absolute after:inset-0"
          >
            {name}
          </button>
          <span className="truncate text-muted-foreground text-xs">
            {place.threadTs === null ? where : `Thread in ${where}`}
          </span>
          <span className="ml-auto shrink-0 text-muted-foreground text-xs tabular-nums">
            {dayLabel(tsToDate(match.ts), now)} {formatTime(match.ts)}
          </span>
        </span>
        <SlackMrkdwn
          text={searchSnippet(match, highlight)}
          className="line-clamp-4 text-foreground/90 [&_a]:relative [&_button]:relative"
        />
      </span>
    </div>
  );
}

/** Loads the next page as the list nears its end; Slack caps search at 100 pages. */
export function ResultsFooter({
  search,
  searchKey,
}: {
  readonly search: SearchState;
  readonly searchKey: string;
}) {
  if (search.loadingMore) {
    return (
      <div className="flex justify-center py-4">
        <Spinner size="md" tone="muted" />
      </div>
    );
  }
  if (search.page < search.pages) {
    return (
      <div className="flex items-center justify-center gap-2 py-4 text-muted-foreground text-xs">
        {search.moreError === null ? null : <span>Couldn't load more results.</span>}
        <Button size="xs" variant="outline" onClick={() => void loadMoreSearch(searchKey)}>
          {search.moreError === null ? "Load more" : "Try again"}
        </Button>
      </div>
    );
  }
  return <div className="h-3" />;
}

export function SlackResultsView({
  kind,
  searchKey,
  query,
  onRefresh,
  onSeen,
}: {
  readonly kind: ResultsKind;
  readonly searchKey: string;
  /** The search this view shows; a different stored query is refetched. */
  readonly query: string | null;
  readonly onRefresh: () => void;
  /** Called with the newest result's ts while it's on screen, to mark mentions seen. */
  readonly onSeen?: (ts: string) => void;
}) {
  const search = useSlackState((state) => state.searches[searchKey] ?? EMPTY_SEARCH);
  const copy = COPY[kind];
  const newest = search.matches[0]?.ts;
  const [now] = useState(() => new Date());
  const shown = query ?? search.query;
  const terms = searchTerms(shown);
  const highlight = kind === "search" ? highlightPattern(terms) : null;

  const refreshIfStale = useEffectEvent((expected: string | null) => {
    if (search.status === "idle" || (expected !== null && search.query !== expected)) onRefresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the Slack search when the view opens from a link or reload without matching results
  useEffect(() => refreshIfStale(query), [query]);

  const markSeen = useEffectEvent((ts: string) => onSeen?.(ts));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the local "seen" mark (localStorage) when newer results show
  useEffect(() => {
    if (newest !== undefined) markSeen(newest);
  }, [newest]);

  const ready = search.status === "ready" && (query === null || search.query === query);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <h2 className="truncate font-semibold text-sm">
          {kind === "search" && terms.length > 0 ? `Results for “${terms.join(" ")}”` : copy.title}
        </h2>
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={onRefresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {kind === "search" ? (
        <SearchRefinements
          query={shown}
          sort={search.sort}
          total={ready ? search.total : null}
          now={now}
          searchKey={searchKey}
        />
      ) : null}
      {search.status === "error" ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>Search failed</EmptyTitle>
            <EmptyDescription>{search.error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : !ready ? (
        <StreamSkeleton />
      ) : search.matches.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyMedia variant="icon">{copy.icon}</EmptyMedia>
            <EmptyTitle>Nothing here</EmptyTitle>
            <EmptyDescription>{copy.empty}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <SearchHighlightContext value={highlight}>
          <LegendList<SearchMatch>
            data={[...search.matches]}
            keyExtractor={(match) => `${match.channel?.id}-${match.ts}`}
            estimatedItemSize={88}
            className="h-full min-h-0 flex-1"
            renderItem={({ item }) => <ResultRow match={item} now={now} />}
            onEndReached={() => {
              if (search.moreError === null) void loadMoreSearch(searchKey);
            }}
            onEndReachedThreshold={0.5}
            ListFooterComponent={<ResultsFooter search={search} searchKey={searchKey} />}
          />
        </SearchHighlightContext>
      )}
    </div>
  );
}

const LIST_LIMIT = 50;

const matches = (needle: string, ...values: ReadonlyArray<string | undefined>) =>
  needle === "" || values.some((value) => value?.toLowerCase().includes(needle));

function fromLabel(value: string, directory: SlackDirectory) {
  if (value === "me") return "you";
  const id = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/.exec(value)?.[1];
  if (id !== undefined) return userLabel(id, directory.users);
  const handle = value.replace(/^@/, "");
  const user = [...directory.users.values()].find((candidate) => candidate.name === handle);
  return userDisplayName(user) ?? handle;
}

function inLabel(value: string, directory: SlackDirectory) {
  const channel = /^<#([A-Z0-9]+)(?:\|([^>]*))?>$/.exec(value);
  if (channel) {
    const known = directory.conversationsById.get(channel[1]!);
    return known
      ? conversationTitle(known, directory.users, directory.identity.user_id)
      : `#${channel[2] ?? "channel"}`;
  }
  return value.startsWith("@") ? fromLabel(value, directory) : value;
}

function dateLabel(modifier: SearchModifier, now: Date) {
  const preset = datePresets(now).find((item) => item.token === modifier.token);
  if (preset) return preset.label;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(modifier.value)
    ? new Date(`${modifier.value}T00:00`).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : modifier.value;
  const prefix = { during: "During", on: "On", before: "Before", after: "After" }[modifier.key];
  return `${prefix ?? modifier.key} ${date}`;
}

function OptionalChip({
  label,
  icon,
  active,
  onClear,
  children,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly active: boolean;
  readonly onClear: () => void;
  readonly children: ReactNode;
}) {
  const menu = (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant={active ? "secondary" : "outline"} />}>
        {icon}
        <span className="max-w-48 truncate">{label}</span>
        {active ? null : <ChevronDownIcon className="opacity-60" />}
      </MenuTrigger>
      {children}
    </Menu>
  );
  if (!active) return menu;
  return (
    <Group>
      {menu}
      <Button size="icon-xs" variant="secondary" aria-label={`Remove ${label}`} onClick={onClear}>
        <XIcon />
      </Button>
    </Group>
  );
}

/**
 * Slack's filter bar. Every control edits the query's modifiers, so the search box, links and
 * reloads all carry the same refinements.
 */
function SearchRefinements({
  query,
  sort,
  total,
  now,
  searchKey,
}: {
  readonly query: string;
  readonly sort: SearchSort;
  readonly total: number | null;
  readonly now: Date;
  readonly searchKey: string;
}) {
  const { directory, selectView } = useSlack();
  const navigate = useNavigate();
  const [peopleFilter, setPeopleFilter] = useState("");
  const [placeFilter, setPlaceFilter] = useState("");
  const modifiers = searchModifiers(query);
  const from = modifiers.find((modifier) => modifier.key === "from");
  const where = modifiers.find((modifier) => modifier.key === "in");
  const date = modifiers.find((modifier) => DATE_KEYS.includes(modifier.key));
  const hasLink = modifiers.some((modifier) => modifier.token === "has:link");
  const threadsOnly = modifiers.some((modifier) => modifier.token === "is:thread");
  const owned = new Set(["has:link", "is:thread", from?.token, where?.token, date?.token]);
  const others = modifiers.filter((modifier) => !owned.has(modifier.token));

  const apply = (next: string) => {
    const trimmed = next.trim();
    if (trimmed === "") void navigate({ to: "/slack", search: {} });
    else if (trimmed !== query) selectView({ kind: "search", query: trimmed });
  };

  const me = directory.identity.user_id;
  const peopleNeedle = peopleFilter.trim().toLowerCase();
  const people = [...directory.users.values()]
    .filter(
      (user) =>
        !user.deleted &&
        user.id !== me &&
        matches(peopleNeedle, user.name, user.real_name, userDisplayName(user)),
    )
    .toSorted((a, b) => (userDisplayName(a) ?? a.name).localeCompare(userDisplayName(b) ?? b.name))
    .slice(0, LIST_LIMIT);
  const placeNeedle = placeFilter.trim().toLowerCase();
  const places = directory.conversations
    .filter((conversation) => !conversation.is_archived && !conversation.is_mpim)
    .map((conversation) => ({
      conversation,
      title: conversationTitle(conversation, directory.users, me),
      token: conversation.is_im
        ? `in:@${directory.users.get(conversation.user ?? "")?.name ?? ""}`
        : `in:#${conversation.name ?? ""}`,
    }))
    .filter((place) => !/:[@#]$/.test(place.token) && matches(placeNeedle, place.title))
    .toSorted(
      (a, b) =>
        Number(directory.latest.get(b.conversation.id) ?? 0) -
        Number(directory.latest.get(a.conversation.id) ?? 0),
    )
    .slice(0, LIST_LIMIT);

  return (
    <div className="shrink-0 space-y-2 border-b px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <OptionalChip
          label={from ? `From: ${fromLabel(from.value, directory)}` : "From"}
          icon={<UserIcon />}
          active={from !== undefined}
          onClear={() => apply(withModifier(query, ["from"], null))}
        >
          <MenuPopup align="start" className="w-64">
            <MenuSearchInput
              placeholder="Search people"
              value={peopleFilter}
              onChange={(event) => setPeopleFilter(event.currentTarget.value)}
            />
            {matches(peopleNeedle, "you", userDisplayName(directory.users.get(me))) ? (
              <MenuItem onClick={() => apply(withModifier(query, ["from"], "from:me"))}>
                <SlackAvatar
                  size="sm"
                  name={userLabel(me, directory.users)}
                  image={directory.users.get(me)?.profile?.image_48}
                />
                <span className="truncate">{userLabel(me, directory.users)} (you)</span>
              </MenuItem>
            ) : null}
            {people.map((user) => (
              <MenuItem
                key={user.id}
                onClick={() => apply(withModifier(query, ["from"], `from:@${user.name}`))}
              >
                <SlackAvatar
                  size="sm"
                  name={userDisplayName(user) ?? user.name}
                  image={user.profile?.image_48}
                  bot={user.is_bot === true}
                />
                <span className="truncate">{userDisplayName(user) ?? user.name}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </OptionalChip>
        <OptionalChip
          label={where ? `In: ${inLabel(where.value, directory)}` : "In"}
          icon={<HashIcon />}
          active={where !== undefined}
          onClear={() => apply(withModifier(query, ["in"], null))}
        >
          <MenuPopup align="start" className="w-64">
            <MenuSearchInput
              placeholder="Search conversations"
              value={placeFilter}
              onChange={(event) => setPlaceFilter(event.currentTarget.value)}
            />
            {places.map((place) => (
              <MenuItem
                key={place.conversation.id}
                onClick={() => apply(withModifier(query, ["in"], place.token))}
              >
                <span className="truncate">{place.title}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </OptionalChip>
        <Button
          size="xs"
          variant={hasLink ? "secondary" : "outline"}
          aria-pressed={hasLink}
          onClick={() => apply(toggleToken(query, "has:link"))}
        >
          <LinkIcon />
          Has a link
        </Button>
        <Button
          size="xs"
          variant={threadsOnly ? "secondary" : "outline"}
          aria-pressed={threadsOnly}
          onClick={() => apply(toggleToken(query, "is:thread"))}
        >
          <MessagesSquareIcon />
          Threads only
        </Button>
        <OptionalChip
          label={date ? dateLabel(date, now) : "Date"}
          icon={<CalendarIcon />}
          active={date !== undefined}
          onClear={() => apply(withModifier(query, DATE_KEYS, null))}
        >
          <MenuPopup align="start">
            {datePresets(now).map((preset) => (
              <MenuItem
                key={preset.token}
                onClick={() => apply(withModifier(query, DATE_KEYS, preset.token))}
              >
                {preset.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </OptionalChip>
        {others.map((modifier) => (
          <Button
            key={modifier.token}
            size="xs"
            variant="secondary"
            aria-label={`Remove ${modifier.token}`}
            onClick={() => apply(withoutToken(query, modifier.token))}
          >
            {modifier.token}
            <XIcon />
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-3 text-muted-foreground text-xs">
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="ghost-muted" className="-ms-2" />}>
            Sorted by {sort === "score" ? "Most relevant" : "Most recent"}
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuRadioGroup
              value={sort}
              onValueChange={(value: SearchSort) => void runSearch(searchKey, query, value)}
            >
              <MenuRadioItem value="score" closeOnClick>
                Most relevant
                <MenuRadioItemIndicator />
              </MenuRadioItem>
              <MenuRadioItem value="timestamp" closeOnClick>
                Most recent
                <MenuRadioItemIndicator />
              </MenuRadioItem>
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
        {total === null ? null : (
          <span className="tabular-nums">
            {total.toLocaleString()} {total === 1 ? "result" : "results"}
          </span>
        )}
      </div>
    </div>
  );
}
