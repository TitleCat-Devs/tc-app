import type { DesktopBridge } from "@t3tools/contracts";
import type { IpcRenderer } from "electron";

import { PANTHER_TITLECAT_CHROME_MENU_CHANNEL } from "./channels.ts";

export function titlecatChromeRecord(raw: unknown) {
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("kind" in raw) ||
    !("id" in raw) ||
    Object.keys(raw).length !== 2
  ) {
    return null;
  }

  const { kind, id } = raw;
  if (kind !== "commitment" && kind !== "order") return null;
  if (
    typeof id !== "string" ||
    !/^(?:[1-9]\d{0,17}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/.test(id)
  ) {
    return null;
  }
  return { kind, id } as const;
}

export function titlecatChromeBridge(
  platform: string,
  ipc: Pick<IpcRenderer, "invoke">,
): Pick<DesktopBridge, "showTitlecatChromeMenu"> {
  if (platform !== "darwin") return {};
  return {
    showTitlecatChromeMenu: async (raw) => {
      const record = titlecatChromeRecord(raw);
      if (!record || !navigator.userActivation.isActive || !document.hasFocus()) return "cancelled";
      return ipc.invoke(PANTHER_TITLECAT_CHROME_MENU_CHANNEL, record);
    },
  };
}
