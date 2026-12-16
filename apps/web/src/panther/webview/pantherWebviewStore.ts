import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import { randomUUID } from "../../lib/utils";
import type { ItemSession } from "../links/itemSessionsApi";
import { readItemSessions, sessionRef, unlinkItemsFromSession } from "../links/itemSessionsStore";
import { sessionDisplay, visibleItemSessions, type SessionDisplay } from "../links/presenceDisplay";
import type { Person } from "../people/peopleDirectory";
import { SLACK_MESSAGE_ID } from "../slack/slackLogic";
import { readVerifiedSlackTeam, slackAccountSignal } from "../slack/slackStore";
import { isTitlecatSignedIn } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

export const PANTHER_WEBVIEW_IDS = ["calendar", "slack"] as const;
export type PantherWebviewId = (typeof PANTHER_WEBVIEW_IDS)[number];

export type PantherWebviewElement = HTMLElementTagNameMap["webview"] & {
  readonly canGoBack: () => boolean;
  readonly canGoForward: () => boolean;
  readonly goBack: () => void;
  readonly goForward: () => void;
  readonly reload: () => void;
  readonly getURL: () => string;
  readonly getTitle?: () => string;
  readonly loadURL: (url: string) => Promise<void>;
  readonly send: (channel: string, ...args: ReadonlyArray<unknown>) => void;
};

export type SlackSessionTarget =
  | { readonly kind: "thread"; readonly ref: ScopedThreadRef; readonly fallbackId: string | null }
  | { readonly kind: "public" | "checkpoint"; readonly sessionId: string };

interface SlackPresenceBadge {
  readonly badgeId: string;
  readonly action: SlackSessionTarget["kind"];
  readonly name: string;
  readonly photo?: string;
  readonly status: SessionDisplay["status"];
  readonly statusLabel: string;
}

export interface SlackWebviewContext {
  readonly teamId: string | null;
  readonly channelId: string | null;
}

export interface SlackHuddle {
  readonly teamId: string;
  readonly account: AbortSignal;
  readonly startedAt: number;
}

export interface SlackActionHandlers {
  readonly showSessions: boolean;
  readonly onAsk: (
    channelId: string,
    ts: string,
    threadTs: string | null,
    newThread: boolean,
  ) => void;
  readonly onOpenSession: (target: SlackSessionTarget) => void;
}

// Mirrors PANTHER_SLACK_* channels in apps/desktop/src/panther/channels.ts.
const SLACK_CONTEXT_CHANNEL = "panther:slack-context";
const SLACK_UNREAD_CHANNEL = "panther:slack-unread";
const SLACK_HUDDLE_CHANNEL = "panther:slack-huddle";
const SLACK_VISIBLE_CHANNEL = "panther:slack-visible";
const SLACK_ASK_CHANNEL = "panther:slack-ask";
const SLACK_OPEN_SESSION_CHANNEL = "panther:slack-open-session";
const SLACK_UNLINK_SESSION_CHANNEL = "panther:slack-unlink-session";
const SLACK_PRESENCE_CHANNEL = "panther:slack-presence";
const MAX_WATCHED_VISIBLE_MESSAGES = 120;
const SLACK_TS = /^\d{1,12}\.\d{6}$/;

export function pantherWebviewTabId(id: PantherWebviewId): string {
  return `panther-webview:${id}`;
}

interface PantherWebviewStoreState {
  readonly activated: Partial<Record<PantherWebviewId, { readonly initialUrl?: string }>>;
  readonly ready: Partial<
    Record<PantherWebviewId, { readonly back: boolean; readonly forward: boolean }>
  >;
  readonly loadFailed: Partial<Record<PantherWebviewId, boolean>>;
  readonly slackContext: SlackWebviewContext;
  readonly unreadSlackTeam: string | null;
  readonly slackHuddle: SlackHuddle | null;
  readonly showSlackSessions: boolean;
  readonly slackVisibleKeys: ReadonlyArray<string>;
  readonly activate: (id: PantherWebviewId, initialUrl?: string) => void;
  readonly setSlackContext: (context: SlackWebviewContext) => void;
  readonly setSlackVisibleKeys: (keys: ReadonlyArray<string>) => void;
}

