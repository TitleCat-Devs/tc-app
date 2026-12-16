import { afterEach, expect, it, vi } from "vite-plus/test";

import { workspaceLink } from "@t3tools/shared/panther/workspaceLink";
import type { ContextMenuParams, IpcMainEvent, WebContents } from "electron";
import { attachSlackLinkRouting, slackLinkMenuItems } from "../SlackLinkRouting.ts";
import { workspaceUrl } from "../WorkspaceLinks.ts";
import { downloadSource } from "./downloads.ts";
import { popupBounds } from "./extensionPopup.ts";
import { titlecatTab } from "./tabNavigation.ts";
import { workBrowserBridge } from "./bridge.ts";
import { extensionOrigin } from "./packages.ts";
import { addressInput, workBounds, workTabLabel } from "./policy.ts";
import { workPartition } from "./profile.ts";
import {
  WebshareProxy,
  webshareCookie,
  webshareEndpoint,
  webshareGoogleLogin,
} from "./webshare.ts";
import { extensionAction, type WorkTab } from "./tabApi.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("only exposes browser commands in the local Mac app and requires a gesture for navigation", async () => {
  const ipc = { invoke: vi.fn(async () => true), on: vi.fn(), off: vi.fn() };
  for (const url of [
    "https://app/",
    "panther://app.example/",
    "panther://user@app/",
    "panther-dev://app.example/",
  ]) {
    vi.stubGlobal("location", new URL(url));
    expect(workBrowserBridge("darwin", ipc).workBrowser).toBeUndefined();
  }
  vi.stubGlobal("location", new URL("panther-dev://app/"));
  expect(workBrowserBridge("linux", ipc).workBrowser).toBeUndefined();
  expect(workBrowserBridge("darwin", ipc).workBrowser).toBeDefined();
  vi.stubGlobal("location", new URL("panther://app/"));
  expect(workBrowserBridge("win32", ipc).workBrowser).toBeUndefined();
  const api = workBrowserBridge("darwin", ipc).workBrowser!;
  const userActivation = { isActive: false };
  vi.stubGlobal("navigator", { userActivation });
  expect(await api.send("work", { type: "setup" })).toBe("cancelled");
  expect(await api.send("work", { type: "clear" })).toBe("cancelled");
  expect(ipc.invoke).not.toHaveBeenCalled();
  userActivation.isActive = true;
  expect(await api.send("work", { type: "setup" })).toBe(true);
  expect(ipc.invoke).toHaveBeenCalledOnce();
});

it("opens only the exact guest destination once without a second gesture in the app", async () => {
  vi.stubGlobal("location", new URL("panther://app/"));
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  const ipc = { invoke: vi.fn(async () => true), on: vi.fn(), off: vi.fn() };
  const api = workBrowserBridge("darwin", ipc).workBrowser!;
  const open = vi.fn();
  const off = api.onLink!(open);
  const receive = ipc.on.mock.calls[0]![1];
  const url =
    "https://app.titlecat.com/title-commitments/5cc6902d-3d04-4535-9377-3df23df4e78c/example-st";
  const wrapped = "https://slack-redir.net/link?url=" + encodeURIComponent(url);
  expect(workspaceUrl(wrapped)?.href).toBe(url);
  expect(workspaceUrl(url)?.href).toBe(url);
  expect(workspaceLink(new URL(url))).toBeNull();
  receive({}, url);
  expect(open).toHaveBeenCalledWith(url);
  expect(
    await api.send("work", { type: "visit", url: "https://other.example/", newTab: true }),
  ).toBe("cancelled");
  expect(await api.send("work", { type: "clear" })).toBe("cancelled");
  expect(await api.send("work", { type: "titlecat", url })).toBe(true);
  expect(await api.send("work", { type: "titlecat", url })).toBe("cancelled");
  receive({}, url);
  off();
  expect(await api.send("work", { type: "titlecat", url })).toBe("cancelled");
  expect(ipc.invoke).toHaveBeenCalledOnce();
});

