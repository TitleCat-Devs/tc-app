// @effect-diagnostics nodeBuiltinImport:off -- Electron hands this a Session and runs Granola's relay as a Node child process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";

import type { ServiceWorkerMain, Session } from "electron";

import {
  GRANOLA_NATIVE_CLOSE,
  GRANOLA_NATIVE_DISCONNECT,
  GRANOLA_NATIVE_MESSAGE,
  GRANOLA_NATIVE_OPEN,
  GRANOLA_NATIVE_POST,
} from "./granolaChannels.ts";

const EXTENSION_ID = "opaadbjlebbbnmjjgdmdllingedoleml";
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const NATIVE_HOST = "com.granola.app";

/** Chromium browsers, under ~/Library/Application Support, whose profiles may hold the companion. */
const BROWSER_ROOTS = [
  "Google/Chrome",
  "Arc/User Data",
  "BraveSoftware/Brave-Browser",
  "Microsoft Edge",
  "Chromium",
];

interface InstalledCompanion {
  readonly directory: string;
  readonly version: string;
}

const compareVersions = (left: string, right: string): number => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

const listDirectory = (directory: string) => NodeFSP.readdir(directory).catch(() => []);

/** The newest copy of the companion any browser profile installed from the Chrome Web Store. */
async function findCompanion(supportDirectory: string): Promise<InstalledCompanion | null> {
  const found: Array<InstalledCompanion> = [];
  for (const root of BROWSER_ROOTS) {
    const browserDirectory = NodePath.join(supportDirectory, root);
    for (const profile of await listDirectory(browserDirectory)) {
      const extensionDirectory = NodePath.join(
        browserDirectory,
        profile,
        "Extensions",
        EXTENSION_ID,
      );
      for (const folder of await listDirectory(extensionDirectory)) {
        // Chrome names each version's folder "<version>_<n>".
        found.push({
          directory: NodePath.join(extensionDirectory, folder),
          version: folder.replace(/_\d+$/, ""),
        });
      }
    }
  }
  return found.toSorted((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

/** The relay to the Granola app, from the native messaging manifest Granola registers. */
async function findNativeHost(supportDirectory: string): Promise<string | null> {
  for (const root of BROWSER_ROOTS) {
    const manifestPath = NodePath.join(
      supportDirectory,
      root,
      "NativeMessagingHosts",
      `${NATIVE_HOST}.json`,
    );
    const manifest: unknown = await NodeFSP.readFile(manifestPath, "utf8").then(
      (text) => JSON.parse(text),
      () => null,
    );
    if (
      typeof manifest === "object" &&
      manifest !== null &&
      "path" in manifest &&
      typeof manifest.path === "string" &&
      "allowed_origins" in manifest &&
      Array.isArray(manifest.allowed_origins) &&
      manifest.allowed_origins.includes(EXTENSION_ORIGIN)
    ) {
      return manifest.path;
    }
  }
  return null;
}

/** Chrome's native messaging framing: a 32-bit native-order length, then UTF-8 JSON. */
const frame = (message: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
};

function readFrames(stream: NodeStream.Readable, onMessage: (message: unknown) => void): void {
  let buffer = Buffer.alloc(0);
  stream.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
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

/** Serves the companion's `connectNative` ports by running Granola's relay, as Chrome would. */
function bridgeNativeMessaging(session: Session, hostPath: string): void {
  const bridged = new WeakSet<ServiceWorkerMain>();
  const closeWorkerPorts = new Map<number, () => void>();
  session.serviceWorkers.on("running-status-changed", ({ versionId, runningStatus }) => {
    if (runningStatus === "stopping" || runningStatus === "stopped") {
      closeWorkerPorts.get(versionId)?.();
      return;
    }
    if (runningStatus !== "starting") return;
    const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
    if (worker === undefined || worker.scope !== EXTENSION_ORIGIN || bridged.has(worker)) return;
    bridged.add(worker);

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
    closeWorkerPorts.set(versionId, () => {
      for (const id of ports.keys()) close(id, false);
    });

    worker.ipc.on(GRANOLA_NATIVE_OPEN, (_event, id: unknown, name: unknown) => {
      if (typeof id !== "number" || ports.has(id)) return;
      if (name !== NATIVE_HOST) {
        notify(GRANOLA_NATIVE_DISCONNECT, id);
        return;
      }
      // Chrome passes the caller's origin, and the relay exits once its stdin closes.
      const child = NodeChildProcess.spawn(hostPath, [EXTENSION_ORIGIN], {
        stdio: ["pipe", "pipe", "ignore"],
      });
      // An open native port keeps a Chrome extension's worker alive; hold this one the same way.
      const task = worker.startTask();
      ports.set(id, { child, endTask: () => task.end() });
      child.stdin?.on("error", () => close(id, true));
      child.once("error", () => close(id, true));
      child.once("exit", () => close(id, true));
      if (child.stdout)
        readFrames(child.stdout, (message) => notify(GRANOLA_NATIVE_MESSAGE, id, message));
    });
    worker.ipc.on(GRANOLA_NATIVE_POST, (_event, id: unknown, message: unknown) => {
      if (typeof id === "number") ports.get(id)?.child.stdin?.write(frame(message));
    });
    worker.ipc.on(GRANOLA_NATIVE_CLOSE, (_event, id: unknown) => {
      if (typeof id === "number") close(id, false);
    });
  });
}

/**
 * Loads Granola's browser companion into a session, taken from a Chromium browser that installed
 * it, and connects it to the Granola app. Returns the loaded version, or null when Granola or its
 * companion isn't installed. macOS only: that is where these paths and the relay live.
 */
export async function installGranolaCompanion(
  session: Session,
  options: {
    readonly homeDirectory: string;
    readonly extensionsDirectory: string;
    readonly serviceWorkerPreloadPath: string;
  },
): Promise<string | null> {
  const supportDirectory = NodePath.join(options.homeDirectory, "Library", "Application Support");
  const [companion, hostPath] = await Promise.all([
    findCompanion(supportDirectory),
    findNativeHost(supportDirectory),
  ]);
  if (companion === null || hostPath === null) return null;
  // A copy, since the browser deletes a version's folder when it updates. Chromium refuses to
  // load an unpacked extension holding the store's "_metadata" signatures.
  const directory = NodePath.join(options.extensionsDirectory, `granola-${companion.version}`);
  await NodeFSP.cp(companion.directory, directory, {
    recursive: true,
    force: true,
    filter: (source) => NodePath.basename(source) !== "_metadata",
  });
  session.registerPreloadScript({
    type: "service-worker",
    filePath: options.serviceWorkerPreloadPath,
    matches: [`${EXTENSION_ORIGIN}*`],
  });
  bridgeNativeMessaging(session, hostPath);
  const extension = await session.extensions.loadExtension(directory);
  return extension.version;
}
