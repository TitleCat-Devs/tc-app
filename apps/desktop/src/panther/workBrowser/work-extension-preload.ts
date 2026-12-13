import { contextBridge, ipcRenderer } from "electron";
import type { WorkExtensionName } from "@t3tools/contracts";
import { WORK_EXTENSION_ACTION, WORK_EXTENSION_EVENT, WORK_EXTENSION_LAYOUT } from "./protocol.ts";

type Listener = (...args: unknown[]) => void;
type ExtensionApi = {
  runtime?: { id: string; getManifest: () => { host_permissions?: string[] } };
  tabs?: Record<string, unknown>;
  [key: string]: unknown;
};

// Electron runs this function's source in the extension's world, independently of the preload.
function install(
  invoke: (method: string, args: unknown[]) => Promise<unknown>,
  subscribe: (listener: (name: string, args: unknown[]) => void) => void,
) {
  const globals = globalThis as { browser?: ExtensionApi; chrome?: ExtensionApi };
  const api = globals.chrome;
  if (!api?.runtime?.id || !api.tabs || api.runtime.id === "opaadbjlebbbnmjjgdmdllingedoleml")
    return;
  // 1Password clears the toolbar popup for setup and restores it when the
  // account is available, even when locked. We only need the yes/no signal.
  if (api.runtime.id === "aeblfdkhhhdcdjpifhhbdiojplfjncoa" && typeof document === "undefined") {
    const action = api.action as { setPopup?: (...args: unknown[]) => unknown } | undefined;
    if (action?.setPopup) {
      const setPopup = action.setPopup.bind(action);
      let previous: boolean | undefined;
      action.setPopup = (...args) => {
        const request = args[0] as { popup?: string; tabId?: unknown } | undefined;
        if (
          request?.tabId === undefined &&
          (request?.popup === "" || request?.popup === "/popup/index.html") &&
          previous !== Boolean(request.popup)
        ) {
          previous = Boolean(request.popup);
          void invoke("action.setPopup", [previous]).catch(() => {});
        }
        return setPopup(...args);
      };
    }
  }
  const listeners = new Map<string, Set<Listener>>();
  function event(name: string) {
    const set = new Set<Listener>();
    listeners.set(name, set);
    return {
      addListener: (listener: Listener) => {
        set.add(listener);
      },
      removeListener: (listener: Listener) => {
        set.delete(listener);
      },
      hasListener: (listener: Listener) => set.has(listener),
      hasListeners: () => set.size > 0,
    };
  }
  subscribe((name, args) => {
    for (const listener of listeners.get(name) ?? []) listener(...args);
  });
  const call =
    (method: string) =>
    (...args: unknown[]) => {
      const callback = typeof args.at(-1) === "function" ? args.pop() : undefined;
      const pending = invoke(method, args);
      if (typeof callback !== "function") return pending;
      void pending.then(
        (value) => callback(value),
        () => callback(),
      );
      return undefined;
    };
  if (api.runtime.id === "bdokeillmfmaogjpficejjcjekcflkdh") {
    const root = "https://" + api.runtime.id + ".chromiumapp.org/";
    const auth = event("proxy.challenge");
    const identity = {
      getRedirectURL: (path = "") => root + path.replace(/^\//, ""),
      launchWebAuthFlow: call("identity.launchWebAuthFlow"),
    };
    const cookies = {
      get: call("cookies.get"),
      set: call("cookies.set"),
      remove: call("cookies.remove"),
    };
    const proxy = {
      settings: { set: call("proxy.set"), clear: call("proxy.clear") },
      onProxyError: event("proxy.error"),
    };
    for (const target of new Set([api, globals.browser])) {
      if (!target) continue;
      const storage = target.storage as { local?: unknown; sync?: unknown } | undefined;
      // This extension keeps its own sign-in in chrome.storage.sync. There is no
      // Chrome account in Panther, so use the extension's local storage area.
      if (storage?.local) storage.sync = storage.local;
      target.cookies = cookies;
      target.identity = identity;
      if (target.proxy && typeof target.proxy === "object") Object.assign(target.proxy, proxy);
      else target.proxy = proxy;
      if (target.tabs) target.tabs.create = call("tabs.create");
      const webRequest = {
        onAuthRequired: {
          ...auth,
          addListener: (listener: Listener) => {
            auth.addListener((id, challenger) => {
              listener({ isProxy: true, challenger, url: "" }, (result: unknown) => {
                void invoke("proxy.answer", [id, result]).catch(() => {});
              });
            });
          },
        },
      };
      if (target.webRequest && typeof target.webRequest === "object")
        Object.assign(target.webRequest, webRequest);
      else target.webRequest = webRequest;
    }
    return;
  }
  const tabs: Record<string, unknown> = {};
  for (const name of ["get", "query", "create", "remove", "update", "reload"]) {
    tabs[name] = call("tabs." + name);
  }
  for (const name of ["onActivated", "onCreated", "onRemoved", "onUpdated"]) {
    tabs[name] = event("tabs." + name);
  }
  const windows = {
    WINDOW_ID_NONE: -1,
    WINDOW_ID_CURRENT: -2,
    get: call("windows.get"),
    getCurrent: call("windows.getCurrent"),
    getLastFocused: call("windows.getCurrent"),
    getAll: call("windows.getAll"),
    create: call("windows.create"),
    onCreated: event("windows.onCreated"),
    onRemoved: event("windows.onRemoved"),
    onFocusChanged: event("windows.onFocusChanged"),
  };
  const navigation = {
    getAllFrames: call("webNavigation.getAllFrames"),
    getFrame: call("webNavigation.getFrame"),
    onBeforeNavigate: event("webNavigation.onBeforeNavigate"),
    onCommitted: event("webNavigation.onCommitted"),
    onCreatedNavigationTarget: event("webNavigation.onCreatedNavigationTarget"),
    onDOMContentLoaded: event("webNavigation.onDOMContentLoaded"),
    onCompleted: event("webNavigation.onCompleted"),
  };
  const unsupported = async () => {
    throw new Error("Unavailable in this browser");
  };
  const optional = {
    permissions: {
      contains: async ({
        permissions = [],
        origins = [],
      }: {
        permissions?: string[];
        origins?: string[];
      }) =>
        !permissions.length &&
        !!api.runtime?.getManifest().host_permissions?.includes("<all_urls>") &&
        origins.every((pattern) => pattern.startsWith("https://") && pattern.endsWith("/*")),
    },
    commands: { onCommand: event("commands.onCommand"), getAll: async () => [] },
    downloads: { onChanged: event("downloads.onChanged"), download: unsupported },
    notifications: {
      onClicked: event("notifications.onClicked"),
      onClosed: event("notifications.onClosed"),
      onButtonClicked: event("notifications.onButtonClicked"),
      getPermissionLevel: async () => "denied",
      getAll: async () => ({}),
      create: unsupported,
      clear: async () => false,
    },
    contextMenus: {
      onClicked: event("contextMenus.onClicked"),
      create: call("menus.create"),
      update: call("menus.update"),
      remove: call("menus.remove"),
      removeAll: call("menus.removeAll"),
    },
    privacy: {
      services: {
        passwordSavingEnabled: {
          get: async () => ({ value: false, levelOfControl: "not_controllable" }),
          set: unsupported,
          clear: unsupported,
          onChange: event("privacy.passwordSavingEnabled.onChange"),
        },
      },
    },
  };
  for (const target of new Set([api, globals.browser])) {
    if (!target?.tabs) continue;
    Object.assign(target.tabs, tabs);
    target.windows = windows;
    if (api.runtime.id === "aeblfdkhhhdcdjpifhhbdiojplfjncoa") {
      target.webNavigation = navigation;
      for (const [key, value] of Object.entries(optional)) target[key] ??= value;
    }
  }
}

function observePopup(name: WorkExtensionName, width: number) {
  const body = document.body;
  if (!body) return;
  if (name === "TitleCat") {
    // Panther packages this extension. Leave required version updates visible.
    const hideMigration = () => {
      const notice = body.querySelector<HTMLElement>(":scope > aside.update-notice");
      if (
        notice?.textContent?.startsWith(
          "You’re using the legacy TitleCat extension. It still works.",
        )
      )
        notice.hidden = true;
    };
    hideMigration();
    new MutationObserver(hideMigration).observe(body, { childList: true });
  }
  const measure = () => {
    const naturalWidth = name === "1Password" && body.dataset.width ? body.offsetWidth : width;
    if (!naturalWidth || !body.offsetHeight) return;
    const zoom = Math.min(1, window.innerWidth / naturalWidth);
    if (!zoom) return;
    body.style.zoom = String(zoom);
    ipcRenderer.send(
      WORK_EXTENSION_LAYOUT,
      naturalWidth,
      Math.ceil(body.getBoundingClientRect().height),
    );
  };
  new ResizeObserver(measure).observe(body, { box: "border-box" });
  window.addEventListener("resize", measure);
  measure();
}

if (process.type === "renderer" && process.isMainFrame) {
  ipcRenderer.once(WORK_EXTENSION_LAYOUT, (_event, name: WorkExtensionName, width: number) =>
    observePopup(name, width),
  );
}

// Offscreen documents have no isolated world. TitleCat already routes their
// tab requests through its service worker using chrome.runtime.
if (process.contextIsolated) {
  contextBridge.executeInMainWorld({
    func: install,
    args: [
      (method: string, args: unknown[]) => ipcRenderer.invoke(WORK_EXTENSION_ACTION, method, args),
      (listener: (name: string, args: unknown[]) => void) => {
        ipcRenderer.on(WORK_EXTENSION_EVENT, (_event, name: string, args: unknown[]) =>
          listener(name, args),
        );
      },
    ],
  });
}
