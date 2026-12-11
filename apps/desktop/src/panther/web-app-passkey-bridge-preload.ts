import { contextBridge, ipcRenderer } from "electron";

import {
  PASSKEY_BRIDGE_ARGUMENT,
  PASSKEY_CREATE_CHANNEL,
  PASSKEY_GET_CHANNEL,
} from "../preview/GuestProtocol.ts";
import { installPageWorld, type PageWorldHost } from "../preview/PageWorld.ts";

// Webviews inside DesktopWindow already install the bridge via preview-pick-preload.
if (window === window.top && !process.argv.includes(PASSKEY_BRIDGE_ARGUMENT)) {
  const host: PageWorldHost = {
    invokePasskey: (channel, publicKey) =>
      channel === PASSKEY_CREATE_CHANNEL || channel === PASSKEY_GET_CHANNEL
        ? ipcRenderer.invoke(channel, publicKey)
        : Promise.reject(new Error("Unsupported passkey channel.")),
  };
  contextBridge.executeInMainWorld({
    func: installPageWorld,
    args: [host],
  });
}
