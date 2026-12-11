import { useSearch } from "@tanstack/react-router";
import type { DesktopPreviewWebviewConfig } from "@t3tools/contracts";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";

import { useAskThread } from "../ai/askThread";
import { errorMessage } from "../errorMessage";
import { presentRefs, slackMessageRef } from "../links/itemRef";
import { sessionRef, useItemSessions } from "../links/itemSessionsStore";
import { sessionDisplay } from "../links/presenceDisplay";
import { usePeople } from "../people/peopleDirectory";
import { PantherPage } from "../PantherPage";
import { slackMessageKey } from "../selection/items";
import { type SelectableItem, toggleSelected, useSelection } from "../selection/selectionStore";
import { openSessionInPanel } from "../sessions/sessionPanelStore";
import { messageBriefItem, promptConversationLabel, slackMessageObject } from "./agentPrompt";
import { mrkdwnToPlainText, parseMrkdwn, type MentionNames } from "./mrkdwn";
import { fetchMessage, fetchPermalink, type SlackMessage } from "./slackApi";
import { conversationTitle, messageAuthor, messageBodies, tsToParam } from "./slackLogic";
import { SLACK_WEB_HOME_URL, slackSearchMessageTs, slackWebUrl } from "./slackRoute";
import {
  ensureBots,
  ensureConversation,
  ensureSlackDirectory,
  ensureUsers,
  markChannelReadLocally,
  readSlackDirectory,
  useSlackState,
} from "./slackStore";

const DEFAULT_ASK_QUESTION = "Help me with this message.";
const MAX_WATCHED_VISIBLE_MESSAGES = 120;

// Mirrors PANTHER_SLACK_* channels in apps/desktop/src/panther/channels.ts.
const SLACK_CONTEXT_CHANNEL = "panther:slack-context";
const SLACK_VISIBLE_CHANNEL = "panther:slack-visible";
const SLACK_ASK_CHANNEL = "panther:slack-ask";
const SLACK_SELECT_CHANNEL = "panther:slack-select";
const SLACK_OPEN_SESSION_CHANNEL = "panther:slack-open-session";
const SLACK_PRESENCE_CHANNEL = "panther:slack-presence";
const SLACK_SELECTED_CHANNEL = "panther:slack-selected";

type SlackWebviewElement = HTMLElementTagNameMap["webview"] & {
  readonly canGoBack: () => boolean;
  readonly goBack: () => void;
  readonly reload: () => void;
  readonly loadURL: (url: string) => Promise<void>;
  readonly send: (channel: string, ...args: ReadonlyArray<unknown>) => void;
};

