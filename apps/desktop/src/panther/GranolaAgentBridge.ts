import type { DesktopBridge, GranolaAgentRead } from "@t3tools/contracts";
import type { IpcRenderer, IpcRendererEvent } from "electron";

import { PANTHER_GRANOLA_AGENT_CHANNEL } from "./channels.ts";

export function granolaAgentBridge(
  ipc: Pick<IpcRenderer, "on" | "removeListener">,
): NonNullable<DesktopBridge["onGranolaAgentRead"]> {
  return (read) => {
    const handler = (event: IpcRendererEvent, input: GranolaAgentRead) => {
      const port = event.ports[0];
      if (!port) return;
      void read(input)
        .then((result) => port.postMessage(result))
        .catch(() => port.postMessage({ error: "unavailable" }))
        .finally(() => port.close());
    };
    ipc.on(PANTHER_GRANOLA_AGENT_CHANNEL, handler);
    return () => ipc.removeListener(PANTHER_GRANOLA_AGENT_CHANNEL, handler);
  };
}