it("routes a Slack card popup once and offers both browsers in its native menu", async () => {
  const commitment =
    "https://app.titlecat.com/title-commitments/5cc6902d-3d04-4535-9377-3df23df4e78c/example-st";
  const wrap = (url: string) => "https://slack-redir.net/link?url=" + encodeURIComponent(url);
  const host = { getURL: () => "panther://app/", isDestroyed: () => false, send: vi.fn() };
  const frame = {
    origin: "https://app.slack.com",
    url: "https://app.slack.com/client/TABCD/D1234",
    detached: false,
    executeJavaScript: async () => ({
      explicit: null,
      links: [[], [wrap(commitment + "?tracking=1")]],
    }),
  };
  type Receive = (event: IpcMainEvent, raw: unknown, command: unknown) => void;
  const on = vi.fn<(_channel: string, receive: Receive) => void>();
  const guest = {
    mainFrame: frame,
    hostWebContents: host,
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    ipc: { on },
  };
  const contents = guest as unknown as WebContents;
  const chrome = vi.fn<(_host: WebContents, link: URL) => void>();
  const defaultDestination = vi
    .fn<() => Promise<"persistent" | "chrome">>()
    .mockResolvedValue("persistent");
  const routePopup = attachSlackLinkRouting(contents, "darwin", defaultDestination, chrome);
  const receive = on.mock.calls[0]![1];
  const from = (senderFrame: unknown) => ({ senderFrame }) as IpcMainEvent;
  receive(from(null), null, true);
  expect(routePopup(wrap(commitment))).toBe(false);
  receive(from(frame), null, true);
  expect(routePopup(wrap(commitment))).toBe(true);
  expect(routePopup(wrap(commitment))).toBe(false);
  await Promise.resolve();
  expect(chrome.mock.calls[0]?.[1]?.href).toBe(commitment);
  expect(host.send).not.toHaveBeenCalled();

  defaultDestination.mockResolvedValue("chrome");
  const entries = await slackLinkMenuItems(contents, {
    frame,
    linkURL: "",
    x: 10,
    y: 10,
  } as unknown as ContextMenuParams);
  expect(entries.map((entry) => entry.label)).toEqual([
    "Open in Google Chrome (default)",
    "Open in Persistent browser (⌘-click)",
  ]);
  entries[1]?.click?.(null as never, undefined, {} as never);
  expect(host.send).toHaveBeenCalledExactlyOnceWith("panther:open-web-link", commitment);
  frame.url = "https://app.slack.com/client/TABCD/D9999";
  entries[0]?.click?.(null as never, undefined, {} as never);
  expect(chrome).toHaveBeenCalledOnce();
});

it("routes supported app destinations without confusing redirectors or login pages with app tabs", () => {
  const section = (raw: string) => {
    const url = workspaceUrl(raw);
    return url && workspaceLink(url)?.section;
  };
  expect(section("https://titlecat.slack.com/archives/C0123/p1234567890123456?thread_ts=1.2")).toBe(
    "slack",
  );
  expect(section("https://app.slack.com/client/TABCD/D1234")).toBe("slack");
  expect(section("https://titlecat.slack.com/messages/CABCD/")).toBe("slack");
  expect(section("https://slack.com/app_redirect?channel=CABCD&team=TABCD")).toBe("slack");
  expect(section("https://calendar.google.com/calendar/u/0/r/eventedit/123")).toBe("calendar");
  expect(section("https://mail.google.com/mail/u/0/#inbox/a6fe12")).toBe("mail");
  expect(section("https://app.titlecat.com/internal/crm?issue=TIT-31")).toBe("crm");
  expect(section("https://notes.granola.ai/d/example")).toBe("granola");
  expect(
    section("https://www.google.com/url?q=https%3A%2F%2Ftitlecat.slack.com%2Farchives%2FCABC"),
  ).toBe("slack");
  expect(section("https://app.slack.com/signin")).toBeUndefined();
  expect(section("https://titlecat.slack.com.evil.example/archives/C1")).toBeUndefined();
  expect(workspaceUrl("https://slack-redir.net/link?url=javascript%3Avoid(0)")).toBeNull();
  expect(workspaceUrl("https://name:password@titlecat.slack.com/archives/C1")).toBeNull();
});

it("separates logins and keeps privileged addresses out of the omnibox", () => {
  expect(
    new Set([null, "local", "first", "second"].map((login) => workPartition(login))).size,
  ).toBe(4);
  expect(workPartition("first", true)).not.toBe(workPartition("first"));
  expect(workPartition("first")).not.toContain("first");
  expect(workPartition("first")).not.toMatch(/preview/);
  expect(addressInput("app.privacy.com/login")?.href).toBe("https://app.privacy.com/login");
  const address = "https://app.privacy.com/login?private=123#secret";
  expect(workTabLabel(address, "app.privacy.com/login?private=123#secret")).toBe("app.privacy.com");
  expect(workTabLabel(address, "Privacy | Login")).toBe("Privacy | Login");
  expect(workTabLabel(extensionOrigin("1Password") + "app/app.html#/welcome", "Page")).toBe(
    "1Password",
  );
  for (const raw of [
    "",
    "http://example.test",
    "file:///tmp/x",
    "javascript:alert(1)",
    "https://name:password@example.test/",
    extensionOrigin("1Password"),
    "data:text/html,test",
  ]) {
    expect(addressInput(raw)).toBeNull();
  }
  expect(workBounds({ x: 10, y: 15, width: 500, height: 300 }, 2, [300, 200])).toEqual({
    x: 20,
    y: 30,
    width: 280,
    height: 170,
  });
  expect(workBounds({ x: 1000, y: 0, width: 400, height: 1 }, 1, [300, 200])).toBeNull();
});

