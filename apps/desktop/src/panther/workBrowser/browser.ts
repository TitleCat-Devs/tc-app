import type {
  WorkBrowserAction,
  WorkBrowserCommandResult,
  WorkBrowserState,
  WorkExtensionName,
} from "@t3tools/contracts";
import { isTitlecatFilesPage } from "@t3tools/shared/panther/addToThread";
import { titlecatChromeRecord } from "../TitlecatChromeBridge.ts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import * as Electron from "electron";
import { PANTHER_WORK_BROWSER_STATE } from "../channels.ts";
import { onePasswordMenuItems } from "../OnePassword.ts";
import { extensionNames, extensionOrigin, packages } from "./extensions.ts";
import { addressInput, canRead, webAddress, workBounds, workTabLabel } from "./policy.ts";
import type { WorkProfile } from "./profile.ts";
import { extensionAction, tabInfo, type WorkTab } from "./tabApi.ts";
import { WORK_ADD_COMMITMENT, WORK_EXTENSION_EVENT, WORK_EXTENSION_LAYOUT } from "./protocol.ts";
import { openWebshareLogin, webshareChallenge, webshareGoogleLogin } from "./webshare.ts";

const popupWidths = { "1Password": 600, TitleCat: 380, Granola: 320, Webshare: 380 };

const titlecatOrigin = "https://" + TITLECAT_ADMIN_HOSTNAME;

export class WorkBrowser {
  readonly host: Electron.BrowserWindow;
  readonly profile: WorkProfile;
  readonly tabs = new Map<number, WorkTab>();
  readonly menus = new Map<string, Record<string, unknown>>();
  active: number | null = null;
  private key: string;
  private lastTitlecat: number | null = null;
  private readonly linkOpeners = new WeakMap<Electron.WebContents, number>();
  private workspace: { key: string; tab: number | null; setupTab?: number } | null = null;
  private bounds: Electron.Rectangle | null = null;
  private displayed: Electron.WebContentsView | null = null;
  private popup: {
    name: WorkExtensionName;
    view: Electron.WebContentsView;
    width: number;
    height: number;
  } | null = null;
  private login: ReturnType<typeof openWebshareLogin> | null = null;
  private error: string | null = null;
  private disposed = false;
  private focusRevision = 0;
  private publishing = false;
  private ready: Promise<void>;
  private preferences: Electron.WebPreferences;

  constructor(host: Electron.BrowserWindow, profile: WorkProfile, key: string) {
    this.host = host;
    this.profile = profile;
    this.key = key;
    this.preferences = {
      session: profile.session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      devTools: false,
      disableHtmlFullscreenWindowResize: true,
    };
    this.create("", true);
    this.ready = profile.attach(this);
    host.on("resize", this.draw);
    host.on("focus", this.focusChanged);
    host.on("blur", this.focusChanged);
    this.changed();
  }

  private focusChanged = () => {
    if (!this.host.isFocused()) this.focusRevision++;
    this.profile.send("1Password", "windows.onFocusChanged", [
      this.host.isFocused() ? this.host.id : -1,
    ]);
  };

  private get current() {
    return this.active === null ? undefined : this.tabs.get(this.active);
  }

  matches(key: string) {
    return !this.disposed && key === this.key;
  }

  adopt(key: string, setup = false) {
    if (key !== this.key) {
      if (setup) this.workspace ??= { key: this.key, tab: this.active };
      else this.workspace = null;
      this.hide();
      this.key = key;
    }
    this.changed();
  }

  // Accounts can open 1Password while the same employee has a browser behind Settings.
  // Only release the underlying browser when the last owner closes it.
  release(key: string) {
    const previous = this.workspace;
    if (previous?.key === key) this.workspace = null;
    if (!this.matches(key)) return false;
    if (!previous) return true;
    this.adopt(previous.key);
    if (previous.tab !== null) this.select(previous.tab);
    if (previous.setupTab !== undefined) {
      const current = this.tabs.get(previous.setupTab)?.view.webContents;
      if (
        current &&
        !current.isDestroyed() &&
        current.getURL().startsWith(extensionOrigin("1Password"))
      )
        this.close(previous.setupTab);
    }
    return false;
  }