export const usePantherWebviewStore = create<PantherWebviewStoreState>()((set) => ({
  activated: {},
  ready: {},
  loadFailed: {},
  slackContext: { teamId: null, channelId: null },
  unreadSlackTeam: null,
  slackHuddle: null,
  showSlackSessions: false,
  slackVisibleKeys: [],
  activate: (id, initialUrl) =>
    set((state) => {
      if (state.activated[id] !== undefined) return state;
      return {
        activated: {
          ...state.activated,
          [id]: initialUrl ? { initialUrl } : {},
        },
      };
    }),
  setSlackContext: (slackContext) =>
    set((state) =>
      state.slackContext.teamId === slackContext.teamId &&
      state.slackContext.channelId === slackContext.channelId
        ? state
        : {
            slackContext,
            unreadSlackTeam:
              state.unreadSlackTeam === slackContext.teamId ? state.unreadSlackTeam : null,
            slackVisibleKeys: [],
            slackHuddle:
              state.slackHuddle?.teamId === slackContext.teamId ? state.slackHuddle : null,
          },
    ),
  setSlackVisibleKeys: (slackVisibleKeys) =>
    set((state) => {
      if (
        state.slackVisibleKeys.length === slackVisibleKeys.length &&
        state.slackVisibleKeys.every((key, index) => key === slackVisibleKeys[index])
      ) {
        return state;
      }
      return { slackVisibleKeys };
    }),
}));

const elements = new Map<PantherWebviewId, PantherWebviewElement>();
const pendingUrls = new Map<PantherWebviewId, string>();
let latestSlackPresence: {
  readonly items: Record<string, ReadonlyArray<SlackPresenceBadge>>;
  readonly idsByTarget: ReadonlyMap<string, string>;
  readonly account: AbortSignal;
} | null = null;

interface RegisteredSlackHandler {
  readonly visible: boolean;
  readonly handlers: SlackActionHandlers;
}

const slackHandlers: RegisteredSlackHandler[] = [];

export function registerSlackActionHandlers(
  handlers: SlackActionHandlers,
  visible: boolean,
): () => void {
  const entry: RegisteredSlackHandler = { visible, handlers };
  slackHandlers.push(entry);
  const sync = () =>
    usePantherWebviewStore.setState({
      showSlackSessions: activeSlackHandlers()?.showSessions === true,
    });
  sync();
  return () => {
    const index = slackHandlers.indexOf(entry);
    if (index !== -1) slackHandlers.splice(index, 1);
    sync();
  };
}

function activeSlackHandlers(): SlackActionHandlers | null {
  for (let i = slackHandlers.length - 1; i >= 0; i -= 1) {
    if (slackHandlers[i]!.visible) return slackHandlers[i]!.handlers;
  }
  return null;
}

export function attachPantherWebviewElement(
  id: PantherWebviewId,
  element: PantherWebviewElement | null,
): void {
  if (element === null) {
    elements.delete(id);
    if (id === "slack") resetSlackDocument();
    usePantherWebviewStore.setState((state) => {
      if (!state.ready[id]) return state;
      const ready = { ...state.ready };
      delete ready[id];
      return { ready };
    });
    return;
  }
  elements.set(id, element);
}

export function getCalendarWebview() {
  return elements.get("calendar");
}

function readGuestNavigation(id: PantherWebviewId, webview: PantherWebviewElement) {
  const back = webview.canGoBack?.() ?? false;
  const forward = webview.canGoForward?.() ?? false;
  usePantherWebviewStore.setState((state) => {
    const previous = state.ready[id];
    if (previous?.back === back && previous.forward === forward) return state;
    return { ready: { ...state.ready, [id]: { back, forward } } };
  });
}

export function updatePantherWebviewHistory(id: PantherWebviewId) {
  const webview = elements.get(id);
  if (webview && usePantherWebviewStore.getState().ready[id]) readGuestNavigation(id, webview);
}

export function notifyPantherWebviewDomReady(id: PantherWebviewId): void {
  const webview = elements.get(id);
  if (!webview) return;
  readGuestNavigation(id, webview);

  if (id === "slack" && webview.getTitle) updateSlackNotifications(webview.getTitle());
  const queuedUrl = pendingUrls.get(id);
  if (queuedUrl !== undefined) {
    pendingUrls.delete(id);
    void webview.loadURL(queuedUrl).catch(() => undefined);
  }
}

