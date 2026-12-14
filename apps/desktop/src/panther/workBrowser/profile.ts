// oxlint-disable effecttsgo/node-builtin-import -- Separate Electron partitions and files under the Mac user's desktop profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";
import type { WorkExtensionName } from "@t3tools/contracts";

import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { bridgeNativeMessaging } from "../NativeMessaging.ts";
import { extensionRoot, loadPackage, verifiedHost, type WorkExtension } from "./extensions.ts";
import { extensionNames, extensionOrigin, packages } from "./packages.ts";
import { canRead } from "./policy.ts";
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

function isWebshareService(url: string) {
  const target = URL.parse(url);
  return (
    target?.protocol === "https:" && !target.port && /(?:^|\.)webshare\.io$/.test(target.hostname)
  );
}

const profiles = new WeakMap<Electron.Session, WorkProfile>();

export function getWorkProfile(login: string | null, preloadDirectory: string) {
  const session = Electron.session.fromPartition(workPartition(login, Electron.app.isPackaged));
  let profile = profiles.get(session);
  if (!profile) {
    profile = new WorkProfile(session, preloadDirectory, extensionRoot());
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
  private readonly installs = new Map<WorkExtensionName, Promise<void>>();
  private preparing = Promise.resolve();
  private revision = 0;
  private checkedRoute = false;
  onePasswordReady: boolean | null = null;
  extensions: WorkExtension[] = [];

  constructor(session: Electron.Session, preloadDirectory: string, root: string) {
    this.session = session;
    this.proxy = new WebshareProxy(session, () => this.host?.changed());
    this.root = root;
    // Also cover subresources, workers and extension-initiated network requests.
    // Webshare itself reaches its service outside the proxy during restoration.
    session.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (request, reply) => {
        const restoring = !this.checkedRoute || this.proxy.waitingForSettings;
        reply({ cancel: !this.host || (restoring && !isWebshareService(request.url)) });
      },
    );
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
    session.registerPreloadScript({
      type: "frame",
      filePath: NodePath.join(preloadDirectory, "titlecat-rows-preload.cjs"),
      matches: ["https://" + TITLECAT_ADMIN_HOSTNAME + "/*"],
    });
    const matches = (["1Password", "TitleCat", "Webshare"] as const).map(
      (name) => extensionOrigin(name) + "*",
    );
    for (const type of ["service-worker", "frame"] as const) {
      session.registerPreloadScript({
        type,
        filePath: NodePath.join(preloadDirectory, "work-extension-preload.cjs"),
        matches:
          type === "frame"
            ? [...matches, extensionOrigin("Granola") + packages.Granola.popup]
            : matches,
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
        if (name === "1Password" && method === "action.setPopup") {
          if (
            Array.isArray(args) &&
            typeof args[0] === "boolean" &&
            args[0] !== this.onePasswordReady
          ) {
            this.onePasswordReady = args[0];
            this.host.changed();
          }
          return;
        }
        if (name === "Webshare" && Array.isArray(args)) {
          if (method === "proxy.set") return this.proxy.configure(webshareEndpoint(args[0]));
          if (method === "proxy.clear") {
            if (this.proxy.status === "blocked" && !this.proxy.restoring)
              throw new Error("Choose how to restore the browser connection.");
            return this.proxy.configure(null);
          }
          if (method === "proxy.answer") return this.proxy.answer(args[0], args[1]);
          if (method === "cookies.set") return webshareCookie(this.session, method, args[0]);
        }
        return this.host.request(name, method, args);
      });
    });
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

  // Look only for the existence of this profile's extension settings. On upgrades
  // from .5, an unavailable Webshare worker might be the only copy of a saved route.
  private async hasSettings(name: WorkExtensionName) {
    const path = this.session.storagePath;
    if (!path) return true;
    try {
      await NodeFSP.lstat(NodePath.join(path, "Local Extension Settings", packages[name].id));
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private async install(name: WorkExtensionName, revision: number) {
    if (revision !== this.revision) return;
    const pkg = packages[name];
    if ("native" in pkg && (await verifiedHost(pkg.native))) {
      if (revision !== this.revision) return;
      this.helpers.add(name);
    }
    if (revision !== this.revision) return;
    const result = await loadPackage(this.session, this.root, name);
    if (revision !== this.revision) return;
    if (result.status !== "ready") this.helpers.delete(name);
    if (name === "Webshare") {
      if (result.status === "ready") await this.proxy.restored();
      else this.proxy.restoreFailed();
      if (revision !== this.revision) return;
    }
    this.extensions[extensionNames.indexOf(name)] = result;
    this.host?.changed();
  }

  attach(host: ProfileHost) {
    const revision = ++this.revision;
    this.host = host;
    this.checkedRoute = false;
    this.extensions = extensionNames.map((name) => ({ name, status: "loading", version: null }));
    this.preparing = this.transition
      .catch(() => {})
      .then(async () => {
        const mayHaveRoute = await this.hasSettings("Webshare");
        if (revision !== this.revision) return;
        if (mayHaveRoute) this.proxy.beginRestore();
        this.checkedRoute = true;
      });
    for (const name of extensionNames)
      this.installs.set(
        name,
        this.preparing.then(() => this.install(name, revision)),
      );
    this.transition = Promise.all(this.installs.values()).then(() => {});
    return this.transition;
  }

  readyFor(name: WorkExtensionName) {
    return this.installs.get(name);
  }

  async readyForSite(url: URL) {
    await this.preparing;
    const required = [];
    if (this.proxy.waitingForSettings) required.push(this.readyFor("Webshare"));
    if (canRead("TitleCat", url.href)) required.push(this.readyFor("TitleCat"));
    if (url.hostname === "meet.google.com") required.push(this.readyFor("Granola"));
    if (
      this.extensions.find((e) => e.name === "1Password")?.status === "loading" &&
      (await this.hasSettings("1Password"))
    )
      required.push(this.readyFor("1Password"));
    await Promise.all(required);
  }

  retry(name: WorkExtensionName) {
    const index = extensionNames.indexOf(name);
    const status = this.extensions[index]?.status;
    const routing = name === "Webshare" && this.proxy.status === "blocked";
    if (!this.host || !status || status === "loading" || (status === "ready" && !routing)) return;
    if (name === "Webshare") {
      if (routing) this.proxy.beginRestore();
      if (this.session.extensions.getExtension(packages.Webshare.id))
        this.session.extensions.removeExtension(packages.Webshare.id);
    }
    this.extensions[index] = { name, version: null, status: "loading" };
    this.host.changed();
    const install = this.install(name, this.revision);
    this.installs.set(name, install);
    this.transition = Promise.all(this.installs.values()).then(() => {});
    return install;
  }

  detach(host: ProfileHost, clear = false) {
    if (this.host !== host) return;
    this.host = null;
    this.revision++;
    this.helpers.clear();
    if (clear) this.onePasswordReady = false;
    for (const disconnect of this.disconnect) disconnect();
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