function tab(id: number, url: string, createdBy: WorkTab["createdBy"] = null): WorkTab {
  const view = {
    webContents: {
      id,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => url,
      getTitle: () => "Page " + id,
    },
  } as unknown as Electron.WebContentsView;
  return { view, createdBy, pending: "", failure: null };
}

it("limits extension discovery and control to permitted browser tabs, including during redirects", () => {
  const order = tab(1, "https://secure.qualia.io/orders/abc", "TitleCat");
  const owner = {
    host: { id: 4 } as Electron.BrowserWindow,
    active: 2,
    tabs: new Map([
      [1, order],
      [2, tab(2, "https://app.privacy.com/login")],
      [3, tab(3, "https://qualia.io.example.test/")],
      [4, tab(4, extensionOrigin("1Password") + "app/app.html", "1Password")],
    ]),
    menus: new Map(),
    create: vi.fn(),
    visit: vi.fn(),
    select: vi.fn(),
    close: vi.fn(),
  };
  const query = (method: string, ...args: unknown[]) =>
    extensionAction(owner, "TitleCat", method, args);
  expect(query("tabs.query", { url: "https://*.qualia.io/*" })).toMatchObject([
    { id: 1, title: "Page 1", status: "complete" },
  ]);
  for (const id of [2, 3, 4]) {
    const result = query("tabs.get", id);
    expect(result).not.toHaveProperty("url");
    expect(result).not.toHaveProperty("title");
  }
  expect(() => query("tabs.get", 1234)).toThrow();
  expect(() => query("tabs.create", { url: extensionOrigin("1Password") })).toThrow();
  expect(() => query("tabs.update", 2, { url: "https://app.titlecat.com/" })).toThrow();
  expect(() => query("tabs.remove", [1, 2])).toThrow();
  expect(() => query("menus.create", { id: "pretend" })).toThrow();
  expect(() => extensionAction(owner, "Granola", "tabs.query", [{}])).toThrow();
  expect(() => extensionAction(owner, "Webshare", "tabs.query", [{}])).toThrow();
  expect(() =>
    extensionAction(owner, "Webshare", "tabs.create", [{ url: "https://app.titlecat.com/" }]),
  ).toThrow();
  expect(extensionAction(owner, "1Password", "tabs.query", [{ active: true }])).toMatchObject([
    { id: 2, url: "https://app.privacy.com/login" },
  ]);
  expect(() => extensionAction(owner, "1Password", "tabs.get", [888])).toThrow();
  order.pending = "https://other.example.test/";
  expect(query("tabs.get", 1)).not.toHaveProperty("pendingUrl");
  expect(() => query("tabs.remove", 1)).toThrow();
  expect(owner.close).not.toHaveBeenCalled();
  order.pending = "";
  query("tabs.remove", 1);
  expect(owner.close).toHaveBeenCalledWith(1);
});
it("only accepts Webshare destinations, proxy settings and dashboard cookies in their own scope", async () => {
  const settings = (host: string, port = 8000, scope = "regular") => ({
    scope,
    value: { mode: "fixed_servers", rules: { singleProxy: { scheme: "http", host, port } } },
  });
  expect(webshareEndpoint(settings("p.webshare.io"))).toEqual({
    host: "p.webshare.io",
    port: 8000,
  });
  expect(webshareEndpoint(settings("16.30.0.10")).host).toBe("16.30.0.10");
  for (const bad of [
    settings("p.webshare.io.example"),
    settings("10.0.0.5"),
    settings("127.0.0.1"),
    settings("169.254.169.254"),
    settings("127.1"),
    settings("p.webshare.io", 65536),
    settings("p.webshare.io", 80, "incognito_session_only"),
  ])
    expect(() => webshareEndpoint(bad)).toThrow();
  const get = vi.fn(async () => []);
  const session = { cookies: { get } } as unknown as Electron.Session;
  for (const options of [
    { url: "https://other.example.test", name: "ssotoken" },
    { url: "https://dashboard.webshare.io", name: "session" },
  ])
    await expect(webshareCookie(session, "cookies.get", options)).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  const query = new URLSearchParams({
    client_id: "186704426882-l16ev1p3h8eai6btjq3b929csie3kgm5.apps.googleusercontent.com",
    redirect_uri: "https://bdokeillmfmaogjpficejjcjekcflkdh.chromiumapp.org/auth/google",
    scope: "openid profile email",
    response_type: "code",
  });
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + query;
  expect(webshareGoogleLogin({ url, interactive: true })).toBe(url);
  expect(
    webshareGoogleLogin({ url: url + "&redirect_uri=https://example.test", interactive: true }),
  ).toBeNull();
  expect(webshareGoogleLogin({ url, interactive: false })).toBeNull();
});