  private hide() {
    this.focusRevision++;
    this.bounds = null;
    this.draw();
    this.closePopup();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.hide();
    this.host.off("resize", this.draw);
    this.host.off("focus", this.focusChanged);
    this.host.off("blur", this.focusChanged);
    this.closeAll();
    void this.profile.detach(this)?.catch(() => {});
  }

  private closeAll() {
    const closing = Array.from(this.tabs.values());
    this.tabs.clear();
    this.active = null;
    for (const { view } of closing)
      if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
    this.menus.clear();
  }

  private draw = () => {
    if (this.host.isDestroyed() || this.host.webContents.isDestroyed()) return;
    const rect =
      this.bounds &&
      workBounds(this.bounds, this.host.webContents.getZoomFactor(), this.host.getContentSize());
    const tab = this.current;
    const target =
      rect &&
      tab &&
      !tab.failure &&
      !tab.view.webContents.isDestroyed() &&
      (tab.pending || tab.view.webContents.getURL())
        ? tab.view
        : null;
    if (this.displayed !== target) {
      if (this.displayed) this.host.contentView.removeChildView(this.displayed);
      this.displayed = target;
      if (target) this.host.contentView.addChildView(target);
    }
    if (rect && target) target.setBounds(rect);
    if (!this.popup) return;
    const { view, width: naturalWidth, height: naturalHeight } = this.popup;
    if (!rect) {
      this.host.contentView.removeChildView(view);
      return;
    }
    const width = Math.min(naturalWidth, rect.width);
    const height = Math.min(naturalHeight, rect.height);
    view.setBounds({ x: rect.x + rect.width - width, y: rect.y, width, height });
    if (this.host.contentView.children.at(-1) !== view) this.host.contentView.addChildView(view);
  };

  changed = () => {
    if (this.publishing || this.disposed) return;
    this.publishing = true;
    queueMicrotask(() => {
      this.publishing = false;
      this.publish();
    });
  };

  private publish() {
    if (this.disposed || this.host.isDestroyed() || this.host.webContents.isDestroyed()) return;
    this.draw();
    const tab = this.current;
    const contents = tab?.view.webContents;
    if (contents?.isDestroyed()) return;
    const raw = tab?.pending || contents?.getURL() || "";
    const site = webAddress(raw);
    if (site?.origin === titlecatOrigin) this.lastTitlecat = this.active;
    const extension = extensionNames.find((name) => raw.startsWith(extensionOrigin(name)));
    const state: WorkBrowserState = {
      tabs: Array.from(this.tabs, ([id, t]) => {
        const wc = t.view.webContents;
        if (wc.isDestroyed()) return { id, title: "New tab" };
        return {
          id,
          title: workTabLabel(
            t.pending || wc.getURL(),
            t.pending || wc.isLoadingMainFrame() ? "" : wc.getTitle(),
          ),
        };
      }),
      active: this.active,
      popup: this.popup?.name ?? null,
      address: site ? site.origin + site.pathname : (extension ?? ""),
      back: contents?.navigationHistory.canGoBack() ?? false,
      forward: contents?.navigationHistory.canGoForward() ?? false,
      loading: !!tab?.pending || !!contents?.isLoadingMainFrame(),
      extensions: this.profile.extensions,
      onePasswordReady: this.profile.onePasswordReady,
      proxy: this.profile.proxy.status,
      error: this.error ?? tab?.failure ?? null,
    };
    this.host.webContents.send(PANTHER_WORK_BROWSER_STATE, this.key, state);
  }

  request = (name: WorkExtensionName, method: unknown, args: unknown) => {
    if (this.disposed) throw new Error("Closed");
    if (name === "Webshare" && method === "identity.launchWebAuthFlow") {
      const url = Array.isArray(args) && webshareGoogleLogin(args[0]);
      if (!url || this.popup?.name !== name || !this.bounds || !this.host.isFocused() || this.login)
        throw new Error("Open Webshare to sign in");
      const login = openWebshareLogin(this.host, this.profile.session, url);
      this.login = login;
      return login.promise.finally(() => {
        if (this.login === login) this.login = null;
      });
    }
    return extensionAction(this, name, method, args);
  };

  private emit(name: WorkExtensionName, event: string, args: unknown[]) {
    this.profile.send(name, event, args);
    const popup = this.popup?.view.webContents;
    if (popup && !popup.isDestroyed() && popup.getURL().startsWith(extensionOrigin(name)))
      popup.send(WORK_EXTENSION_EVENT, event, args);
  }