export function resetSlackDocument() {
  publishSlackUnread(null);
  latestSlackPresence = null;
  usePantherWebviewStore.getState().setSlackContext({ teamId: null, channelId: null });
  usePantherWebviewStore.setState({ unreadSlackTeam: null, slackHuddle: null });
}

export function failPantherWebview(id: PantherWebviewId) {
  usePantherWebviewStore.setState((state) =>
    !state.activated[id] || state.loadFailed[id]
      ? state
      : { loadFailed: { ...state.loadFailed, [id]: true } },
  );
}

onTitlecatSessionReset(() => {
  // Release both guests without clearing the separately managed device logins.
  forgetPantherWebview("calendar");
  forgetPantherWebview("slack");
});

export function isCurrentSlackHuddle(invite: SlackHuddle) {
  const view = elements.get("slack");
  return (
    !invite.account.aborted &&
    isTitlecatSignedIn() &&
    usePantherWebviewStore.getState().slackHuddle === invite &&
    view !== undefined &&
    slackClientContext(view)?.teamId === invite.teamId
  );
}

export function dismissSlackHuddle(invite: SlackHuddle) {
  usePantherWebviewStore.setState((state) =>
    state.slackHuddle === invite ? { slackHuddle: null } : state,
  );
}

// Slack can show unread channels even when its window title is plain. Retain only
// the workspace IDs for the two signals and never copy private titles into tab state.
let titleUnreadTeam: string | null = null;
let sidebarUnreadTeam: string | null = null;

function publishSlackUnread(team: string | null) {
  if (titleUnreadTeam !== team) titleUnreadTeam = null;
  if (sidebarUnreadTeam !== team) sidebarUnreadTeam = null;
  const unreadSlackTeam = titleUnreadTeam ?? sidebarUnreadTeam;
  usePantherWebviewStore.setState((state) =>
    state.unreadSlackTeam === unreadSlackTeam ? state : { unreadSlackTeam },
  );
}

export function updateSlackNotifications(title: unknown) {
  const view = elements.get("slack");
  const team = view && isTitlecatSignedIn() ? slackClientContext(view)?.teamId : null;
  titleUnreadTeam =
    team &&
    typeof title === "string" &&
    /^(?:[•●*]|\((?:[•●*]|[1-9]\d*\+?(?: (?:new |unread )?(?:item|message|notification)s?)?)\))\s/i.test(
      title.trimStart(),
    )
      ? team
      : null;
  publishSlackUnread(team ?? null);
}

// The guest's IPC is untrusted. Take workspace identity from Electron's main-frame URL.
function slackClientContext(webview: PantherWebviewElement) {
  try {
    const url = URL.parse(webview.getURL());
    if (url?.origin !== "https://app.slack.com") return null;
    const match =
      /^\/client\/([TE][A-Z0-9]{1,31})(?=\/|$)(?:\/([CDG][A-Z0-9]{1,31})(?=\/|$))?/.exec(
        url.pathname,
      );
    if (!match) return null;
    return { teamId: match[1]!, channelId: match[2] ?? null };
  } catch {
    return null;
  }
}

function sessionTarget(display: SessionDisplay): SlackSessionTarget | null {
  if (display.thread)
    return {
      kind: "thread",
      ref: sessionRef(display.thread),
      fallbackId: display.publicThreadId ?? display.checkpointId,
    };
  if (display.publicThreadId) return { kind: "public", sessionId: display.publicThreadId };
  if (display.checkpointId) return { kind: "checkpoint", sessionId: display.checkpointId };
  return null;
}

function badgeTargetKey(target: SlackSessionTarget) {
  return JSON.stringify(target.kind === "thread" ? { kind: target.kind, ref: target.ref } : target);
}

function presenceBadge(
  session: ItemSession,
  person: Person | undefined,
  idsByTarget: Map<string, string>,
): SlackPresenceBadge | null {
  const display = sessionDisplay(session);
  const target = sessionTarget(display);
  if (!target) return null;
  // Rechecking a link must not replace the focused button. Only an opaque ID crosses into Slack.
  const key = badgeTargetKey(target);
  const previous = !latestSlackPresence?.account.aborted
    ? latestSlackPresence?.idsByTarget.get(key)
    : undefined;
  const badgeId = idsByTarget.get(key) ?? previous ?? randomUUID();
  idsByTarget.set(key, badgeId);
  return {
    badgeId,
    action: target.kind,
    name: person?.name ?? display.name,
    ...(person?.photo ? { photo: person.photo } : {}),
    status: display.status,
    statusLabel: display.statusLabel,
  };
}

