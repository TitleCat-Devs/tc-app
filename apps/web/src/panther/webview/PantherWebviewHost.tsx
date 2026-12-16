import { type DesktopPreviewWebviewConfig, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  browserSurfaceElementId,
  resolveBrowserSurfacePanelRect,
  useBrowserSurfaceStore,
} from "../../browser/browserSurfaceStore";
import { resolveHostedBrowserWebviewWrapperStyle } from "../../browser/hostedBrowserWebviewStyle";
import { previewBridge } from "../../components/preview/previewBridge";
import { isElectron } from "../../env";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useItemSessions } from "../links/itemSessionsStore";
import { usePeople } from "../people/peopleDirectory";
import { SLACK_WEB_HOME_URL } from "../slack/slackRoute";
import { readVerifiedSlackTeam, useSlackState } from "../slack/slackStore";
import {
  attachPantherWebviewElement,
  failPantherWebview,
  handleSlackWebviewIpcMessage,
  notifyPantherWebviewDomReady,
  PANTHER_WEBVIEW_IDS,
  pantherWebviewTabId,
  pushSlackPresence,
  type PantherWebviewElement,
  type PantherWebviewId,
  resetSlackDocument,
  updatePantherWebviewHistory,
  updateSlackNotifications,
  usePantherWebviewStore,
} from "./pantherWebviewStore";

const CALENDAR_URL = "https://calendar.google.com/calendar/u/0/r";
const MEETING_BROWSER_SCOPE = EnvironmentId.make("panther-meetings");
const HIDDEN_WEBVIEW_SIZE = { width: 960, height: 720 } as const;

interface IpcMessageEvent extends Event {
  readonly channel?: string;
  readonly args?: ReadonlyArray<unknown>;
}

function useWebviewConfig(id: PantherWebviewId) {
  const [config, setConfig] = useState<DesktopPreviewWebviewConfig | null>(null);
  const ready = usePantherWebviewStore((state) => Boolean(state.ready[id]));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch the Electron partition for this guest and ignore late results after a retry
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const loaded =
          id === "slack"
            ? await window.desktopBridge?.getSlackWebviewConfig?.()
            : await previewBridge?.getPreviewConfig(MEETING_BROWSER_SCOPE, undefined, false);
        if (cancelled) return;
        if (loaded) setConfig(loaded);
        else failPantherWebview(id);
      } catch {
        if (!cancelled) failPantherWebview(id);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a blocked guest may never deliver dom-ready or did-fail-load
  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => failPantherWebview(id), 30_000);
    return () => window.clearTimeout(timer);
  }, [id, ready]);
  return config;
}

function HostedPantherWebviewFrame({
  id,
  initialSrc,
}: {
  readonly id: PantherWebviewId;
  readonly initialSrc: string;
}) {
  const config = useWebviewConfig(id);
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
    const onHistory = (event: Event) => {
      if ("isMainFrame" in event && event.isMainFrame) updatePantherWebviewHistory(id);
    };
    const onCrash = () => failPantherWebview(id);
    const onLoadFailure = (event: Event) => {
      // Guest redirects can cancel an earlier navigation with ERR_ABORTED.
      if (
        "isMainFrame" in event &&
        event.isMainFrame &&
        "errorCode" in event &&
        event.errorCode !== -3
      )
        failPantherWebview(id);
    };
    const onTitle = (event: Event) =>
      updateSlackNotifications("title" in event ? event.title : null);
    const onIpcMessage = (rawEvent: Event) => {
      const event = rawEvent as IpcMessageEvent;
      handleSlackWebviewIpcMessage(event.channel, event.args?.[0]);
    };
    webview.addEventListener("dom-ready", onDomReady);
    webview.addEventListener("did-navigate-in-page", onHistory);
    webview.addEventListener("did-fail-load", onLoadFailure);
    webview.addEventListener("render-process-gone", onCrash);
    if (id === "slack") {
      webview.addEventListener("did-navigate", resetSlackDocument);
      webview.addEventListener("destroyed", resetSlackDocument);
      webview.addEventListener("page-title-updated", onTitle);
      webview.addEventListener("ipc-message", onIpcMessage);
    }
    return () => {
      webview.removeEventListener("dom-ready", onDomReady);
      webview.removeEventListener("did-navigate-in-page", onHistory);
      webview.removeEventListener("did-fail-load", onLoadFailure);
      webview.removeEventListener("render-process-gone", onCrash);
      if (id === "slack") {
        webview.removeEventListener("did-navigate", resetSlackDocument);
        webview.removeEventListener("destroyed", resetSlackDocument);
        webview.removeEventListener("page-title-updated", onTitle);
        webview.removeEventListener("ipc-message", onIpcMessage);
      }
    };
  }, [config, id]);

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
      inert={!active}
      data-agent-hidden=""
      data-panther-webview-host={id}
    >
      <webview
        ref={attach}
        aria-label={id === "slack" ? "Slack" : "Google Calendar"}
        {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
        src={src}
        partition={config.partition}
        webpreferences={config.webPreferences}
        {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
        className="size-full bg-white"
      />
    </div>
  );
}

function SlackPresenceRelay() {
  const visibleKeys = usePantherWebviewStore((state) => state.slackVisibleKeys);
  const teamId = usePantherWebviewStore((state) => state.slackContext.teamId);
  const ready = usePantherWebviewStore((state) => Boolean(state.ready.slack));
  const shown = usePantherWebviewStore((state) => state.showSlackSessions);
  const verifiedTeam = useSlackState(readVerifiedSlackTeam);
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
    pushSlackPresence(
      ready && shown && visibleKeys.length && teamId === verifiedTeam ? people : undefined,
    );
    return () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [ready, shown, visibleKeys, teamId, verifiedTeam, people]);

  if (!ready || !teamId || verifiedTeam !== teamId) return null;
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

/**
 * Keeps Panther's embedded desktop webviews (Slack, Calendar) mounted outside the router so
 * switching threads, creating new drafts, or moving between full-page and right-panel tabs never
 * destroys or reloads them.
 */
export function PantherWebviewHost() {
  const activated = usePantherWebviewStore((state) => state.activated);
  const failed = usePantherWebviewStore((state) => state.loadFailed);
  if (!isElectron) return null;

  return (
    <div className="contents" data-panther-webview-root="">
      {activated.slack && !failed.slack ? <SlackPresenceRelay /> : null}
      {PANTHER_WEBVIEW_IDS.map((id) => {
        const entry = activated[id];
        if (!entry || failed[id]) return null;
        return (
          <HostedPantherWebviewFrame
            key={id}
            id={id}
            initialSrc={entry.initialUrl ?? (id === "slack" ? SLACK_WEB_HOME_URL : CALENDAR_URL)}
          />
        );
      })}
    </div>
  );
}