  private updateTab(tab: WorkTab, status: string) {
    if (this.disposed || tab.view.webContents.isDestroyed()) return;
    for (const name of ["1Password", "TitleCat"] as const) {
      const info = tabInfo(this, name, tab);
      this.emit(name, "tabs.onUpdated", [
        info.id,
        { status, ...(info.url ? { url: info.url } : {}) },
        info,
      ]);
    }
    this.changed();
  }

  private openTab(url: string, owner: WorkExtensionName | null = null) {
    if (this.disposed) return;
    if (this.tabs.size >= 32) {
      this.error = "Close a browser tab before opening another one.";
      this.changed();
      return;
    }
    return this.create(url, true, owner);
  }

  private restrict(contents: Electron.WebContents, owner: WorkExtensionName | null) {
    this.profile.bind(contents);
    const allowed = (url: string) =>
      !!webAddress(url) || (owner !== null && url.startsWith(extensionOrigin(owner)));
    contents.on("will-navigate", (event) => {
      if (!allowed(event.url)) event.preventDefault();
    });
    contents.on("will-redirect", (event) => {
      if (event.isMainFrame && !allowed(event.url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (
        owner === "Webshare" &&
        contents === this.popup?.view.webContents &&
        contents.getURL() === extensionOrigin(owner) + packages.Webshare.popup &&
        url === "https://dashboard.webshare.io/extension-captcha-challenge" &&
        this.bounds &&
        this.host.isFocused()
      )
        return webshareChallenge(this.host, contents);
      if (this.bounds && allowed(url)) {
        const fromPage =
          this.displayed?.webContents === contents && !this.popup && webAddress(contents.getURL());
        const next = this.openTab(url, owner);
        if (fromPage && next) this.linkOpeners.set(next.view.webContents, contents.id);
      }
      return { action: "deny" };
    });
  }

  create(url: string, active: boolean, createdBy: WorkExtensionName | null = null): WorkTab {
    if (this.disposed || this.tabs.size >= 32) throw new Error("No more browser tabs available");
    const view = new Electron.WebContentsView({ webPreferences: this.preferences });
    const wc = view.webContents;
    const id = wc.id;
    const tab = { view, createdBy, pending: url, failure: null } as WorkTab;
    this.tabs.set(id, tab);
    this.restrict(wc, createdBy);
    wc.ipc.on(WORK_ADD_COMMITMENT, (event, value: unknown, newThread: unknown) => {
      const record = titlecatChromeRecord({ kind: "commitment", id: value });
      if (
        !record ||
        typeof newThread !== "boolean" ||
        this.disposed ||
        event.senderFrame !== wc.mainFrame ||
        this.displayed !== view ||
        this.active !== id ||
        !this.bounds ||
        this.popup ||
        this.login ||
        this.workspace ||
        !this.host.isFocused() ||
        tab.pending ||
        tab.failure ||
        wc.isLoadingMainFrame() ||
        !isTitlecatFilesPage(wc.getURL())
      )
        return;
      this.host.webContents.send(PANTHER_WORK_BROWSER_STATE, this.key, {
        tab: id,
        id: record.id,
        newThread,
      });
    });
    wc.on("focus", () => {
      if (this.popup && this.displayed === view && !this.login) {
        this.closePopup();
        this.changed();
      }
    });
    const navigation = (event: string, destination: string) => {
      if (!canRead("1Password", destination)) return;
      this.emit("1Password", "webNavigation." + event, [
        // oxlint-disable-next-line effecttsgo/global-date -- Chrome navigation events carry wall-clock milliseconds.
        { url: destination, frameId: 0, parentFrameId: -1, tabId: id, timeStamp: Date.now() },
      ]);
    };
    wc.on("did-start-navigation", (event) => {
      if (!event.isMainFrame || event.isSameDocument) return;
      tab.pending = event.url;
      tab.failure = null;
      navigation("onBeforeNavigate", event.url);
      this.updateTab(tab, "loading");
    });
    wc.on("did-navigate", (_event, target) => {
      this.linkOpeners.delete(wc);
      tab.pending = "";
      navigation("onCommitted", target);
      this.changed();
    });
    wc.on("did-navigate-in-page", (_event, _url, main) => {
      if (main) this.changed();
    });
    wc.on("dom-ready", () => navigation("onDOMContentLoaded", wc.getURL()));
    wc.on("did-stop-loading", () => {
      tab.pending = "";
      navigation("onCompleted", wc.getURL());
      this.updateTab(tab, "complete");
    });
    wc.on("did-fail-load", (_event, code, _reason, _target, main) => {
      if (!main || code === -3) return;
      tab.pending = "";
      tab.failure = "Couldn’t load this page. Check the address and try again.";
      this.changed();
    });
    wc.on("render-process-gone", () => {
      tab.failure = "This tab stopped responding. Reload the page to try again.";
      this.changed();
    });
    wc.on("page-title-updated", this.changed);
    wc.on("destroyed", () => this.close(id));
    wc.on("before-input-event", (event, input) => {
      if (
        input.type !== "keyDown" ||
        !input.meta ||
        input.alt ||
        input.shift ||
        input.control ||
        this.displayed !== view
      )
        return;
      switch (input.key.toLowerCase()) {
        case "l":
          this.focusAddress();
          break;
        case "w":
          this.close(id);
          break;
        case "t":
          this.openTab("");
          this.focusAddress();
          break;
        case "r":
          wc.reload();
          break;
        default:
          return;
      }
      event.preventDefault();
    });
    wc.on("context-menu", (_event, params) => this.contextMenu(tab, params));
    for (const name of ["1Password", "TitleCat"] as const)
      this.emit(name, "tabs.onCreated", [tabInfo(this, name, tab)]);
    if (active) this.select(id);
    if (url) this.visit(tab, url);
    else this.changed();
    return tab;
  }

  visit(tab: WorkTab, url: string) {
    if (webAddress(url) && this.profile.proxy.waitingForSettings) {
      tab.pending = "";
      tab.failure =
        "Webshare hasn’t restored its proxy settings. Reopen Persistent browser and try again.";
      this.changed();
      return;
    }
    if (tab === this.current) this.closePopup();
    tab.failure = null;
    tab.pending = url;
    this.error = null;
    this.changed();
    const wc = tab.view.webContents;
    void wc.loadURL(url).catch((error: unknown) => {
      if (this.disposed || wc.isDestroyed() || tab.pending !== url) return;
      if (typeof error === "object" && error && "code" in error && error.code === "ERR_ABORTED")
        return;
      tab.pending = "";
      tab.failure = "Couldn’t load this page.";
      this.changed();
    });
  }

  select(id: number) {
    if (!this.tabs.has(id)) return;
    this.closePopup();
    this.active = id;
    this.error = null;
    this.changed();
    for (const name of ["1Password", "TitleCat"] as const)
      this.emit(name, "tabs.onActivated", [{ tabId: id, windowId: this.host.id }]);
  }

  close(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.tabs.delete(id);
    for (const name of ["1Password", "TitleCat"] as const)
      this.emit(name, "tabs.onRemoved", [id, { windowId: this.host.id, isWindowClosing: false }]);
    if (this.active === id) {
      const next = Array.from(this.tabs.keys()).at(-1);
      if (next) this.select(next);
      else this.create("", true);
    }
    if (!tab.view.webContents.isDestroyed())
      tab.view.webContents.close({ waitForBeforeUnload: false });
    this.changed();
  }

  offerDownload(contents: Electron.WebContents, item: Electron.DownloadItem) {
    const tab = this.current;
    if (
      this.disposed ||
      !tab ||
      !this.bounds ||
      tab.failure ||
      this.popup ||
      contents !== tab.view.webContents ||
      contents.isDestroyed() ||
      !this.host.isFocused()
    )
      return false;
    const url = item.getURL();
    const page = webAddress(contents.getURL());
    const file = webAddress(url);
    const source = file ?? page;
    if (!source) return false;
    if (page) {
      if (this.displayed !== tab.view) return false;
      if (!file && !(url.startsWith("blob:") && URL.parse(url)?.origin === page.origin))
        return false;
    } else {
      // Attachment responses in a new tab abort navigation before will-download.
      // There is no committed page, so require a link from our visible web tab.
      const opener = this.linkOpeners.get(contents);
      if (!file || contents.getURL() || opener === undefined || !this.tabs.has(opener))
        return false;
      this.linkOpeners.delete(contents);
      item.once("done", () => {
        if (this.disposed || contents.isDestroyed() || contents.getURL() || tab.pending) return;
        if (this.current === tab) this.select(opener);
        this.close(contents.id);
      });
    }
    // Leaving the destination unset makes Electron prompt for a save location.
    item.setSaveDialogOptions({ message: "Save a file from " + source.host + "?" });
    return true;
  }

  private focusAddress() {
    this.host.webContents.focus();
    this.host.webContents.send(PANTHER_WORK_BROWSER_STATE, this.key, "focus");
  }
  private contextMenu(tab: WorkTab, params: Electron.ContextMenuParams) {
    if (this.displayed !== tab.view) return;
    const wc = tab.view.webContents;
    const url = wc.getURL();
    const items: Electron.MenuItemConstructorOptions[] = [
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
      ...onePasswordMenuItems(this.host, wc, params),
    ];
    const extra: Electron.MenuItemConstructorOptions[] = [];
    for (const [menuItemId, entry] of this.menus) {
      if (
        entry.parentId ||
        typeof entry.title !== "string" ||
        entry.visible === false ||
        !Array.isArray(entry.contexts) ||
        !entry.contexts.some((c) => c === "all" || c === (params.isEditable ? "editable" : "page"))
      )
        continue;
      extra.push({
        label: entry.title.slice(0, 100),
        enabled: entry.enabled !== false,
        ...(entry.type === "checkbox" ? { type: "checkbox", checked: !!entry.checked } : {}),
        click: (item) => {
          if (this.displayed !== tab.view || wc.isDestroyed() || wc.getURL() !== url) return;
          this.emit("1Password", "contextMenus.onClicked", [
            { menuItemId, pageUrl: url, editable: params.isEditable, checked: item.checked },
            tabInfo(this, "1Password", tab),
          ]);
        },
      });
    }
    if (extra.length) items.push({ label: "1Password extension", submenu: extra });
    Electron.Menu.buildFromTemplate(items).popup({ window: this.host });
  }

  private closePopup() {
    this.login?.close();
    this.login = null;
    if (!this.popup) return;
    const { view } = this.popup;
    this.popup = null;
    if (!this.host.isDestroyed()) this.host.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }

  private showExtension(name: WorkExtensionName) {
    const same = this.popup?.name === name;
    this.closePopup();
    if (same || !this.profile.extensions.some((e) => e.name === name && e.status === "ready"))
      return;
    const view = new Electron.WebContentsView({ webPreferences: this.preferences });
    view.setBorderRadius(8);
    const url = extensionOrigin(name) + packages[name].popup;
    this.popup = { view, name, width: popupWidths[name], height: 1 };
    const contents = view.webContents;
    const close = () => {
      if (this.popup?.view !== view) return;
      this.closePopup();
      this.changed();
    };
    this.restrict(contents, name);
    contents.on("dom-ready", () => {
      if (this.popup?.view === view && contents.getURL() === url)
        contents.send(WORK_EXTENSION_LAYOUT, name, popupWidths[name]);
    });
    contents.ipc.on(WORK_EXTENSION_LAYOUT, (event, width: unknown, height: unknown) => {
      if (
        this.popup?.view !== view ||
        event.senderFrame !== contents.mainFrame ||
        contents.getURL() !== url ||
        typeof width !== "number" ||
        !Number.isSafeInteger(width) ||
        width < 1 ||
        width > popupWidths[name] ||
        typeof height !== "number" ||
        !Number.isSafeInteger(height) ||
        height < 1
      )
        return;
      if (this.popup.width === width && this.popup.height === height) return;
      this.popup.width = width;
      this.popup.height = height;
      this.draw();
    });
    contents.once("destroyed", close);
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.key !== "Escape") return;
      event.preventDefault();
      close();
    });
    contents.on("will-navigate", (event) => {
      if (!webAddress(event.url)) return;
      event.preventDefault();
      this.openTab(event.url, name);
    });
    this.draw();
    void contents.loadURL(url).then(
      () => {
        if (this.popup?.view === view && this.bounds) contents.focus();
      },
      () => {
        if (this.popup?.view !== view) return;
        this.error = "Couldn’t open " + name + ".";
        close();
      },
    );
  }

  private async confirm(message: string, detail: string, action: string) {
    const key = this.key;
    const { response } = await Electron.dialog.showMessageBox(this.host, {
      type: "question",
      message,
      detail,
      buttons: ["Cancel", action],
      cancelId: 0,
      defaultId: 0,
    });
    return response === 1 && this.matches(key) && !this.host.isDestroyed();
  }

  async perform(key: string, action: WorkBrowserAction): Promise<WorkBrowserCommandResult> {
    if (!this.matches(key)) return "stale";
    if (action.type === "dismiss" || (action.type === "place" && !action.bounds)) {
      if (action.type === "place") {
        this.focusRevision++;
        this.bounds = null;
      }
      if (this.popup) {
        this.closePopup();
        this.changed();
      } else this.draw();
      return true;
    }
    if (action.type === "place") {
      this.bounds = action.bounds;
      this.draw();
      return true;
    }
    if (!this.host.isFocused()) return "stale";
    const revision = this.focusRevision;
    const tab = this.current;
    await this.ready;
    if (
      !this.matches(key) ||
      !this.host.isFocused() ||
      revision !== this.focusRevision ||
      !tab ||
      tab !== this.current
    )
      return "stale";
    const wc = tab.view.webContents;
    this.error = null;
    if (action.type !== "extension") this.closePopup();
    switch (action.type) {
      case "new":
        this.openTab("");
        break;
      case "select":
        this.select(action.tab);
        break;
      case "close":
        this.close(action.tab);
        break;
      case "back":
        wc.navigationHistory.goBack();
        break;
      case "forward":
        wc.navigationHistory.goForward();
        break;
      case "reload":
        wc.reload();
        break;
      case "visit": {
        const url = addressInput(action.url);
        if (!url) {
          this.error = "Enter an HTTPS website address.";
          break;
        }
        if (action.newTab && (tab.pending || wc.getURL())) this.openTab(url.href);
        else this.visit(tab, url.href);
        break;
      }
      case "titlecat": {
        const target = webAddress(action.url ?? titlecatOrigin);
        if (!target || target.origin !== titlecatOrigin) return false;
        const matches = (candidate: WorkTab) => {
          const current = webAddress(candidate.pending || candidate.view.webContents.getURL());
          return (
            current?.origin === titlecatOrigin && (!action.url || current.href === target.href)
          );
        };
        const recent = this.lastTitlecat === null ? null : this.tabs.get(this.lastTitlecat);
        const existing =
          recent && matches(recent) ? recent : Array.from(this.tabs.values()).find(matches);
        if (existing) this.select(existing.view.webContents.id);
        else if (!tab.pending && !wc.getURL()) this.visit(tab, target.href);
        else this.openTab(target.href);
        break;
      }
      case "setup": {
        if (!this.profile.extensions.some((e) => e.name === "1Password" && e.status === "ready")) {
          this.error =
            "The 1Password extension is unavailable. Check its installation in Browser settings.";
          break;
        }
        if (this.profile.onePasswordReady) {
          this.showExtension("1Password");
          break;
        }
        const url = extensionOrigin("1Password") + "app/app.html#/page/welcome";
        const existing = Array.from(this.tabs.values()).find(
          (t) => t.view.webContents.getURL() === url,
        );
        if (existing) this.select(existing.view.webContents.id);
        else {
          const created = this.openTab(url, "1Password");
          if (created && this.workspace) this.workspace.setupTab = created.view.webContents.id;
        }
        break;
      }
      case "extension":
        this.showExtension(action.name);
        break;
      case "clear":
        if (
          await this.confirm(
            "Clear this Persistent browser profile?",
            "Closes its tabs and removes site and extension data for this Panther login. Your other browsers and Mac apps are unaffected.",
            "Clear profile",
          )
        ) {
          this.closePopup();
          this.closeAll();
          this.draw();
          try {
            await this.profile.detach(this, true);
          } catch {
            this.error =
              "Some extension data couldn’t be cleared. Check that the extensions are installed and retry.";
          }
          if (this.disposed) return false;
          this.ready = this.profile.attach(this);
          this.create("", true);
          await this.ready;
        } else return "cancelled";
        break;
      default:
        return false;
    }
    this.changed();
    return true;
  }
}
