import { use, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { usePantherPanelHost } from "../panel/pantherRouter";
import {
  isTitlecatSignInRequired,
  titlecatErrorCode,
  titlecatErrorStatus,
} from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn, type TitlecatQueryState } from "../useTitlecatQuery";

const threadQueries = new Set<() => void>();

function watchVisibility(refresh: () => void) {
  document.addEventListener("visibilitychange", refresh);
  return () => document.removeEventListener("visibilitychange", refresh);
}
const isVisible = () => document.visibilityState !== "hidden";
const alwaysVisible = () => true;
const noSubscription = () => () => {};

export function onTeamThreadsChanged(refresh: () => void) {
  threadQueries.add(refresh);
  return () => {
    threadQueries.delete(refresh);
  };
}

export function refreshTeamThreads() {
  for (const refresh of threadQueries) refresh();
}

export function useSessionEpoch() {
  return useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
}

export function sameEmployee(started: number) {
  return titlecatSessionEpoch() === started;
}

function readFailure(error: unknown): TitlecatQueryState<never> {
  if (isTitlecatSignInRequired(error)) return { status: "signed-out" };
  const status = titlecatErrorStatus(error);
  const code = titlecatErrorCode(error);
  return {
    status: "error",
    message:
      code === "unavailable" || code === "private_session" || status === 403 || status === 404
        ? "This session is unavailable or you no longer have access."
        : status === 400
          ? "Couldn’t load that page. Narrow the search or refresh and try again."
          : "Couldn’t load team sessions. Check your connection and refresh.",
  };
}

// A mounted tab may be hidden for hours. Keep its page in memory only, and refresh silently
// while visible. A new search, failed authorization or sign-out must take old content off screen.
export function useSessionQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
  mode: "live" | "once" | "paused" | "off",
  revalidateOnReturn = false,
) {
  const host = usePantherPanelHost();
  const visible = useSyncExternalStore(
    revalidateOnReturn ? watchVisibility : noSubscription,
    revalidateOnReturn ? isVisible : alwaysVisible,
  );
  const active = visible && !use(HiddenThreadContext) && (host?.active ?? true);
  const signedIn = useTitlecatSignedIn();
  const [generation, setGeneration] = useState(0);
  const request = JSON.stringify([key, generation, signedIn]);
  const [result, setResult] = useState<{
    readonly request: string;
    readonly state: TitlecatQueryState<A>;
  }>();
  // An owner can withdraw a transcript while we show another view or hide the panel.
  // Returning to the same request must wait for a fresh access check.
  if (result && (result.request !== request || (!active && revalidateOnReturn)))
    setResult(undefined);
  const loadLatest = useEffectEvent(load);
  const paused = mode === "paused" && result?.request === request;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the visible page and checks live status only in a foreground tab
  useEffect(() => {
    if (!active || !signedIn || paused || mode === "off") return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let refreshScheduled = false;
    let running = false;
    let missed = false;
    const run = () => {
      refreshScheduled = false;
      if (signal.aborted || document.visibilityState === "hidden") return;
      if (running) {
        missed = true;
        return;
      }
      missed = false;
      running = true;
      window.clearTimeout(timer);
      void loadLatest(signal)
        .then(
          (data) => {
            if (!signal.aborted) setResult({ request, state: { status: "ready", data } });
          },
          (error: unknown) => {
            if (!signal.aborted) setResult({ request, state: readFailure(error) });
          },
        )
        .finally(() => {
          running = false;
          if (!signal.aborted && (missed || mode === "live"))
            timer = window.setTimeout(run, missed ? 100 : 30_000);
        });
    };
    const refresh = () => {
      if (running) {
        missed = true;
        return;
      }
      if (refreshScheduled) return;
      refreshScheduled = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 150);
    };
    const stop = mode === "live" ? onTeamThreadsChanged(refresh) : undefined;
    run();
    if (!revalidateOnReturn) document.addEventListener("visibilitychange", run);
    window.addEventListener("online", run);
    return () => {
      stop?.();
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("online", run);
    };
  }, [active, signedIn, mode, paused, request, revalidateOnReturn]);

  const state: TitlecatQueryState<A> = !signedIn
    ? { status: "signed-out" }
    : (active || !revalidateOnReturn) && result?.request === request
      ? result.state
      : { status: "loading" };
  return { ...state, reload: () => setGeneration((current) => current + 1) };
}
