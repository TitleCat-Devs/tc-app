import { useAtomValue } from "@effect/atom-react";
import { type DesktopPreviewWebviewConfig, EnvironmentId } from "@t3tools/contracts";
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
import { PreviewWebviewConfigLoadError } from "../../browser/previewWebviewConfigState";
import { previewBridge } from "../../components/preview/previewBridge";
import { isElectron } from "../../env";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { useItemSessions } from "../links/itemSessionsStore";
import { usePeople } from "../people/peopleDirectory";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import { isCurrentSlackWorkspace, useSlackState } from "../slack/slackStore";
import {
  attachPantherWebviewElement,
  handleSlackWebviewIpcMessage,
  notifyPantherWebviewDomReady,
  PANTHER_WEBVIEW_IDS,
  pantherWebviewTabId,
  pushSlackPresence,
  type PantherWebviewElement,
  type PantherWebviewId,
  resetSlackDocument,
  updateSlackNotifications,
  usePantherWebviewStore,
} from "./pantherWebviewStore";

const CALENDAR_URL = "https://calendar.google.com/calendar/u/0/r";
const MEETING_BROWSER_SCOPE = EnvironmentId.make("panther-meetings");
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
  const attach = useStableCallback((element: HTMLElement | null) => {
    const webview = element as PantherWebviewElement | null;
    webviewRef.current = webview;
    attachPantherWebviewElement(id, webview);
  });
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
    const onTitle = (event: Event) =>
      updateSlackNotifications("title" in event ? event.title : null);
    const onIpcMessage = (rawEvent: Event) => {
      const event = rawEvent as IpcMessageEvent;
      handleSlackWebviewIpcMessage(event.channel, event.args?.[0]);
    };
    webview.addEventListener("dom-ready", onDomReady);
    if (attachSlackIpc) {
      webview.addEventListener("did-navigate", resetSlackDocument);
      webview.addEventListener("render-process-gone", resetSlackDocument);
      webview.addEventListener("destroyed", resetSlackDocument);
      webview.addEventListener("page-title-updated", onTitle);
      webview.addEventListener("ipc-message", onIpcMessage);
    }
    return () => {
      webview.removeEventListener("dom-ready", onDomReady);
      if (attachSlackIpc) {
        webview.removeEventListener("did-navigate", resetSlackDocument);
        webview.removeEventListener("render-process-gone", resetSlackDocument);
        webview.removeEventListener("destroyed", resetSlackDocument);
        webview.removeEventListener("page-title-updated", onTitle);
        webview.removeEventListener("ipc-message", onIpcMessage);
      }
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
    hiddenSize: presentation.rect ?? HIDDEN_WEBVIEW_SIZE,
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
        ref={attach}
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
  const teamId = usePantherWebviewStore((state) => state.slackContext.teamId);
  const enabled = usePantherWebviewStore(
    (state) => state.showSlackSessions && state.domReady.slack,
  );
  const directory = useSlackState((state) =>
    state.directory.status === "ready" ? state.directory.directory : null,
  );
  const people = usePeople();
  const frame = useRef<number | null>(null);
  const flush = useStableCallback(() => {
    frame.current = null;
    pushSlackPresence(people);
  });
  const scheduleFlush = useStableCallback(() => {
    if (frame.current === null) frame.current = window.requestAnimationFrame(flush);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear retired badges and refresh the persistent guest after navigation or directory updates
  useEffect(() => {
    if (enabled && visibleKeys.length && teamId && directory) scheduleFlush();
    else pushSlackPresence(people);
    return () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [enabled, visibleKeys, teamId, directory, people, scheduleFlush]);

  if (!enabled || !isCurrentSlackWorkspace(directory, teamId)) return null;
  return visibleKeys.map((id) => (
    <SlackPresenceWatcher key={id} id={id} onChange={scheduleFlush} />
  ));
}

function SlackPresenceWatcher({
  id,
  onChange,
}: {
  readonly id: string;
  readonly onChange: () => void;
}) {
  const sessions = useItemSessions(id);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- batch simultaneous changes to different messages into one guest update
  useEffect(onChange, [sessions, onChange]);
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

/**
 * Keeps Panther's embedded desktop webviews (Slack, Calendar) mounted outside the router so
 * switching threads, creating new drafts, or moving between full-page and right-panel tabs never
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
        }
      })}
    </div>
  );
}