export function pushSlackPresence(people: ReadonlyMap<string, Person> | undefined): void {
  const webview = elements.get("slack");
  const { ready, slackContext, showSlackSessions, slackVisibleKeys } =
    usePantherWebviewStore.getState();
  if (!webview || !ready.slack) return;
  const context = slackClientContext(webview);
  if (
    !context ||
    context.teamId !== slackContext.teamId ||
    context.channelId !== slackContext.channelId
  )
    return;

  const items: Record<string, ReadonlyArray<SlackPresenceBadge>> = {};
  const idsByTarget = new Map<string, string>();
  if (showSlackSessions && isTitlecatSignedIn() && readVerifiedSlackTeam() === context.teamId) {
    for (const id of slackVisibleKeys) {
      const sessions = visibleItemSessions(readItemSessions(id)).filter((session) =>
        session.items.some((item) => item.kind === "slack-message" && item.id === id),
      );
      if (!sessions.length) continue;
      const badges = sessions
        .map((session) =>
          presenceBadge(session, people?.get(session.owner.toLowerCase()), idsByTarget),
        )
        .filter((badge) => badge !== null);
      if (badges.length) items[id] = badges;
    }
  }
  if (JSON.stringify(items) === JSON.stringify(latestSlackPresence?.items ?? {})) return;
  try {
    webview.send(SLACK_PRESENCE_CHANNEL, { type: SLACK_PRESENCE_CHANNEL, ...context, items });
    latestSlackPresence = { items, idsByTarget, account: slackAccountSignal() };
  } catch {
    latestSlackPresence = null;
  }
}

export function handleSlackWebviewIpcMessage(channel: string | undefined, payload: unknown): void {
  if (typeof payload !== "object" || payload === null) return;
  const data = payload as Record<string, unknown>;
  const webview = elements.get("slack");
  if (!webview) return;
  const context = slackClientContext(webview);
  const state = usePantherWebviewStore.getState();
  if (!context) {
    resetSlackDocument();
    return;
  }
  // A parked guest can ring before its first overlay paint. Confirm the workspace at
  // the same time so the later context message doesn't look like an account switch.
  if (
    channel === SLACK_CONTEXT_CHANNEL ||
    channel === SLACK_HUDDLE_CHANNEL ||
    channel === SLACK_UNREAD_CHANNEL
  ) {
    if (
      context.teamId !== state.slackContext.teamId ||
      context.channelId !== state.slackContext.channelId
    ) {
      latestSlackPresence = null;
      state.setSlackContext(context);
    }
    if (channel === SLACK_UNREAD_CHANNEL) {
      if (
        data.teamId === context.teamId &&
        typeof data.unread === "boolean" &&
        isTitlecatSignedIn()
      ) {
        sidebarUnreadTeam = data.unread ? context.teamId : null;
        publishSlackUnread(context.teamId);
      }
      return;
    }
    if (channel === SLACK_CONTEXT_CHANNEL) {
      publishSlackUnread(context.teamId);
      return;
    }
    if (data.ringing === false && state.slackHuddle && data.teamId === state.slackHuddle.teamId) {
      dismissSlackHuddle(state.slackHuddle);
    } else if (
      data.ringing === true &&
      data.teamId === context.teamId &&
      isTitlecatSignedIn() &&
      state.slackHuddle?.teamId !== context.teamId
    ) {
      usePantherWebviewStore.setState({
        slackHuddle: {
          teamId: context.teamId,
          account: slackAccountSignal(),
          startedAt: Date.now(),
        },
      });
    }
    return;
  }
  if (
    context.teamId !== state.slackContext.teamId ||
    context.channelId !== state.slackContext.channelId
  )
    return;

  switch (channel) {
    case SLACK_VISIBLE_CHANNEL: {
      if (
        data.teamId !== context.teamId ||
        data.channelId !== context.channelId ||
        !Array.isArray(data.keys)
      )
        return;
      const keys = data.keys
        .slice(0, MAX_WATCHED_VISIBLE_MESSAGES)
        .filter((key): key is string => typeof key === "string" && SLACK_MESSAGE_ID.test(key));
      state.setSlackVisibleKeys([...new Set(keys)]);
      return;
    }
    case SLACK_ASK_CHANNEL: {
      const { channelId, ts, threadTs } = data;
      if (
        typeof channelId !== "string" ||
        typeof ts !== "string" ||
        !state.slackVisibleKeys.includes(`slack:${channelId}:${ts}`) ||
        (threadTs != null && (typeof threadTs !== "string" || !SLACK_TS.test(threadTs)))
      )
        return;
      activeSlackHandlers()?.onAsk(channelId, ts, threadTs ?? null, data.newThread === true);
      return;
    }
    case SLACK_OPEN_SESSION_CHANNEL:
    case SLACK_UNLINK_SESSION_CHANNEL: {
      const { itemId, badgeId } = data;
      const handlers = activeSlackHandlers();
      if (
        !handlers?.showSessions ||
        !isTitlecatSignedIn() ||
        typeof itemId !== "string" ||
        typeof badgeId !== "string" ||
        !state.slackVisibleKeys.includes(itemId) ||
        readVerifiedSlackTeam() !== context.teamId ||
        latestSlackPresence?.account.aborted ||
        !latestSlackPresence?.items[itemId]?.some((badge) => badge.badgeId === badgeId)
      )
        return;
      // A revocation can arrive between painting a badge and clicking it.
      for (const row of readItemSessions(itemId)) {
        if (
          row.private ||
          !row.items.some((item) => item.kind === "slack-message" && item.id === itemId)
        )
          continue;
        const target = sessionTarget(sessionDisplay(row));
        if (!target || latestSlackPresence.idsByTarget.get(badgeTargetKey(target)) !== badgeId)
          continue;
        if (channel === SLACK_OPEN_SESSION_CHANNEL) handlers.onOpenSession(target);
        else if (target.kind === "thread") unlinkItemsFromSession(target.ref, [itemId]);
        return;
      }
      return;
    }
  }
}

