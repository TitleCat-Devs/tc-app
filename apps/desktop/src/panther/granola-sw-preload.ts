import { contextBridge, ipcRenderer } from "electron";

import {
  GRANOLA_NATIVE_CLOSE,
  GRANOLA_NATIVE_DISCONNECT,
  GRANOLA_NATIVE_MESSAGE,
  GRANOLA_NATIVE_OPEN,
  GRANOLA_NATIVE_POST,
} from "./channels.ts";

interface PortHandlers {
  readonly message: (message: unknown) => void;
  readonly disconnect: () => void;
}

interface NativeBridge {
  readonly open: (
    name: string,
    message: PortHandlers["message"],
    disconnect: PortHandlers["disconnect"],
  ) => number;
  readonly post: (id: number, message: unknown) => void;
  readonly close: (id: number) => void;
}

const ports = new Map<number, PortHandlers>();
let nextPortId = 0;

ipcRenderer.on(GRANOLA_NATIVE_MESSAGE, (_event, id: number, message: unknown) => {
  ports.get(id)?.message(message);
});
ipcRenderer.on(GRANOLA_NATIVE_DISCONNECT, (_event, id: number) => {
  const port = ports.get(id);
  ports.delete(id);
  port?.disconnect();
});

const bridge: NativeBridge = {
  open: (name, message, disconnect) => {
    nextPortId += 1;
    ports.set(nextPortId, { message, disconnect });
    ipcRenderer.send(GRANOLA_NATIVE_OPEN, nextPortId, name);
    return nextPortId;
  },
  post: (id, message) => ipcRenderer.send(GRANOLA_NATIVE_POST, id, message),
  close: (id) => {
    ports.delete(id);
    ipcRenderer.send(GRANOLA_NATIVE_CLOSE, id);
  },
};

/**
 * Electron's extensions have no native messaging, which Granola's companion uses to reach the
 * Granola app. This gives the worker a `chrome.runtime.connectNative` the main process serves.
 * It runs from its source text in the worker, so it must not close over anything.
 */
function installConnectNative(native: NativeBridge) {
  const event = <Listener extends (...args: never[]) => void>() => {
    const listeners = new Set<Listener>();
    return {
      listeners,
      addListener: (listener: Listener) => void listeners.add(listener),
      removeListener: (listener: Listener) => void listeners.delete(listener),
      hasListener: (listener: Listener) => listeners.has(listener),
      hasListeners: () => listeners.size > 0,
    };
  };
  type ExtensionApi = { runtime?: Record<string, unknown> };
  const apis = globalThis as { chrome?: ExtensionApi; browser?: ExtensionApi };
  const runtime = apis.chrome?.runtime;
  if (runtime === undefined) return;
  runtime.connectNative = (name: string) => {
    type Port = { readonly name: string };
    const onMessage = event<(message: unknown, port: Port) => void>();
    const onDisconnect = event<(port: Port) => void>();
    let connected = true;
    const port = {
      name,
      onMessage,
      onDisconnect,
      postMessage: (message: unknown) => {
        if (connected) native.post(id, message);
      },
      disconnect: () => {
        if (!connected) return;
        connected = false;
        native.close(id);
      },
    };
    const id = native.open(
      name,
      (message) => {
        for (const listener of onMessage.listeners) listener(message, port);
      },
      () => {
        connected = false;
        for (const listener of onDisconnect.listeners) listener(port);
      },
    );
    return port;
  };
  if (apis.browser?.runtime) apis.browser.runtime.connectNative = runtime.connectNative;
}

contextBridge.executeInMainWorld({ func: installConnectNative, args: [bridge] });
