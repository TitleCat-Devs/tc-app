import type { DesktopBridge, WorkBrowserCommitment, WorkBrowserState } from "@t3tools/contracts";
import { FORK_DEV_URL_SCHEME, FORK_URL_SCHEME } from "@t3tools/shared/forkBrand";
import type { IpcRenderer } from "electron";
import { PANTHER_WORK_BROWSER, PANTHER_WORK_BROWSER_STATE } from "../channels.ts";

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
  return {
    workBrowser: {
      send: async (key, action) => {
        if (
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