it("waits for the saved Webshare route and drains pooled connections before navigating", async () => {
  const closed = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const setProxy = vi.fn(async () => {});
  const clearAuthCache = vi.fn(async () => {});
  const session = {
    setProxy,
    clearAuthCache,
    closeAllConnections: () => {
      closing.resolve();
      return closed.promise;
    },
  } as unknown as Electron.Session;
  const proxy = new WebshareProxy(session, () => {});
  proxy.beginRestore();
  const ready = proxy.restored();
  const connecting = proxy.configure({ host: "p.webshare.io", port: 8000 });
  await closing.promise;
  expect(proxy.waitingForSettings).toBe(true);
  closed.resolve();
  await Promise.all([ready, connecting]);
  expect(proxy.waitingForSettings).toBe(false);
  expect(proxy.status).toBe("on");
  expect(setProxy).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "fixed_servers",
      proxyRules: "http://p.webshare.io:8000",
    }),
  );
  await proxy.configure(null);
  expect(proxy.status).toBe("off");
  expect(setProxy).toHaveBeenLastCalledWith({ mode: "system" });
  expect(clearAuthCache).toHaveBeenCalledTimes(2);
});

it("keeps the active record on reopen and sizes popups to the visible area", () => {
  const target = new URL("https://app.titlecat.com/title-commitments/42");
  const open = tab(1, target.href);
  const recent = tab(2, "https://app.titlecat.com/");
  const tabs = new Map([
    [1, open],
    [2, recent],
  ]);
  expect(titlecatTab(tabs, 2, target, true)).toBe(open);
  expect(titlecatTab(tabs, 2, target, false)).toBe(recent);
  recent.pending = "https://app.titlecat.com.example/";
  expect(titlecatTab(tabs, 2, target, false)).toBe(open);
  const rect = { x: 170, y: 44, width: 500, height: 300 };
  expect(popupBounds(rect, { width: 320, height: 91 })).toEqual({
    x: 350,
    y: 44,
    width: 320,
    height: 91,
  });
  expect(popupBounds(rect, { width: 600, height: 490 })).toEqual(rect);
});

it("requires a visible secure page or its blank download tab and rejects cross-site blobs", () => {
  const url = "https://example.test/";
  const file = "https://cdn.example.test/file";
  expect(downloadSource(url, file, true, false)?.hostname).toBe("cdn.example.test");
  expect(downloadSource(url, file, false, true)).toBeNull();
  expect(downloadSource("", file, false, false)).toBeNull();
  expect(downloadSource("", file, false, true)?.href).toBe(file);
  expect(downloadSource(url, "blob:" + file, true, true)).toBeNull();
  expect(downloadSource(url, "blob:" + url + "id", true, false)?.href).toBe(url);
});

it("keeps browsing paused after a missing saved route until a deliberate recovery", async () => {
  const session = {
    setProxy: vi.fn(async () => {}),
    clearAuthCache: async () => {},
    closeAllConnections: async () => {},
  } as unknown as Electron.Session;
  const proxy = new WebshareProxy(session, () => {});
  proxy.beginRestore();
  const complete = proxy.restored();
  proxy.restoreFailed();
  await complete;
  expect(proxy.status).toBe("blocked");
  expect(proxy.waitingForSettings).toBe(true);
  expect(session.setProxy).not.toHaveBeenCalled();
  await proxy.configure(null);
  expect(proxy.waitingForSettings).toBe(false);
  expect(session.setProxy).toHaveBeenCalledWith({ mode: "system" });
});
