import type { WorkExtensionName } from "@t3tools/contracts";
import { canRead, extensionAddress, matchesQuery } from "./policy.ts";

export interface WorkTab {
  readonly view: Electron.WebContentsView;
  readonly createdBy: WorkExtensionName | null;
  pending: string;
  failure: string | null;
}

interface Tabs {
  readonly host: Electron.BrowserWindow;
  readonly tabs: Map<number, WorkTab>;
  readonly active: number | null;
  readonly menus: Map<string, Record<string, unknown>>;
  create: (url: string, active: boolean, name: WorkExtensionName) => WorkTab;
  visit: (tab: WorkTab, url: string) => void;
  select: (id: number) => void;
  close: (id: number) => void;
}

export function tabInfo(owner: Tabs, name: WorkExtensionName, tab: WorkTab) {
  const contents = tab.view.webContents;
  const id = contents.id;
  const url = contents.getURL();
  const active = owner.active === id;
  return {
    id,
    windowId: owner.host.id,
    index: Array.from(owner.tabs.keys()).indexOf(id),
    active,
    selected: active,
    highlighted: active,
    incognito: false,
    pinned: false,
    status: tab.pending || contents.isLoadingMainFrame() ? "loading" : "complete",
    ...(canRead(name, url) ? { url, title: contents.getTitle() } : {}),
    ...(tab.pending && canRead(name, tab.pending) ? { pendingUrl: tab.pending } : {}),
  };
}

function options(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isManagedTab(name: WorkExtensionName, tab: WorkTab) {
  const page = tab.view.webContents.getURL();
  return (
    tab.createdBy === name &&
    (!page || page === "about:blank" || canRead(name, page)) &&
    (!tab.pending || canRead(name, tab.pending))
  );
}

// Browser extension IDs map only to views in this window. Never look them up in Electron's global registry.
export function extensionAction(
  owner: Tabs,
  name: WorkExtensionName,
  method: unknown,
  args: unknown,
) {
  if (
    name === "Granola" ||
    (name === "Webshare" && method !== "tabs.create") ||
    !Array.isArray(args) ||
    typeof method !== "string" ||
    (name !== "1Password" && method.startsWith("menus."))
  )
    throw new Error("Invalid extension request");
  const [first, second] = args as unknown[];
  const opt = options(first);
  const lookup = (id: unknown) => {
    const tab = typeof id === "number" ? owner.tabs.get(id) : undefined;
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error("Tab unavailable");
    return tab;
  };
  const all = () => Array.from(owner.tabs.values(), (t) => tabInfo(owner, name, t));
  const snapshot = (opts: Record<string, unknown>) => ({
    id: owner.host.id,
    focused: owner.host.isFocused(),
    type: "normal",
    state: "normal",
    incognito: false,
    ...owner.host.getContentBounds(),
    ...(opts.populate ? { tabs: all() } : {}),
  });
  const permittedUrl = (value: unknown) => {
    const target = extensionAddress(name, value);
    if (!target || !canRead(name, target.href)) throw new Error("Unavailable destination");
    return target.href;
  };
  switch (method) {
    case "menus.removeAll":
      owner.menus.clear();
      return;
    case "menus.remove":
      if (typeof first === "string") owner.menus.delete(first);
      return;
    case "menus.update":
      if (typeof first === "string" && owner.menus.has(first))
        owner.menus.set(first, { ...owner.menus.get(first), ...options(second) });
      return;
    case "menus.create":
      if (typeof opt.id === "string" && owner.menus.size < 64) owner.menus.set(opt.id, opt);
      return opt.id;
    case "windows.get":
      if (first !== owner.host.id && first !== -2) throw new Error("Window unavailable");
      return snapshot(options(second));
    case "windows.getCurrent":
      return snapshot(opt);
    case "windows.getAll":
      return [snapshot(opt)];
    case "tabs.get":
      return tabInfo(owner, name, lookup(first));
    case "tabs.query":
      return all().filter((tab) => matchesQuery(tab, opt));
    case "tabs.create":
    case "windows.create": {
      const url = permittedUrl(opt.url);
      const tab = owner.create(url, opt.active !== false, name);
      return method === "tabs.create" ? tabInfo(owner, name, tab) : snapshot({ populate: true });
    }
    case "tabs.update": {
      const tab = lookup(typeof first === "number" ? first : owner.active);
      const change = typeof first === "number" ? options(second) : opt;
      if (change.url !== undefined) {
        if (!isManagedTab(name, tab) && !canRead(name, tab.view.webContents.getURL()))
          throw new Error("Tab unavailable");
        owner.visit(tab, permittedUrl(change.url));
      }
      if (change.active) owner.select(tab.view.webContents.id);
      return tabInfo(owner, name, tab);
    }
    case "tabs.remove": {
      const list = (Array.isArray(first) ? first : [first]).map(lookup);
      if (!list.every((t) => isManagedTab(name, t)))
        throw new Error("Only extension-created tabs can be removed");
      for (const tab of list) owner.close(tab.view.webContents.id);
      return;
    }
    case "tabs.reload": {
      const tab = lookup(typeof first === "number" ? first : owner.active);
      if (!canRead(name, tab.view.webContents.getURL())) throw new Error("Tab unavailable");
      tab.view.webContents.reload();
      return;
    }
    case "webNavigation.getAllFrames":
    case "webNavigation.getFrame": {
      if (name !== "1Password") throw new Error("Unsupported extension operation");
      const main = lookup(opt.tabId).view.webContents.mainFrame;
      const frameId = (frame: Electron.WebFrameMain) =>
        frame === main ? 0 : frame.frameTreeNodeId;
      const frames = main.framesInSubtree
        .filter((frame) => !frame.detached && canRead(name, frame.url))
        .map((frame) => ({
          frameId: frameId(frame),
          parentFrameId: frame.parent ? frameId(frame.parent) : -1,
          url: frame.url,
          errorOccurred: false,
        }));
      return method === "webNavigation.getFrame"
        ? (frames.find((f) => f.frameId === opt.frameId) ?? null)
        : frames;
    }
    default:
      throw new Error("Unsupported extension operation");
  }
}
