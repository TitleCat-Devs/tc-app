import { create } from "zustand";

import { sessionRef, unlinkItemsFromSession } from "../links/itemSessionsStore";

export const PANTHER_WEBVIEW_IDS = ["calendar", "slack"] as const;
export type PantherWebviewId = (typeof PANTHER_WEBVIEW_IDS)[number];

export type PantherWebviewElement = HTMLElementTagNameMap["webview"] & {
  readonly canGoBack: () => boolean;
  readonly canGoForward: () => boolean;
  readonly goBack: () => void;
  readonly goForward: () => void;
  readonly reload: () => void;
  readonly loadURL: (url: string) => Promise<void>;
  readonly send: (channel: string, ...args: ReadonlyArray<unknown>) => void;
};

export interface SlackPresenceBadge {
  readonly owner: string;
  readonly name: string;
  readonly photo?: string;
  readonly status: "working" | "needs-you" | "idle";
  readonly statusLabel: string;
  readonly title: string;
  readonly mine: boolean;
  readonly environmentId?: string | null;
  readonly threadId?: string | null;
}

export interface SlackWebviewContext {
  readonly teamId: string | null;
  readonly channelId: string | null;
}

export interface SlackActionHandlers {
  readonly onAsk: (channelId: string, ts: string, threadTs: string | null) => void;
  readonly onOpenSession: (environmentId: string, threadId: string) => void;
}

// Mirrors PANTHER_SLACK_* channels in apps/desktop/src/panther/channels.ts.
const SLACK_CONTEXT_CHANNEL = "panther:slack-context";
const SLACK_VISIBLE_CHANNEL = "panther:slack-visible";
const SLACK_ASK_CHANNEL = "panther:slack-ask";
const SLACK_OPEN_SESSION_CHANNEL = "panther:slack-open-session";
const SLACK_UNLINK_SESSION_CHANNEL = "panther:slack-unlink-session";
const SLACK_PRESENCE_CHANNEL = "panther:slack-presence";
const MAX_WATCHED_VISIBLE_MESSAGES = 120;

export function pantherWebviewTabId(id: PantherWebviewId): string {
  return `panther-webview:${id}`;
}

interface PantherWebviewStoreState {
  readonly activated: Partial<Record<PantherWebviewId, { readonly initialUrl?: string }>>;
  readonly domReady: Partial<Record<PantherWebviewId, boolean>>;
  readonly slackContext: SlackWebviewContext;
  readonly slackVisibleKeys: ReadonlyArray<string>;
  readonly activate: (id: PantherWebviewId, initialUrl?: string) => void;
  readonly markDomReady: (id: PantherWebviewId, ready: boolean) => void;
  readonly setSlackContext: (context: SlackWebviewContext) => void;
  readonly setSlackVisibleKeys: (keys: ReadonlyArray<string>) => void;
}

