import { useAtomValue } from "@effect/atom-react";
import { type DesktopPreviewWebviewConfig, EnvironmentId } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  browserSurfaceElementId,
  resolveBrowserSurfacePanelRect,
  useBrowserSurfaceStore,
} from "../../browser/browserSurfaceStore";
import { resolveHostedBrowserWebviewWrapperStyle } from "../../browser/hostedBrowserWebviewStyle";
import {
  PreviewWebviewConfigLoadError,
  usePreviewWebviewConfig,
} from "../../browser/previewWebviewConfigState";
import { previewBridge } from "../../components/preview/previewBridge";
import { isElectron } from "../../env";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useItemSessions } from "../links/itemSessionsStore";
import { sessionDisplay } from "../links/presenceDisplay";
import { usePeople } from "../people/peopleDirectory";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import {
  attachPantherWebviewElement,
  handleSlackWebviewIpcMessage,
  notifyPantherWebviewDomReady,
  PANTHER_WEBVIEW_IDS,
  pantherWebviewTabId,
  pushSlackPresence,
  type PantherWebviewElement,
  type PantherWebviewId,
  type SlackPresenceBadge,
  usePantherWebviewStore,
} from "./pantherWebviewStore";

const CALENDAR_URL = "https://calendar.google.com/calendar/u/0/r";
const TITLECAT_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;
const MEETING_BROWSER_SCOPE = EnvironmentId.make("panther-meetings");
const TITLECAT_BROWSER_PROFILE = "panther-titlecat";
const CONFIG_STALE_TIME_MS = 5 * 60_000;
const CONFIG_IDLE_TTL_MS = 10 * 60_000;
const HIDDEN_WEBVIEW_SIZE = { width: 960, height: 720 } as const;

interface IpcMessageEvent extends Event {
  readonly channel?: string;
  readonly args?: ReadonlyArray<unknown>;
}

const calendarWebviewConfigAtom = Atom.make(() => {
  const bridge = previewBridge;
  if (bridge === null) return Effect.succeed<DesktopPreviewWebviewConfig | null>(null);
  return Effect.tryPromise({
    try: () => bridge.getPreviewConfig(MEETING_BROWSER_SCOPE, undefined, false),
    catch: (cause) =>
      new PreviewWebviewConfigLoadError({ environmentId: MEETING_BROWSER_SCOPE, cause }),
  });
}).pipe(
  Atom.swr({ staleTime: CONFIG_STALE_TIME_MS, revalidateOnMount: true }),
  Atom.setIdleTTL(CONFIG_IDLE_TTL_MS),
  Atom.withLabel("panther:calendar-webview-config"),
);

let cachedSlackConfig: DesktopPreviewWebviewConfig | null = null;
let pendingSlackConfig: Promise<DesktopPreviewWebviewConfig | null> | null = null;

function loadSlackWebviewConfig(): Promise<DesktopPreviewWebviewConfig | null> {
  if (cachedSlackConfig !== null) return Promise.resolve(cachedSlackConfig);
  const getter = window.desktopBridge?.getSlackWebviewConfig;
  if (getter === undefined) return Promise.resolve(null);
  pendingSlackConfig ??= getter()
    .then((config) => {
      cachedSlackConfig = config;
      return config;
    })
    .catch(() => null)
    .finally(() => {
      pendingSlackConfig = null;
    });
  return pendingSlackConfig;
}

