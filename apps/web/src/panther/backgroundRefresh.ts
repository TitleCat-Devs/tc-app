import { useEffect, useEffectEvent } from "react";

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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes remote data on a timer that pauses while the window is hidden
  useEffect(() => {
    if (!enabled) return;
    let running = false;
    let lastRun = 0;
    let timer: number | undefined;
    const tick = (force: boolean) => {
      if (running || (!force && Date.now() - lastRun < minGapMs)) return;
      running = true;
      lastRun = Date.now();
      void onRun()
        .catch(() => undefined)
        .finally(() => {
          running = false;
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
    tick(true);
    schedule();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, intervalMs, minGapMs]);
}
