// oxlint-disable effecttsgo/node-builtin-import -- Separate Electron partitions and files under the Mac user's desktop profile.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as Electron from "electron";
import type { WorkExtensionName } from "@t3tools/contracts";

import { bridgeNativeMessaging } from "../NativeMessaging.ts";
import {
  extensionNames,
  extensionOrigin,
  loadPackage,
  packages,
  verifiedHost,
  type WorkExtension,
} from "./extensions.ts";
import { WORK_EXTENSION_ACTION, WORK_EXTENSION_EVENT } from "./protocol.ts";
import { WebshareProxy, webshareCookie, webshareEndpoint } from "./webshare.ts";

export function workPartition(login: string | null, packaged = false) {
  const digest = NodeCrypto.createHash("sha256")
    .update(login === null ? "local" : "login:" + login)
    .digest("hex");
  return (packaged ? "persist:panther-work-" : "persist:panther-dev-work-") + digest;
}

interface ProfileHost {
  request: (name: WorkExtensionName, method: unknown, args: unknown) => unknown;
  changed: () => void;
  offerDownload: (contents: Electron.WebContents, item: Electron.DownloadItem) => boolean;
}

// Electron's session clearing APIs leave chrome.storage.local intact. Use a code-free
// document in the verified extension's own origin and never read any stored values.
async function clearExtensionStorage(session: Electron.Session, name: WorkExtensionName) {
  const view = new Electron.WebContentsView({
    webPreferences: {
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
    },
  });
  const page = view.webContents;
  const manifest = extensionOrigin(name) + "manifest.json";
  try {
    await page.loadURL(manifest);
    if (page.getURL() !== manifest) throw new Error("Extension storage unavailable");
    await page.executeJavaScript(
      "Promise.all([chrome.storage.local.clear(), chrome.storage.session?.clear()]).then(() => undefined)",
    );
  } finally {
    if (!page.isDestroyed()) page.close({ waitForBeforeUnload: false });
  }
}

const profiles = new WeakMap<Electron.Session, WorkProfile>();

export function getWorkProfile(login: string | null, preloadDirectory: string) {
  const session = Electron.session.fromPartition(workPartition(login, Electron.app.isPackaged));
  let profile = profiles.get(session);
  if (!profile) {
    profile = new WorkProfile(
      session,
      preloadDirectory,
      NodePath.join(Electron.app.getPath("userData"), "work-browser-extensions"),
    );
    profiles.set(session, profile);
  }
  return profile;
}

export class WorkProfile {
  readonly session: Electron.Session;
  readonly proxy: WebshareProxy;
  private readonly root: string;
  private readonly workers = new Map<
    number,
    { name: WorkExtensionName; worker: Electron.ServiceWorkerMain }
  >();
  private readonly disconnect: Array<() => void> = [];
  private readonly helpers = new Set<WorkExtensionName>();
  private host: ProfileHost | null = null;
  private transition = Promise.resolve();
  private revision = 0;
  private helperRequest = 0;
  extensions: WorkExtension[] = [];

  constructor(session: Electron.Session, preloadDirectory: string, root: string) {
    this.session = session;
    this.proxy = new WebshareProxy(session, () => this.host?.changed());
    this.root = root;
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    session.on("will-download", (event, item, contents) => {
      if (!this.host?.offerDownload(contents, item)) event.preventDefault();
    });
    const nativeNames = ["1Password", "Granola"] as const;
    for (const name of nativeNames) {
      const { native } = packages[name];
      this.disconnect.push(
        bridgeNativeMessaging(
          session,
          extensionOrigin(name),
          native.host,
          native.path,
          () => this.host !== null && this.helpers.has(name),
        ),
      );
    }
    const matches = (["1Password", "TitleCat", "Webshare"] as const).map(
      (name) => extensionOrigin(name) + "*",
    );
    for (const type of ["service-worker", "frame"] as const) {
      session.registerPreloadScript({
        type,
        filePath: NodePath.join(preloadDirectory, "work-extension-preload.cjs"),
        matches,
      });
    }
    session.registerPreloadScript({
      type: "service-worker",
      filePath: NodePath.join(preloadDirectory, "granola-sw-preload.cjs"),
      matches: nativeNames.map((name) => extensionOrigin(name) + "*"),
    });
    // A worker's IPC is independent of ipcMain. Only the pinned extension's own worker gets these methods.
    const installed = new WeakSet<Electron.ServiceWorkerMain>();
    session.serviceWorkers.on("running-status-changed", ({ versionId, runningStatus }) => {
      if (runningStatus === "stopping" || runningStatus === "stopped") {
        this.workers.delete(versionId);
        return;
      }
      if (runningStatus !== "starting") return;
      const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
      if (!worker) return;
      const name = extensionNames.find((candidate) => worker.scope === extensionOrigin(candidate));
      if (!name || name === "Granola") return;
      this.workers.set(versionId, { name, worker });
      if (installed.has(worker)) return;
      installed.add(worker);
      worker.ipc.handle(WORK_EXTENSION_ACTION, (_event, method: unknown, args: unknown) => {
        if (!this.host || this.workers.get(versionId)?.worker !== worker)
          throw new Error("Browser closed");
        if (name === "Webshare" && Array.isArray(args)) {
          if (method === "proxy.set") return this.proxy.configure(webshareEndpoint(args[0]));
          if (method === "proxy.clear") return this.proxy.configure(null);
          if (method === "proxy.answer") return this.proxy.answer(args[0], args[1]);
          if (method === "cookies.set") return webshareCookie(this.session, method, args[0]);
        }
        return this.host.request(name, method, args);
      });
    });
  }