export const usePantherWebviewStore = create<PantherWebviewStoreState>()((set) => ({
  activated: {},
  domReady: {},
  slackContext: { teamId: null, channelId: null },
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
  markDomReady: (id, ready) =>
    set((state) =>
      state.domReady[id] === ready ? state : { domReady: { ...state.domReady, [id]: ready } },
    ),
  setSlackContext: (slackContext) =>
    set((state) =>
      state.slackContext.teamId === slackContext.teamId &&
      state.slackContext.channelId === slackContext.channelId
        ? state
        : { slackContext },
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
let latestSlackPresence: Record<string, ReadonlyArray<SlackPresenceBadge>> = {};

interface RegisteredSlackHandler {
  readonly id: symbol;
  readonly visible: boolean;
  readonly handlers: SlackActionHandlers;
}

const slackHandlers: RegisteredSlackHandler[] = [];

export function registerSlackActionHandlers(
  handlers: SlackActionHandlers,
  visible: boolean,
): () => void {
  const entry: RegisteredSlackHandler = { id: Symbol("slack-handlers"), visible, handlers };
  slackHandlers.push(entry);
  return () => {
    const index = slackHandlers.indexOf(entry);
    if (index !== -1) slackHandlers.splice(index, 1);
  };
}

function activeSlackHandlers(): SlackActionHandlers | null {
  for (let i = slackHandlers.length - 1; i >= 0; i -= 1) {
    if (slackHandlers[i]!.visible) return slackHandlers[i]!.handlers;
  }
  return slackHandlers.at(-1)?.handlers ?? null;
}

export function attachPantherWebviewElement(
  id: PantherWebviewId,
  element: PantherWebviewElement | null,
): void {
  if (element === null) {
    elements.delete(id);
    usePantherWebviewStore.getState().markDomReady(id, false);
    return;
  }
  elements.set(id, element);
}

export function notifyPantherWebviewDomReady(id: PantherWebviewId): void {
  usePantherWebviewStore.getState().markDomReady(id, true);
  const webview = elements.get(id);
  if (!webview) return;

  const queuedUrl = pendingUrls.get(id);
  if (queuedUrl !== undefined) {
    pendingUrls.delete(id);
    void webview.loadURL(queuedUrl).catch(() => undefined);
  }
  if (id === "slack") {
    pushSlackPresence(latestSlackPresence);
  }
}

export function pushSlackPresence(items: Record<string, ReadonlyArray<SlackPresenceBadge>>): void {
  latestSlackPresence = items;
  const webview = elements.get("slack");
  if (!webview || !usePantherWebviewStore.getState().domReady.slack) return;
  try {
    webview.send(SLACK_PRESENCE_CHANNEL, {
      type: SLACK_PRESENCE_CHANNEL,
      items,
    });
  } catch {
    // Guest may be navigating or destroyed.
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function handleSlackWebviewIpcMessage(channel: string | undefined, payload: unknown): void {
  if (typeof payload !== "object" || payload === null) return;
  const data = payload as Record<string, unknown>;

  switch (channel) {
    case SLACK_CONTEXT_CHANNEL: {
      usePantherWebviewStore.getState().setSlackContext({
        teamId: asString(data.teamId),
        channelId: asString(data.channelId),
      });
      return;
    }
    case SLACK_VISIBLE_CHANNEL: {
      if (!Array.isArray(data.keys)) return;
      const next = data.keys
        .filter((key): key is string => typeof key === "string" && key.startsWith("slack:"))
        .slice(0, MAX_WATCHED_VISIBLE_MESSAGES);
      usePantherWebviewStore.getState().setSlackVisibleKeys(next);
      return;
    }
    case SLACK_ASK_CHANNEL: {
      const channelId = asString(data.channelId);
      const ts = asString(data.ts);
      if (channelId && ts) {
        activeSlackHandlers()?.onAsk(channelId, ts, asString(data.threadTs));
      }
      return;
    }
    case SLACK_OPEN_SESSION_CHANNEL: {
      const environmentId = asString(data.environmentId);
      const threadId = asString(data.threadId);
      if (environmentId && threadId) {
        activeSlackHandlers()?.onOpenSession(environmentId, threadId);
      }
      return;
    }
    case SLACK_UNLINK_SESSION_CHANNEL: {
      const itemId = asString(data.itemId);
      const environmentId = asString(data.environmentId);
      const threadId = asString(data.threadId);
      if (itemId && environmentId && threadId) {
        unlinkItemsFromSession(sessionRef({ environmentId, threadId }), [itemId]);
      }
      return;
    }
    default:
      return;
  }
}

export function activatePantherWebview(id: PantherWebviewId, initialUrl?: string): void {
  usePantherWebviewStore.getState().activate(id, initialUrl);
}

/** A local sign-out must also unmount the persistent guest and discard its queued navigation. */
export function forgetPantherWebview(id: PantherWebviewId): void {
  elements.delete(id);
  pendingUrls.delete(id);
  if (id === "slack") latestSlackPresence = {};
  usePantherWebviewStore.setState((state) => {
    const activated = { ...state.activated };
    const domReady = { ...state.domReady };
    delete activated[id];
    delete domReady[id];
    return {
      activated,
      domReady,
      ...(id === "slack"
        ? { slackContext: { teamId: null, channelId: null }, slackVisibleKeys: [] }
        : {}),
    };
  });
}

export function pantherWebviewGoBack(id: PantherWebviewId): void {
  const webview = elements.get(id);
  if (webview?.canGoBack()) webview.goBack();
}

export function pantherWebviewGoForward(id: PantherWebviewId): void {
  const webview = elements.get(id);
  if (webview?.canGoForward()) webview.goForward();
}

export function pantherWebviewReload(id: PantherWebviewId): void {
  elements.get(id)?.reload();
}

export function pantherWebviewLoadUrl(id: PantherWebviewId, url: string): void {
  const webview = elements.get(id);
  if (webview && usePantherWebviewStore.getState().domReady[id]) {
    pendingUrls.delete(id);
    void webview.loadURL(url).catch(() => undefined);
    return;
  }
  pendingUrls.set(id, url);
}