function useSlackWebviewConfig(): DesktopPreviewWebviewConfig | null {
  const [config, setConfig] = useState<DesktopPreviewWebviewConfig | null>(cachedSlackConfig);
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

function HostedPantherWebviewFrame({
  id,
  initialSrc,
  config,
  allowPopups,
  backgroundClass,
  attachSlackIpc = false,
}: {
  readonly id: PantherWebviewId;
  readonly initialSrc: string;
  readonly config: DesktopPreviewWebviewConfig | null;
  readonly allowPopups: boolean;
  readonly backgroundClass: string;
  readonly attachSlackIpc?: boolean;
}) {
  const tabId = pantherWebviewTabId(id);
  const [src] = useState(initialSrc);
  const webviewRef = useRef<PantherWebviewElement | null>(null);
  const presentation = useBrowserSurfaceStore(
    useShallow((state) => {
      const current = state.byTabId[tabId];
      return {
        cornerRadius: current?.cornerRadius ?? 0,
        rect: resolveBrowserSurfacePanelRect(state.byTabId, tabId),
        visible: current?.visible ?? false,
        zIndex: current?.zIndex ?? 30,
      };
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Electron <webview> lifecycle and Slack overlay IPC events once for app lifetime
  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview || config === null) return;
    const onDomReady = () => notifyPantherWebviewDomReady(id);
    const onIpcMessage = (rawEvent: Event) => {
      const event = rawEvent as IpcMessageEvent;
      handleSlackWebviewIpcMessage(event.channel, event.args?.[0]);
    };
    webview.addEventListener("dom-ready", onDomReady);
    if (attachSlackIpc) webview.addEventListener("ipc-message", onIpcMessage);
    return () => {
      webview.removeEventListener("dom-ready", onDomReady);
      if (attachSlackIpc) webview.removeEventListener("ipc-message", onIpcMessage);
    };
  }, [attachSlackIpc, config, id]);

  if (config === null) return null;

  const active = presentation.visible && presentation.rect !== null;
  const wrapperStyle = resolveHostedBrowserWebviewWrapperStyle({
    active,
    renderingActive: false,
    cornerRadius: presentation.cornerRadius,
    zIndex: presentation.zIndex,
    rect: presentation.rect,
    hiddenSize: HIDDEN_WEBVIEW_SIZE,
  });

  return (
    <div
      id={browserSurfaceElementId(tabId)}
      className="fixed overflow-hidden"
      style={wrapperStyle}
      aria-hidden={!active || undefined}
      data-panther-webview-host={id}
    >
      <webview
        ref={(element) => {
          const webview = element as PantherWebviewElement | null;
          webviewRef.current = webview;
          attachPantherWebviewElement(id, webview);
        }}
        {...(allowPopups
          ? ({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })
          : {})}
        src={src}
        partition={config.partition}
        webpreferences={config.webPreferences}
        {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
        className={cn("size-full", backgroundClass)}
      />
    </div>
  );
}

function SlackPresenceRelay() {
  const visibleKeys = usePantherWebviewStore((state) => state.slackVisibleKeys);
  const people = usePeople();
  const visibleKeysRef = useRef<ReadonlyArray<string>>(visibleKeys);
  const badgesRef = useRef(new Map<string, ReadonlyArray<SlackPresenceBadge>>());
  const scheduledRef = useRef(false);
  const lastSignatureRef = useRef("");

  const scheduleFlush = useStableCallback(() => {
    if (scheduledRef.current) return;
    scheduledRef.current = true;
    window.requestAnimationFrame(() => {
      scheduledRef.current = false;
      const active = new Set(visibleKeysRef.current);
      const items: Record<string, ReadonlyArray<SlackPresenceBadge>> = {};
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
      pushSlackPresence(items);
    });
  });

  const report = useStableCallback((id: string, badges: ReadonlyArray<SlackPresenceBadge>) => {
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
  readonly onBadges: (id: string, badges: ReadonlyArray<SlackPresenceBadge>) => void;
}) {
  const sessions = useItemSessions(id);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relays live itemSessionsStore updates into the persistent Slack webview
  useEffect(() => {
    const badges: ReadonlyArray<SlackPresenceBadge> = sessions.map((session) => {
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

function HostedSlackWebview({ initialUrl }: { readonly initialUrl?: string | undefined }) {
  const config = useSlackWebviewConfig();
  return (
    <>
      <SlackPresenceRelay />
      <HostedPantherWebviewFrame
        id="slack"
        initialSrc={initialUrl ?? SLACK_WEB_HOME_URL}
        config={config}
        allowPopups
        backgroundClass="bg-white"
        attachSlackIpc
      />
    </>
  );
}

function HostedCalendarWebview() {
  const config = AsyncResult.getOrElse(useAtomValue(calendarWebviewConfigAtom), () => null);
  return (
    <HostedPantherWebviewFrame
      id="calendar"
      initialSrc={CALENDAR_URL}
      config={config}
      allowPopups
      backgroundClass="bg-white"
    />
  );
}

function HostedTitlecatWebview() {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  return <HostedTitlecatWebviewWithEnv environmentId={environmentId} />;
}

function HostedTitlecatWebviewWithEnv({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const config = usePreviewWebviewConfig(environmentId, TITLECAT_BROWSER_PROFILE);
  return (
    <HostedPantherWebviewFrame
      id="titlecat"
      initialSrc={TITLECAT_URL}
      config={config}
      allowPopups={false}
      backgroundClass="bg-background"
    />
  );
}

/**
 * Keeps Panther's embedded desktop webviews (Slack, Calendar, TitleCat) mounted outside the router
 * so switching threads, creating new drafts, or moving between full-page and right-panel tabs never
 * destroys or reloads them.
 */
export function PantherWebviewHost() {
  const activated = usePantherWebviewStore((state) => state.activated);
  if (!isElectron) return null;

  return (
    <div className="contents" data-panther-webview-root="">
      {PANTHER_WEBVIEW_IDS.map((id) => {
        const entry = activated[id];
        if (entry === undefined) return null;
        switch (id) {
          case "calendar":
            return <HostedCalendarWebview key={id} />;
          case "slack":
            return <HostedSlackWebview key={id} initialUrl={entry.initialUrl} />;
          case "titlecat":
            return <HostedTitlecatWebview key={id} />;
        }
      })}
    </div>
  );
}