interface PresenceBadge {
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

interface IpcMessageEvent extends Event {
  readonly channel?: string;
  readonly args?: ReadonlyArray<unknown>;
}

let cachedWebviewConfig: DesktopPreviewWebviewConfig | null = null;
let pendingWebviewConfig: Promise<DesktopPreviewWebviewConfig | null> | null = null;

function loadSlackWebviewConfig(): Promise<DesktopPreviewWebviewConfig | null> {
  if (cachedWebviewConfig !== null) return Promise.resolve(cachedWebviewConfig);
  const getter = window.desktopBridge?.getSlackWebviewConfig;
  if (getter === undefined) return Promise.resolve(null);
  pendingWebviewConfig ??= getter()
    .then((config) => {
      cachedWebviewConfig = config;
      return config;
    })
    .catch(() => null)
    .finally(() => {
      pendingWebviewConfig = null;
    });
  return pendingWebviewConfig;
}

function useSlackWebviewConfig(): DesktopPreviewWebviewConfig | null {
  const [config, setConfig] = useState<DesktopPreviewWebviewConfig | null>(cachedWebviewConfig);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches Electron's Slack webview session config once per desktop run
  useEffect(() => {
    if (!isElectron || config !== null) return;
    let cancelled = false;
    void loadSlackWebviewConfig().then((loaded) => {
      if (!cancelled && loaded !== null) setConfig(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [config]);
  return config;
}

function buildSlackHelpers() {
  const directory = readSlackDirectory();
  const users = directory?.users ?? new Map();
  const bots = directory?.bots ?? new Map();
  const conversationsById = directory?.conversationsById ?? new Map();
  const myUserId = directory?.identity.user_id ?? "";
  const author = (message: SlackMessage) => messageAuthor(message, users, bots);
  const names: MentionNames = {
    user: (id: string) => users.get(id)?.profile?.display_name || users.get(id)?.real_name,
    channel: (id: string) => conversationsById.get(id)?.name,
  };
  return { directory, users, conversationsById, myUserId, author, names };
}

function fallbackPermalink(channel: string, ts: string, threadTs?: string | null): string | null {
  const base = readSlackDirectory()?.identity.url;
  if (!base) return null;
  const reply = threadTs !== undefined && threadTs !== null && threadTs !== ts;
  return `${base}archives/${channel}/${tsToParam(ts)}${
    reply ? `?${new URLSearchParams({ thread_ts: threadTs, cid: channel })}` : ""
  }`;
}

async function resolveSlackMessagePayload(channelId: string, ts: string, threadTs?: string | null) {
  await ensureConversation(channelId);
  const [message, fetchedPermalink] = await Promise.all([
    fetchMessage(channelId, ts, threadTs),
    fetchPermalink(channelId, ts).catch(() => null),
  ]);
  if (message === null) {
    throw new Error("Could not load that Slack message. Make sure Slack is connected in Settings.");
  }
  await Promise.all([
    ensureUsers([message.user, ...(message.reply_users ?? [])]),
    ensureBots([message]),
  ]);
  const { conversationsById, users, myUserId, author, names } = buildSlackHelpers();
  const conversation = conversationsById.get(channelId);
  const label = conversation ? promptConversationLabel(conversation, users, myUserId) : "Slack";
  const channelTitle = conversation ? conversationTitle(conversation, users, myUserId) : "Slack";
  const sender = author(message).name;
  const plainBody = messageBodies(message)
    .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const title = plainBody
    ? `${sender} in ${channelTitle}: ${plainBody.slice(0, 72)}`
    : `${sender} in ${channelTitle}`;
  const permalink =
    fetchedPermalink ?? fallbackPermalink(channelId, ts, message.thread_ts ?? threadTs);
  const ref = slackMessageRef(channelId, ts, title, plainBody || message.text);
  const item = messageBriefItem({
    channel: channelId,
    conversation: label,
    message,
    permalink,
    author,
    names,
  });
  const object = await slackMessageObject({
    channel: channelId,
    conversation: label,
    message,
    title: ref?.title ?? item.title,
    ref,
    permalink,
    author,
    names,
  });
  return { item, ref, object, title };
}

function buildSlackSelectableItem(
  channelId: string,
  ts: string,
  threadTs?: string | null,
): SelectableItem {
  const { conversationsById, users, myUserId } = buildSlackHelpers();
  const conversation = conversationsById.get(channelId);
  const title = conversation
    ? `Message in ${conversationTitle(conversation, users, myUserId)}`
    : "Slack message";
  return {
    key: slackMessageKey(channelId, ts),
    kind: "slack-message",
    title,
    load: async () => {
      const { ref, object } = await resolveSlackMessagePayload(channelId, ts, threadTs);
      return { ref, content: object.body, object };
    },
  };
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Slack inside Panther: on desktop, embeds the real Slack web client in a dedicated persistent
 * `<webview>` with huddle screen sharing and an ID-only overlay bridge (teammate presence, hover
 * "Ask agent", and Cmd/Ctrl-click selection). On web, links out to Slack in a browser tab.
 */
export function SlackPage() {
  const search = useSearch({ from: "/_chat/slack" });
  const directory = useSlackState((state) => state.directory);
  const webviewRef = useRef<SlackWebviewElement | null>(null);
  const [activeContext, setActiveContext] = useState<{
    readonly teamId: string | null;
    readonly channelId: string | null;
  }>({ teamId: null, channelId: null });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory for channel deep-linking and WorkObject names
  useEffect(ensureSlackDirectory, []);

  const directoryTeamId =
    directory.status === "ready" ? directory.directory.identity.team_id : null;
  const teamId = activeContext.teamId ?? directoryTeamId;
  const targetChannelId = search.c;
  const targetMessageTs = slackSearchMessageTs(search);
  const externalUrl = slackWebUrl(
    teamId,
    targetChannelId ?? activeContext.channelId ?? undefined,
    targetChannelId ? targetMessageTs : null,
  );
  const canEmbed = isElectron && window.desktopBridge?.getSlackWebviewConfig !== undefined;

  return (
    <PantherPage
      title="Slack"
      actions={
        <>
          {canEmbed ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Back"
                onClick={() => {
                  if (webviewRef.current?.canGoBack()) webviewRef.current.goBack();
                }}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Reload"
                onClick={() => webviewRef.current?.reload()}
              >
                <RefreshIcon size="md" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open in browser"
            render={<a href={externalUrl} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
        </>
      }
    >
      {canEmbed ? (
        <SlackWebviewSurface
          teamId={teamId}
          targetChannelId={targetChannelId}
          targetMessageTs={targetMessageTs}
          onWebview={(webview) => {
            webviewRef.current = webview;
          }}
          onContextChange={setActiveContext}
        />
      ) : (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Slack opens in the desktop app</EmptyTitle>
            <EmptyDescription>
              Slack can’t be embedded in a browser tab, so it opens in a new one here.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" render={<a href={externalUrl} target="_blank" rel="noreferrer" />}>
            Open Slack in browser
            <ExternalLinkIcon />
          </Button>
        </Empty>
      )}
    </PantherPage>
  );
}

/**
 * Optional keep-alive wrapper for mounting a persistent Slack `<webview>` at app-layout level so
 * active Slack huddles stay connected while navigating to other Panther pages.
 */
export function SlackKeepAliveHost({
  active,
  channelId,
  messageTs,
  onContextChange,
  onWebview,
}: {
  readonly active: boolean;
  readonly channelId?: string | undefined;
  readonly messageTs?: string | null | undefined;
  readonly onContextChange?: (context: {
    readonly teamId: string | null;
    readonly channelId: string | null;
  }) => void;
  readonly onWebview?: (webview: SlackWebviewElement | null) => void;
}) {
  const directory = useSlackState((state) => state.directory);
  const teamId = directory.status === "ready" ? directory.directory.identity.team_id : null;
  if (!isElectron || window.desktopBridge?.getSlackWebviewConfig === undefined) return null;
  return (
    <div
      aria-hidden={!active}
      className={active ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}
    >
      <SlackWebviewSurface
        teamId={teamId}
        targetChannelId={channelId}
        targetMessageTs={messageTs ?? null}
        onWebview={(webview) => onWebview?.(webview)}
        onContextChange={(context) => onContextChange?.(context)}
      />
    </div>
  );
}

function SlackWebviewSurface({
  teamId,
  targetChannelId,
  targetMessageTs,
  onWebview,
  onContextChange,
}: {
  readonly teamId: string | null;
  readonly targetChannelId: string | undefined;
  readonly targetMessageTs: string | null;
  readonly onWebview: (webview: SlackWebviewElement | null) => void;
  readonly onContextChange: (context: {
    readonly teamId: string | null;
    readonly channelId: string | null;
  }) => void;
}) {
  const config = useSlackWebviewConfig();
  const ask = useAskThread();
  const selection = useSelection();
  const webviewRef = useRef<SlackWebviewElement | null>(null);
  const domReadyRef = useRef(false);
  const [domReady, setDomReady] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<ReadonlyArray<string>>([]);
  const [initialUrl] = useState(() =>
    targetChannelId && teamId
      ? slackWebUrl(teamId, targetChannelId, targetMessageTs)
      : SLACK_WEB_HOME_URL,
  );
  const lastNavigatedTargetRef = useRef<string | null>(
    targetChannelId && teamId ? `${teamId}:${targetChannelId}:${targetMessageTs ?? ""}` : null,
  );
  const askingKeysRef = useRef(new Set<string>());
  const latestPresenceRef = useRef<Record<string, ReadonlyArray<PresenceBadge>>>({});

  const selectedSlackKeys = selection
    .filter((item) => item.kind === "slack-message")
    .map((item) => item.key);
  const selectedKeysSignature = selectedSlackKeys.join(",");

  const sendSelectedKeys = useStableCallback((keys: ReadonlyArray<string>) => {
    const webview = webviewRef.current;
    if (!webview || !domReadyRef.current) return;
    try {
      webview.send(SLACK_SELECTED_CHANNEL, {
        type: SLACK_SELECTED_CHANNEL,
        keys,
      });
    } catch {
      // Guest may be navigating or destroyed.
    }
  });

  const pushSelection = useEffectEvent(() => {
    sendSelectedKeys(selectedSlackKeys);
  });

  const pushPresence = useStableCallback((items: Record<string, ReadonlyArray<PresenceBadge>>) => {
    latestPresenceRef.current = items;
    const webview = webviewRef.current;
    if (!webview || !domReadyRef.current) return;
    try {
      webview.send(SLACK_PRESENCE_CHANNEL, {
        type: SLACK_PRESENCE_CHANNEL,
        items,
      });
    } catch {
      // Guest may be navigating or destroyed.
    }
  });

  const handleAsk = useEffectEvent(
    async (channelId: string, ts: string, threadTs: string | null) => {
      const key = slackMessageKey(channelId, ts);
      if (askingKeysRef.current.has(key)) return;
      askingKeysRef.current.add(key);
      try {
        const { item, ref, object, title } = await resolveSlackMessagePayload(
          channelId,
          ts,
          threadTs,
        );
        await ask(item, DEFAULT_ASK_QUESTION, {
          links: presentRefs([ref]),
          objects: [object],
          title,
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Couldn't open agent for Slack message",
          description: errorMessage(error),
        });
      } finally {
        askingKeysRef.current.delete(key);
      }
    },
  );

  const handleIpcMessage = useEffectEvent((rawEvent: Event) => {
    const event = rawEvent as IpcMessageEvent;
    const channel = event.channel;
    const payload = event.args?.[0];
    if (typeof payload !== "object" || payload === null) return;
    const data = payload as Record<string, unknown>;

    switch (channel) {
      case SLACK_CONTEXT_CHANNEL: {
        const nextTeamId = asString(data.teamId);
        const nextChannelId = asString(data.channelId);
        onContextChange({ teamId: nextTeamId, channelId: nextChannelId });
        if (nextChannelId !== null) markChannelReadLocally(nextChannelId);
        return;
      }
      case SLACK_VISIBLE_CHANNEL: {
        if (!Array.isArray(data.keys)) return;
        const next = data.keys
          .filter((key): key is string => typeof key === "string" && key.startsWith("slack:"))
          .slice(0, MAX_WATCHED_VISIBLE_MESSAGES);
        setVisibleKeys(next);
        return;
      }
      case SLACK_ASK_CHANNEL: {
        const channelId = asString(data.channelId);
        const ts = asString(data.ts);
        if (channelId && ts) void handleAsk(channelId, ts, asString(data.threadTs));
        return;
      }
      case SLACK_SELECT_CHANNEL: {
        const channelId = asString(data.channelId);
        const ts = asString(data.ts);
        if (channelId && ts) {
          toggleSelected(buildSlackSelectableItem(channelId, ts, asString(data.threadTs)));
        }
        return;
      }
      case SLACK_OPEN_SESSION_CHANNEL: {
        const environmentId = asString(data.environmentId);
        const threadId = asString(data.threadId);
        if (environmentId && threadId) {
          openSessionInPanel(sessionRef({ environmentId, threadId }));
        }
        return;
      }
      default:
        return;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Electron <webview> DOM lifecycle and overlay IPC events
  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview || config === null) return;
    const onDomReady = () => {
      domReadyRef.current = true;
      setDomReady(true);
      pushSelection();
      pushPresence(latestPresenceRef.current);
    };
    webview.addEventListener("dom-ready", onDomReady);
    webview.addEventListener("ipc-message", handleIpcMessage);
    return () => {
      domReadyRef.current = false;
      webview.removeEventListener("dom-ready", onDomReady);
      webview.removeEventListener("ipc-message", handleIpcMessage);
    };
  }, [config, pushPresence]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs Panther's selection store into the Slack webview overlay
  useEffect(() => {
    if (!domReady) return;
    sendSelectedKeys(selectedKeysSignature === "" ? [] : selectedKeysSignature.split(","));
  }, [domReady, selectedKeysSignature, sendSelectedKeys]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates the embedded Slack webview when a deep-link channel/message changes
  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview || !domReady || !targetChannelId || !teamId) return;
    const targetKey = `${teamId}:${targetChannelId}:${targetMessageTs ?? ""}`;
    if (lastNavigatedTargetRef.current === targetKey) return;
    lastNavigatedTargetRef.current = targetKey;
    const url = slackWebUrl(teamId, targetChannelId, targetMessageTs);
    void webview.loadURL(url).catch(() => undefined);
  }, [domReady, teamId, targetChannelId, targetMessageTs]);

  if (config === null) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <>
      <SlackPresenceRelay visibleKeys={visibleKeys} onPresence={pushPresence} />
      <webview
        ref={(element) => {
          const webview = element as SlackWebviewElement | null;
          webviewRef.current = webview;
          onWebview(webview);
        }}
        // Electron needs allowpopups at attachment. React drops boolean values for unknown attributes.
        {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
        src={initialUrl}
        partition={config.partition}
        webpreferences={config.webPreferences}
        {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
        className="flex min-h-0 flex-1 bg-background"
      />
    </>
  );
}

/**
 * Watches `useItemSessions` for only the Slack message IDs currently visible in the webview, and
 * batches live presence badge updates into a single IPC push per animation frame.
 */
function SlackPresenceRelay({
  visibleKeys,
  onPresence,
}: {
  readonly visibleKeys: ReadonlyArray<string>;
  readonly onPresence: (items: Record<string, ReadonlyArray<PresenceBadge>>) => void;
}) {
  const people = usePeople();
  const visibleKeysRef = useRef<ReadonlyArray<string>>(visibleKeys);
  const badgesRef = useRef(new Map<string, ReadonlyArray<PresenceBadge>>());
  const scheduledRef = useRef(false);
  const lastSignatureRef = useRef("");

  const scheduleFlush = useStableCallback(() => {
    if (scheduledRef.current) return;
    scheduledRef.current = true;
    window.requestAnimationFrame(() => {
      scheduledRef.current = false;
      const active = new Set(visibleKeysRef.current);
      const items: Record<string, ReadonlyArray<PresenceBadge>> = {};
      for (const [key, badges] of badgesRef.current) {
        if (!active.has(key)) {
          badgesRef.current.delete(key);
          continue;
        }
        if (badges.length > 0) items[key] = badges;
      }
      const signature = JSON.stringify(items);
      if (signature === lastSignatureRef.current) return;
      lastSignatureRef.current = signature;
      onPresence(items);
    });
  });

  const report = useStableCallback((id: string, badges: ReadonlyArray<PresenceBadge>) => {
    if (badges.length === 0) badgesRef.current.delete(id);
    else badgesRef.current.set(id, badges);
    scheduleFlush();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes presence entries for messages that scrolled out of view
  useEffect(() => {
    visibleKeysRef.current = visibleKeys;
    scheduleFlush();
  }, [visibleKeys, scheduleFlush]);

  return (
    <>
      {visibleKeys.map((id) => (
        <SlackPresenceWatcher key={id} id={id} people={people} onBadges={report} />
      ))}
    </>
  );
}

function SlackPresenceWatcher({
  id,
  people,
  onBadges,
}: {
  readonly id: string;
  readonly people: ReturnType<typeof usePeople>;
  readonly onBadges: (id: string, badges: ReadonlyArray<PresenceBadge>) => void;
}) {
  const sessions = useItemSessions(id);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relays live itemSessionsStore updates into the webview presence map
  useEffect(() => {
    const badges: ReadonlyArray<PresenceBadge> = sessions.map((session) => {
      const display = sessionDisplay(session);
      const person = people?.get(session.owner.toLowerCase());
      return {
        owner: session.owner,
        name: person?.name ?? display.name,
        ...(person?.photo ? { photo: person.photo } : {}),
        status: display.status,
        statusLabel: display.statusLabel,
        title: display.title,
        mine: session.mine,
        environmentId: display.thread?.environmentId ?? null,
        threadId: display.thread?.threadId ?? null,
      };
    });
    onBadges(id, badges);
    return () => onBadges(id, []);
  }, [id, sessions, people, onBadges]);

  return null;
}
