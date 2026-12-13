// oxlint-disable effecttsgo/node-builtin-import -- Electron owns Chrome native messaging relay subprocesses.
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";

import type { ServiceWorkerMain, Session } from "electron";

import {
  GRANOLA_NATIVE_CLOSE,
  GRANOLA_NATIVE_DISCONNECT,
  GRANOLA_NATIVE_MESSAGE,
  GRANOLA_NATIVE_OPEN,
  GRANOLA_NATIVE_POST,
} from "./channels.ts";

/** Chrome's native messaging framing: a 32-bit native-order length, then UTF-8 JSON. */
const frame = (message: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
};

function readFrames(
  stream: NodeStream.Readable,
  onMessage: (message: unknown) => void,
  disconnect: () => void,
): void {
  let buffer = Buffer.alloc(0);
  stream.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length > 1024 * 1024) return disconnect();
      if (buffer.length < 4 + length) return;
      const body = buffer.subarray(4, 4 + length).toString("utf8");
      buffer = buffer.subarray(4 + length);
      try {
        onMessage(JSON.parse(body));
      } catch {
        // Not JSON; Chrome drops such a message too.
      }
    }
  });
}

export function bridgeNativeMessaging(
  session: Session,
  origin: string,
  host: string,
  hostPath: string,
  allowed?: () => boolean,
) {
  const bridged = new WeakMap<ServiceWorkerMain, () => void>();
  const closeWorkerPorts = new Map<number, () => void>();
  session.serviceWorkers.on("running-status-changed", ({ versionId, runningStatus }) => {
    if (runningStatus === "stopping" || runningStatus === "stopped") {
      closeWorkerPorts.get(versionId)?.();
      closeWorkerPorts.delete(versionId);
      return;
    }
    if (runningStatus !== "starting") return;
    const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
    if (worker === undefined || worker.scope !== origin) return;
    const existing = bridged.get(worker);
    if (existing) {
      closeWorkerPorts.set(versionId, existing);
      return;
    }

    const ports = new Map<
      number,
      { readonly child: NodeChildProcess.ChildProcess; readonly endTask: () => void }
    >();
    const notify = (channel: string, ...args: ReadonlyArray<unknown>) => {
      if (!worker.isDestroyed()) worker.send(channel, ...args);
    };
    const close = (id: number, notifyWorker: boolean) => {
      const port = ports.get(id);
      if (port === undefined) return;
      ports.delete(id);
      port.endTask();
      port.child.kill();
      if (notifyWorker) notify(GRANOLA_NATIVE_DISCONNECT, id);
    };
    const disconnect = () => {
      for (const id of ports.keys()) close(id, !worker.isDestroyed());
    };
    closeWorkerPorts.set(versionId, disconnect);
    bridged.set(worker, disconnect);

    worker.ipc.on(GRANOLA_NATIVE_OPEN, (_event, id: unknown, name: unknown) => {
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || ports.has(id)) return;
      if (
        name !== host ||
        (allowed && !allowed()) ||
        ports.size >= 8 ||
        closeWorkerPorts.get(versionId) !== disconnect
      ) {
        notify(GRANOLA_NATIVE_DISCONNECT, id);
        return;
      }
      // Chrome passes the caller's origin, and the relay exits once its stdin closes.
      const child = NodeChildProcess.spawn(hostPath, [origin], {
        ...(allowed ? { env: {} } : {}),
        stdio: ["pipe", "pipe", "ignore"],
      });
      // An open native port keeps a Chrome extension's worker alive; hold this one the same way.
      const task = worker.startTask();
      ports.set(id, { child, endTask: () => task.end() });
      const current = () => ports.get(id)?.child === child;
      const ended = () => {
        if (current()) close(id, true);
      };
      child.stdin?.on("error", ended);
      child.once("error", ended);
      child.once("exit", ended);
      if (child.stdout)
        readFrames(
          child.stdout,
          (message) => {
            if (current()) notify(GRANOLA_NATIVE_MESSAGE, id, message);
          },
          ended,
        );
    });
    worker.ipc.on(GRANOLA_NATIVE_POST, (_event, id: unknown, message: unknown) => {
      if (typeof id !== "number") return;
      const stream = ports.get(id)?.child.stdin;
      if (!stream) return;
      try {
        const packet = frame(message);
        if (packet.length + stream.writableLength > 64 * 1024 * 1024) close(id, true);
        else stream.write(packet);
      } catch {
        close(id, true);
      }
    });
    worker.ipc.on(GRANOLA_NATIVE_CLOSE, (_event, id: unknown) => {
      if (typeof id === "number") close(id, false);
    });
  });
  return () => {
    for (const disconnect of closeWorkerPorts.values()) disconnect();
  };
}
