import type { DesktopBridge, WorkBrowserCommitment, WorkBrowserState } from "@t3tools/contracts";
import { FORK_DEV_URL_SCHEME, FORK_URL_SCHEME } from "@t3tools/shared/forkBrand";
import type { IpcRenderer } from "electron";
import {
  PANTHER_OPEN_WEB_LINK,
  PANTHER_OPEN_SLACK_LINK_CHANNEL,
  PANTHER_WORK_BROWSER,
  PANTHER_WORK_BROWSER_STATE,
} from "../channels.ts";

export function workBrowserBridge(
  platform: string,
  ipc: Pick<IpcRenderer, "invoke" | "on" | "off">,
): Pick<DesktopBridge, "workBrowser"> {
  if (
    platform !== "darwin" ||
    typeof location === "undefined" ||
    !(
      location.href.startsWith(FORK_URL_SCHEME + "://app/") ||
      location.href.startsWith(FORK_DEV_URL_SCHEME + "://app/")
    )
  )
    return {};
  // A click in a guest does not activate the host renderer. Only the exact native
  // handoff may open once without another gesture, even if the panel first has to mount.
  let pending: { url: string; until: number } | null = null;
  return {
    workBrowser: {
      openExternalWebLink: (request) => ipc.invoke(PANTHER_OPEN_SLACK_LINK_CHANNEL, request),
      openSlackLink: (request) => ipc.invoke(PANTHER_OPEN_SLACK_LINK_CHANNEL, request),
      onLink: (open) => {
        const receive = (_event: unknown, url: unknown, destination: unknown) => {
          if (typeof url !== "string") return;
          const handoff = { url, until: performance.now() + 4000 };
          pending = handoff;
          AbortSignal.timeout(4000).addEventListener(
            "abort",
            () => {
              if (pending === handoff) pending = null;
            },
            { once: true },
          );
          if (destination === "persistent-browser") open(url, destination);
          else open(url);
        };
        ipc.on(PANTHER_OPEN_WEB_LINK, receive);
        return () => {
          pending = null;
          ipc.off(PANTHER_OPEN_WEB_LINK, receive);
        };
      },
      send: async (key, action) => {
        const handoff =
          ((action.type === "visit" && action.newTab) || action.type === "titlecat") &&
          pending !== null &&
          pending.until > performance.now() &&
          action.url === pending.url;
        if (handoff) pending = null;
        if (
          !handoff &&
          !["attach", "detach", "place", "dismiss"].includes(action.type) &&
          !navigator.userActivation.isActive
        )
          return "cancelled";
        return ipc.invoke(PANTHER_WORK_BROWSER, { key, action });
      },
      subscribe: (key, onState, focusAddress, onAddCommitment) => {
        const listener = (
          _event: unknown,
          target: string,
          state: WorkBrowserState | WorkBrowserCommitment | "focus",
        ) => {
          if (key !== target) return;
          if (state === "focus") focusAddress();
          else if ("tab" in state) onAddCommitment?.(state);
          else onState(state);
        };
        ipc.on(PANTHER_WORK_BROWSER_STATE, listener);
        return () => {
          ipc.off(PANTHER_WORK_BROWSER_STATE, listener);
        };
      },
    },
  };
}