export function activatePantherWebview(id: PantherWebviewId, initialUrl?: string): void {
  usePantherWebviewStore.getState().activate(id, initialUrl);
}

/** A local sign-out must also unmount the persistent guest and discard its queued navigation. */
export function forgetPantherWebview(id: PantherWebviewId): void {
  elements.delete(id);
  pendingUrls.delete(id);
  if (id === "slack") {
    latestSlackPresence = null;
    publishSlackUnread(null);
  }
  usePantherWebviewStore.setState((state) => {
    const activated = { ...state.activated };
    const ready = { ...state.ready };
    const loadFailed = { ...state.loadFailed };
    delete activated[id];
    delete ready[id];
    delete loadFailed[id];
    return {
      activated,
      ready,
      loadFailed,
      ...(id === "slack"
        ? {
            slackContext: { teamId: null, channelId: null },
            slackVisibleKeys: [],
            unreadSlackTeam: null,
            slackHuddle: null,
          }
        : {}),
    };
  });
}

export function pantherWebviewGoBack(id: PantherWebviewId): void {
  if (!usePantherWebviewStore.getState().ready[id]) return;
  const webview = elements.get(id);
  if (webview?.canGoBack()) webview.goBack();
}

export function pantherWebviewGoForward(id: PantherWebviewId): void {
  if (!usePantherWebviewStore.getState().ready[id]) return;
  const webview = elements.get(id);
  if (webview?.canGoForward()) webview.goForward();
}

export function pantherWebviewReload(id: PantherWebviewId): void {
  const { loadFailed, ready } = usePantherWebviewStore.getState();
  if (loadFailed[id]) {
    usePantherWebviewStore.setState((state) => ({
      loadFailed: { ...state.loadFailed, [id]: false },
    }));
    return;
  }
  if (ready[id]) elements.get(id)?.reload();
}

export function pantherWebviewLoadUrl(id: PantherWebviewId, url: string): void {
  const webview = elements.get(id);
  if (webview && usePantherWebviewStore.getState().ready[id]) {
    pendingUrls.delete(id);
    void webview.loadURL(url).catch(() => undefined);
    return;
  }
  pendingUrls.set(id, url);
}
