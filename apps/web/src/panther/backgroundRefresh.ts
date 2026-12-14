import { onTitlecatSessionReset, titlecatSessionEpoch } from "./titlecat/titlecatSession";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";

/**
 * Runs `run` once when enabled, then every `intervalMs` while the window is visible, and again
 * when the window comes back into view or regains focus. Runs never overlap, and the visibility
 * and focus triggers wait at least `minGapMs` after the last run.
 */
export function useBackgroundRefresh(
  run: () => Promise<unknown>,
  intervalMs: number,
  enabled: boolean,
  minGapMs = 30_000,
) {
  const onRun = useEffectEvent(run);
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const last = useRef<{ epoch: number; at: number; running: boolean } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes remote data on a timer that pauses while the window is hidden
  useEffect(() => {
    if (!enabled) {
      last.current = null;
      return;
    }
    let timer: number | undefined;
    const tick = (force: boolean) => {
      if (epoch !== titlecatSessionEpoch() || document.visibilityState !== "visible") return;
      const previous = last.current;
      const at = Date.now();
      if (
        previous?.epoch === epoch &&
        (previous.running || (!force && at - previous.at < minGapMs))
      )
        return;
      const next = { epoch, at, running: true };
      last.current = next;
      void onRun()
        .catch(() => undefined)
        .finally(() => {
          next.running = false;
        });
    };
    const schedule = () => {
      window.clearInterval(timer);
      timer =
        document.visibilityState === "visible"
          ? window.setInterval(() => tick(true), intervalMs)
          : undefined;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") tick(false);
      schedule();
    };
    const onFocus = () => tick(false);
    tick(false);
    schedule();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, intervalMs, minGapMs, epoch]);
}
