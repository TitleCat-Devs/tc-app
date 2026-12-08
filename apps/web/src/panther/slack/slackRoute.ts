import { useNavigate, useSearch } from "@tanstack/react-router";

import {
  readEmployeeItem,
  subscribeTitlecatEmployee,
  writeEmployeeItem,
} from "../titlecat/titlecatSession";
import { tsFromParam, tsToParam } from "./slackLogic";
import { SEARCH, loadMentions, loadThreads, runSearch, type SlackDirectory } from "./slackStore";

// The open conversation and thread live in /slack's search params, so links, reloads and
// back/forward restore them; timestamps are written like Slack permalinks (`p` + digits).

export type SlackView =
  | { readonly kind: "conversation"; readonly channel: string; readonly focusTs: string | null }
  | { readonly kind: "unreads" }
  | { readonly kind: "activity" }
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
  /**
   * Right-hand panel: `profile:<user ID>`, `details:<conversation ID>`, `members:<conversation ID>`, or
   * `card:<message ts>-<attachment index>` for an app card in conversation `c`.
   */
  readonly panel?: string | undefined;
  /** Conversation header tab; absent means messages. */
  readonly tab?: ConversationTab | undefined;
}

export type ConversationTab = "files" | "about";
const isConversationTab = (value: unknown): value is ConversationTab =>
  value === "files" || value === "about";

type ListView = "unreads" | "activity" | "threads" | "drafts";
const isListView = (value: unknown): value is ListView =>
  value === "unreads" || value === "activity" || value === "threads" || value === "drafts";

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

const PANEL = /^(?:(?:profile|details|members):[A-Z0-9]{2,32}|card:p\d{7,18}-\d{1,2})$/;

export type SlackPanel =
  | { readonly kind: "profile"; readonly user: string }
  | { readonly kind: "details"; readonly channel: string }
  | { readonly kind: "members"; readonly channel: string }
  | {
      readonly kind: "card";
      readonly channel: string;
      readonly ts: string;
      readonly attachment: number;
    };

export function parsePanel(search: SlackSearch): SlackPanel | null {
  const [kind, value = ""] = search.panel?.split(":") ?? [];
  if (kind === "profile") return { kind, user: value };
  if (kind === "details" || kind === "members") return { kind, channel: value };
  if (kind !== "card" || search.c === undefined) return null;
  const [tsParam = "", index = "0"] = value.split("-");
  const ts = tsFromParam(tsParam);
  return ts === null ? null : { kind, channel: search.c, ts, attachment: Number(index) };
}

export function panelParam(panel: SlackPanel): string {
  if (panel.kind === "profile") return `profile:${panel.user}`;
  if (panel.kind === "details" || panel.kind === "members") return `${panel.kind}:${panel.channel}`;
  return `card:${tsToParam(panel.ts)}-${panel.attachment}`;
}

export function parseSlackSearch(raw: Record<string, unknown>): SlackSearch {
  const c = typeof raw.c === "string" && /^[A-Z0-9]{2,32}$/.test(raw.c) ? raw.c : undefined;
  // Activity replaced the Mentions view; old links and remembered views land there.
  const view = raw.view === "mentions" ? "activity" : raw.view;
  return {
    c,
    view: isListView(view) ? view : undefined,
    q: searchText(raw.q, 500),
    at: c === undefined ? undefined : tsParam(raw.at),
    thread: c === undefined ? undefined : tsParam(raw.thread),
    reply: c === undefined ? undefined : tsParam(raw.reply),
    panel: typeof raw.panel === "string" && PANEL.test(raw.panel) ? raw.panel : undefined,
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

subscribeTitlecatEmployee(() => {
  remembered = { loaded: false, search: null };
});

function readRemembered(): SlackSearch | null {
  if (remembered.loaded) return remembered.search;
  let search: SlackSearch | null = null;
  try {
    const raw = readEmployeeItem(STORAGE_KEY);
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
  writeEmployeeItem(STORAGE_KEY, JSON.stringify(search));
}

const isEmpty = (search: SlackSearch) =>
  Object.values(search).every((value) => value === undefined);

export function useSlackRoute(directory: SlackDirectory) {
  const navigate = useNavigate();
  // The sidebar follows the address, so it renders a moment before the Slack route matches.
  const search: SlackSearch = useSearch({ from: "/_chat/slack", shouldThrow: false }) ?? {};
  const stored = isEmpty(search) ? readRemembered() : null;
  const effective =
    stored !== null && (stored.c === undefined || directory.conversationsById.has(stored.c))
      ? stored
      : search;
  const { view, thread } = slackRouteState(effective);
  const panel = parsePanel(effective);
  const tab = effective.tab;
  // Profiles and details follow you between conversations; a card belongs to its message.
  const keptPanel = panel === null || panel.kind === "card" ? {} : { panel: panelParam(panel) };

  const go = (
    nextView: SlackView | null,
    nextThread: ThreadTarget | null,
    extra: Pick<SlackSearch, "panel" | "tab"> = {},
  ) => {
    if (nextView !== null) remember(nextView);
    void navigate({
      to: "/slack",
      search: { ...slackSearchFor(nextView, nextThread), ...extra },
    });
  };

  return {
    view,
    thread,
    panel,
    tab,
    openPanel: (next: SlackPanel) =>
      go(view, thread, {
        panel: panelParam(next),
        ...(tab === undefined ? {} : { tab }),
      }),
    /** Closing a panel opened over a thread shows the thread again. */
    closePanel: () => go(view, thread, tab === undefined ? {} : { tab }),
    setTab: (next: ConversationTab | null) =>
      go(view, thread, {
        ...(effective.panel ? { panel: effective.panel } : {}),
        ...(next ? { tab: next } : {}),
      }),
    /** Opens a sidebar destination, refreshing list views so a click always shows fresh results. */
    select: (next: SlackView) => {
      if (next.kind === "activity") void loadMentions();
      if (next.kind === "threads") void loadThreads();
      if (next.kind === "search") void runSearch(SEARCH, next.query);
      go(next, null, keptPanel);
    },
    openConversation: (
      channel: string,
      focusTs: string | null = null,
      openThread: { readonly threadTs: string; readonly focusTs: string | null } | null = null,
    ) =>
      go(
        { kind: "conversation", channel, focusTs },
        openThread === null ? null : { channel, ...openThread },
        keptPanel,
      ),
    openThread: (channel: string, threadTs: string, focusTs: string | null = null) =>
      go(
        view?.kind === "conversation" && view.channel === channel
          ? view
          : { kind: "conversation", channel, focusTs: null },
        { channel, threadTs, focusTs },
      ),
    closeThread: () => go(view, null, tab === undefined ? {} : { tab }),
  };
}