  get helpersEnabled() {
    return Array.from(this.helpers);
  }

  async enableHelpers() {
    const host = this.host;
    const request = ++this.helperRequest;
    const available = await Promise.all(
      (["1Password", "Granola"] as const).map(async (name) =>
        this.extensions.some((e) => e.name === name && e.status === "ready") &&
        (await verifiedHost(packages[name].native))
          ? name
          : null,
      ),
    );
    if (!host || host !== this.host || request !== this.helperRequest) return;
    for (const name of available) if (name) this.helpers.add(name);
    // Granola only requests its native port when the worker starts. 1Password
    // retries on opening the popup, so leave its in-progress login undisturbed.
    if (this.helpers.has("Granola")) {
      const index = extensionNames.indexOf("Granola");
      this.extensions[index] = { name: "Granola", status: "loading", version: null };
      host.changed();
      this.transition = this.transition.then(async () => {
        if (host !== this.host) return;
        this.session.extensions.removeExtension(packages.Granola.id);
        const result = await loadPackage(this.session, this.root, "Granola");
        if (host !== this.host) return;
        this.extensions[index] = result;
        if (result.status !== "ready") this.helpers.delete("Granola");
      });
      await this.transition;
    }
    if (host === this.host) host.changed();
  }

  disableHelpers() {
    this.helperRequest++;
    this.helpers.clear();
    for (const disconnect of this.disconnect) disconnect();
  }

  send(name: WorkExtensionName, event: string, args: unknown[]) {
    for (const target of this.workers.values()) {
      if (target.name === name && !target.worker.isDestroyed())
        target.worker.send(WORK_EXTENSION_EVENT, event, args);
    }
  }

  bind(contents: Electron.WebContents) {
    this.proxy.bind(contents);
    contents.ipc.handle(WORK_EXTENSION_ACTION, (event, method: unknown, args: unknown) => {
      const frame = event.senderFrame;
      const name = extensionNames.find((candidate) =>
        frame?.url.startsWith(extensionOrigin(candidate)),
      );
      if (
        !this.host ||
        !name ||
        name === "Granola" ||
        frame !== contents.mainFrame ||
        contents.session !== this.session
      )
        throw new Error("Unavailable");
      if (
        name === "Webshare" &&
        typeof method === "string" &&
        method.startsWith("cookies.") &&
        Array.isArray(args)
      )
        return webshareCookie(this.session, method, args[0]);
      return this.host.request(name, method, args);
    });
  }

  attach(host: ProfileHost) {
    const revision = ++this.revision;
    this.host = host;
    this.extensions = extensionNames.map((name) => ({ name, status: "loading", version: null }));
    this.transition = this.transition
      .catch(() => {})
      .then(async () => {
        if (this.revision !== revision) return;
        this.proxy.beginRestore();
        await Promise.all(
          extensionNames.map(async (name, index) => {
            const result = await loadPackage(this.session, this.root, name);
            if (this.revision !== revision) return;
            if (name === "Webshare") {
              if (result.status === "ready") await this.proxy.restored();
              else this.proxy.finishRestore();
              if (this.revision !== revision) return;
            }
            this.extensions[index] = result;
            host.changed();
          }),
        );
      });
    return this.transition;
  }

  detach(host: ProfileHost, clear = false) {
    if (this.host !== host) return;
    this.host = null;
    this.revision++;
    this.disableHelpers();
    this.proxy.finishRestore();
    this.transition = this.transition
      .catch(() => {})
      .then(async () => {
        await this.proxy.configure(null);
        const loaded = extensionNames.filter((name) =>
          this.session.extensions.getExtension(packages[name].id),
        );
        const results = clear
          ? await Promise.allSettled(
              loaded.map((name) => clearExtensionStorage(this.session, name)),
            )
          : [];
        for (const name of loaded) this.session.extensions.removeExtension(packages[name].id);
        if (!clear) return;
        await this.session.clearData();
        await this.session.clearStorageData();
        if (loaded.length !== extensionNames.length || results.some((r) => r.status === "rejected"))
          throw new Error("Extension storage unavailable");
      });
    return this.transition;
  }
}
