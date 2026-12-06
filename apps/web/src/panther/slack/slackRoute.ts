import { useNavigate, useSearch } from "@tanstack/react-router";

import { tsFromParam, tsToParam } from "./slackLogic";
import { SEARCH, loadMentions, loadThreads, runSearch, type SlackDirectory } from "./slackStore";

// The open conversation and thread live in /slack's search params, so links, reloads and
// back/forward restore them; timestamps are written like Slack permalinks (`p` + digits).

export type SlackView =
  | { readonly kind: "conversation"; readonly channel: string; readonly focusTs: string | null }
  | { readonly kind: "unreads" }
  | { readonly kind: "mentions" }
  | { readonly kind: "threads" }
  | { readonly kind: "drafts" }
  | { readonly kind: "search"; readonly query: string };

export interface ThreadTarget {
  readonly channel: string;
  readonly threadTs: string;
  readonly focusTs: string | null;
}

export interface SlackSearch {
  /** Conversation ID. */
  readonly c?: string | undefined;
  readonly view?: ListView | undefined;
  readonly q?: string | undefined;
  /** Message to scroll to in the conversation. */
  readonly at?: string | undefined;
  /** Open thread's parent message, in conversation `c`. */
  readonly thread?: string | undefined;
  /** Reply to scroll to in the open thread. */
  readonly reply?: string | undefined;
  /** Right-hand panel: `profile:<user ID>` or `details:<conversation ID>`. */
  readonly panel?: string | undefined;
  /** Conversation header tab; absent means messages. */
  readonly tab?: ConversationTab | undefined;
}

export type ConversationTab = "files" | "about";
const isConversationTab = (value: unknown): value is ConversationTab =>
  value === "files" || value === "about";

type ListView = "unreads" | "mentions" | "threads" | "drafts";
const isListView = (value: unknown): value is ListView =>
  value === "unreads" || value === "mentions" || value === "threads" || value === "drafts";

// The router JSON-parses search values, so a numeric query arrives as a number.
function searchText(value: unknown, max: number) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim();
  return text.length > 0 && text.length <= max ? text : undefined;
}

const tsParam = (value: unknown) => {
  const ts = tsFromParam(value);
  return ts === null ? undefined : tsToParam(ts);
};

export function parseSlackSearch(raw: Record<string, unknown>): SlackSearch {
  const c = typeof raw.c === "string" && /^[A-Z0-9]{2,32}$/.test(raw.c) ? raw.c : undefined;
  return {
    c,
    view: isListView(raw.view) ? raw.view : undefined,
    q: searchText(raw.q, 500),
    at: c === undefined ? undefined : tsParam(raw.at),
    thread: c === undefined ? undefined : tsParam(raw.thread),
    reply: c === undefined ? undefined : tsParam(raw.reply),
    panel:
      typeof raw.panel === "string" && /^(profile|details):[A-Z0-9]{2,32}$/.test(raw.panel)
        ? raw.panel
        : undefined,
    tab: c !== undefined && isConversationTab(raw.tab) ? raw.tab : undefined,
  };
}

export function slackRouteState(search: SlackSearch): {
  readonly view: SlackView | null;
  readonly thread: ThreadTarget | null;
} {
  const threadTs = tsFromParam(search.thread);
  const view: SlackView | null =
    search.c !== undefined
      ? { kind: "conversation", channel: search.c, focusTs: tsFromParam(search.at) }
      : search.q !== undefined
        ? { kind: "search", query: search.q }
        : isListView(search.view)
          ? { kind: search.view }
          : null;
  return {
    view,
    thread:
      search.c !== undefined && threadTs !== null
        ? { channel: search.c, threadTs, focusTs: tsFromParam(search.reply) }
        : null,
  };
}

export function slackSearchFor(view: SlackView | null, thread: ThreadTarget | null): SlackSearch {
  const base: SlackSearch =
    view === null
      ? {}
      : view.kind === "conversation"
        ? { c: view.channel, ...(view.focusTs === null ? {} : { at: tsToParam(view.focusTs) }) }
        : view.kind === "search"
          ? { q: view.query }
          : { view: view.kind };
  if (thread === null || base.c !== thread.channel) return base;
  return {
    ...base,
    thread: tsToParam(thread.threadTs),
    ...(thread.focusTs === null ? {} : { reply: tsToParam(thread.focusTs) }),
  };
}

const STORAGE_KEY = "panther:slack:view";
let remembered: { readonly loaded: boolean; readonly search: SlackSearch | null } = {
  loaded: false,
  search: null,
};

function readRemembered(): SlackSearch | null {
  if (remembered.loaded) return remembered.search;
  let search: SlackSearch | null = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    search = raw === null ? null : parseSlackSearch(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    search = null;
  }
  remembered = { loaded: true, search };
  return search;
}

/** Bare /slack reopens the last conversation or list; searches and jump targets aren't kept. */
function remember(view: SlackView) {
  if (view.kind === "search") return;
  const search = slackSearchFor(
    view.kind === "conversation" ? { ...view, focusTs: null } : view,
    null,
  );
  remembered = { loaded: true, search };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(search));
  } catch {
    // Remembering the last conversation is a convenience; private windows may refuse it.
  }
}

const isEmpty = (search: SlackSearch) =>
  Object.values(search).every((value) => value === undefined);

export function useSlackRoute(directory: SlackDirectory) {
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/slack" });
  const stored = isEmpty(search) ? readRemembered() : null;
  const effective =
    stored !== null && (stored.c === undefined || directory.conversationsById.has(stored.c))
      ? stored
      : search;
  const { view, thread } = slackRouteState(effective);

  const go = (nextView: SlackView | null, nextThread: ThreadTarget | null) => {
    if (nextView !== null) remember(nextView);
    void navigate({ to: "/slack", search: slackSearchFor(nextView, nextThread) });
  };

  return {
    view,
    thread,
    /** Opens a sidebar destination, refreshing list views so a click always shows fresh results. */
    select: (next: SlackView) => {
      if (next.kind === "mentions") void loadMentions();
      if (next.kind === "threads") void loadThreads();
      if (next.kind === "search") void runSearch(SEARCH, next.query);
      go(next, null);
    },
    openConversation: (
      channel: string,
      focusTs: string | null = null,
      openThread: { readonly threadTs: string; readonly focusTs: string | null } | null = null,
    ) =>
      go(
        { kind: "conversation", channel, focusTs },
        openThread === null ? null : { channel, ...openThread },
      ),
    openThread: (channel: string, threadTs: string, focusTs: string | null = null) =>
      go(
        view?.kind === "conversation" && view.channel === channel
          ? view
          : { kind: "conversation", channel, focusTs: null },
        { channel, threadTs, focusTs },
      ),
    closeThread: () => go(view, null),
  };
}
