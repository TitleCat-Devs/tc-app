import { useEffect, useEffectEvent } from "react";

/** Runs `tick` every `intervalMs` while the tab is visible, and once when it becomes visible again. */
export function useVisibleInterval(tick: () => void, intervalMs: number) {
  const onTick = useEffectEvent(tick);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Slack on a timer that pauses while the tab is hidden
  useEffect(() => {
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.visibilityState === "visible")
        timer = window.setInterval(() => onTick(), intervalMs);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") onTick();
      start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs]);
}
