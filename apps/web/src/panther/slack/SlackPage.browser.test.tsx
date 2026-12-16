import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type DesktopPreviewBridge, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { acquireBrowserSurface } from "../../browser/browserSurfaceStore";
import { SidebarProvider } from "../../components/ui/sidebar";
import { toastManager, ToastProvider } from "../../components/ui/toast";
import { createMemoryStorage } from "../../lib/storage";
import { CalendarPage } from "../calendar/CalendarPage";
import { workObjectRecord } from "../objects/workObject";
import { PantherPanelHostContext, type PantherPanelHost } from "../panel/pantherRouter";
import { planWorkItemFiles } from "../panel/workItemFiles";
import { PantherTabBadge, WorkspaceBadges } from "../panel/workspaceBadges";
import { PantherWebviewHost } from "../webview/PantherWebviewHost";
import {
  attachPantherWebviewElement,
  forgetPantherWebview,
  handleSlackWebviewIpcMessage,
  pantherWebviewReload,
  pantherWebviewTabId,
  type PantherWebviewElement,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";
import { SlackPage } from "./SlackPage";
import { readSlackDirectory } from "./slackStore";

const getPreviewConfig = vi.hoisted(() => vi.fn<DesktopPreviewBridge["getPreviewConfig"]>());
vi.mock("../../components/preview/previewBridge", () => ({
  previewBridge: { getPreviewConfig },
}));
vi.mock(import("../../env"), () => ({ isElectron: true }));
vi.mock(import("../sessions/newThread"), async (load) => ({
  ...(await load()),
  useOpenPantherDraft: () => async () => null,
}));

it("receives only current Slack huddle invites off-page and opens the same guest without joining", async () => {
  const local = createMemoryStorage();
  const auth = "panther:titlecat-auth";
  local.setItem(auth, JSON.stringify({ clientId: "huddle-test", accessToken: "fixture" }));
  using _storage = stubGlobal("localStorage", local);
  window.dispatchEvent(new StorageEvent("storage", { key: auth }));
  using _reset = {
    [Symbol.dispose]() {
      forgetPantherWebview("slack");
      local.removeItem(auth);
      window.dispatchEvent(new StorageEvent("storage", { key: auth }));
    },
  };
  const revealWindow = vi.fn(async () => {});
  const preloaded = Promise.withResolvers<readonly string[]>();
  let login: string | null = null;
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    getSlackWebviewConfig: async () => ({ partition: "fixture", webPreferences: "" }),
    signInWebApp: vi.fn(),
    getWebAppSignInStatus: async () => ({
      slack: login !== null,
      google: false,
      loginIds: { slack: login, google: null },
    }),
    revealWindow,
  });
  using _fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/connections"))
      return Response.json({
        employee: "employee@example.test",
        google: { connected: false },
        slack: { connected: true },
      });
    if (url.pathname.endsWith("/item-sessions/query")) {
      preloaded.resolve(JSON.parse(String(init.body)).items);
      return Response.json({ sessions: [] });
    }
    const request = JSON.parse(String(init.body)) as { path: string };
    if (request.path === "users.conversations") return Response.json({ channels: [] });
    if (request.path === "users.list") return Response.json({ members: [] });
    if (request.path === "auth.test")
      return Response.json({
        user_id: "U1",
        user: "ana",
        team_id: "T1",
        team: "Work",
        url: "https://work.slack.com/",
      });
    throw new Error("Unexpected request");
  });
  class Alert extends EventTarget {
    static permission = "granted";
    static sent: Alert[] = [];
    close = vi.fn();
    constructor() {
      super();
      Alert.sent.push(this);
    }
  }
  using _notification = stubGlobal("Notification", Alert);
  using focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using _show = vi.spyOn(window, "focus").mockImplementation(() => {});
  const navigated = vi.fn();
  const surface = (project?: string, href = "/slack") => {
    const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(project ?? "none"));
    return (
      <ToastProvider>
        <WorkspaceBadges>
          <PantherTabBadge section="slack" />
        </WorkspaceBadges>
        <PantherWebviewHost />
        {project && (
          <PantherPanelHostContext
            key={project}
            value={{
              section: "slack",
              href,
              active: true,
              surfaceId: project,
              threadRef: ref,
              composerDraftTarget: ref,
              navigateHref: navigated,
              setTitle: vi.fn(),
              attachToThread: vi.fn(),
            }}
          >
            <SlackPage />
          </PantherPanelHostContext>
        )}
      </ToastProvider>
    );
  };
  await using screen = await render(surface(), { router: "/mail" });
  const selector = '[data-panther-webview-host="slack"] webview';
  expect(screen.container.querySelector(selector)).toBeNull();
  login = "first";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(screen.container.querySelector(selector)).not.toBeNull());
  let team = "T1";
  const guest = Object.assign(screen.container.querySelector(selector)!, {
    getURL: () => `https://app.slack.com/client/${team}/C1`,
    getTitle: () => "(•) Private sender | Work - Slack",
    loadURL: vi.fn(async (_url: string) => {}),
    send: vi.fn(),
  });
  const unread = screen.getByText(/Unread Slack notifications/);
  guest.dispatchEvent(new Event("dom-ready"));
  await expect.element(unread).toBeInTheDocument();
  expect(readSlackDirectory()).toBeNull();
  const ring = (ringing: boolean, teamId = team) =>
    guest.dispatchEvent(
      Object.assign(new Event("ipc-message"), {
        channel: "panther:slack-huddle",
        args: [{ teamId, ringing }],
      }),
    );
  const action = browserPage.getByRole("button", { name: "Open Slack" });
  const incomingAlert = async () => {
    const index = Alert.sent.length;
    ring(false);
    ring(true);
    await vi.waitFor(() => expect(Alert.sent).toHaveLength(index + 1));
    return Alert.sent[index]!;
  };
  const invite = () => usePantherWebviewStore.getState().slackHuddle;
  const slot = acquireBrowserSurface(pantherWebviewTabId("slack"));
  using _slot = { [Symbol.dispose]: slot.release };
  const rect = { x: 0, y: 0, width: 640, height: 480 };
  await act(() => {
    slot.present(rect, true);
    ring(true);
  });
  await vi.waitFor(() => expect(invite()).toBeNull());
  await expect.element(action).not.toBeInTheDocument();
  await act(() => {
    ring(false);
    slot.present(rect, false);
    ring(true, "T2");
  });
  expect(invite()).toBeNull();
  ring(true);
  ring(true);
  await expect.element(action).toBeVisible();
  await act(() => {
    guest.dispatchEvent(
      Object.assign(new Event("ipc-message"), {
        channel: "panther:slack-context",
        args: [{ teamId: team, channelId: "C1" }],
      }),
    );
  });
  await screen.router!.navigate({ to: "/calendar" });
  expect(invite()?.teamId).toBe("T1");
  expect(screen.container.querySelector(selector)).toBe(guest);
  expect(usePantherWebviewStore.getState().ready.slack).toBeDefined();
  await expect.element(unread).toBeInTheDocument();
  const sidebarBadge = (value: boolean, teamId = team) =>
    guest.dispatchEvent(
      Object.assign(new Event("ipc-message"), {
        channel: "panther:slack-unread",
        args: [{ teamId, unread: value }],
      }),
    );
  sidebarBadge(true);
  guest.dispatchEvent(Object.assign(new Event("page-title-updated"), { title: "Work - Slack" }));
  await expect.element(unread).toBeInTheDocument();
  sidebarBadge(false, "T2");
  await expect.element(unread).toBeInTheDocument();
  sidebarBadge(false);
  await expect.element(unread).not.toBeInTheDocument();
  sidebarBadge(true);
  await expect.element(unread).toBeInTheDocument();
  sidebarBadge(false);
  await expect.element(unread).not.toBeInTheDocument();
  expect(Alert.sent).toHaveLength(0);
  await userEvent.click(browserPage.getByRole("button", { name: "Dismiss notification" }));
  await expect.element(action).not.toBeInTheDocument();
  expect(screen.router?.state.location.pathname).toBe("/calendar");
  ring(false);
  ring(true);
  await expect.element(action).toBeVisible();
  ring(false);
  await expect.element(action).not.toBeInTheDocument();
  ring(true);
  await userEvent.click(action);
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/slack"));
  expect(screen.container.querySelector(selector)).toBe(guest);
  expect(guest.loadURL).not.toHaveBeenCalled();
  expect(guest.send).not.toHaveBeenCalled();

  await screen.router!.navigate({ to: "/mail" });
  focus.mockReturnValue(false);
  const first = await incomingAlert();
  login = "second";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(first.close).toHaveBeenCalled());
  await act(() => {
    first.dispatchEvent(new Event("click"));
  });
  expect(screen.router?.state.location.pathname).toBe("/mail");
  expect(Alert.sent).toHaveLength(1);
  const oldAccount = await incomingAlert();
  window.dispatchEvent(new StorageEvent("storage", { key: "panther:provider-change:slack" }));
  await vi.waitFor(() => expect(oldAccount.close).toHaveBeenCalled());
  expect(invite()).toBeNull();
  team = "T2";
  ring(true);
  await vi.waitFor(() => expect(invite()).toBeNull());
  expect(Alert.sent).toHaveLength(2);
  team = "T1";
  const current = await incomingAlert();
  current.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/slack"));
  expect(revealWindow).toHaveBeenCalledTimes(2);
  await screen.router!.navigate({ to: "/mail" });
  Alert.permission = "denied";
  ring(false);
  ring(true);
  await expect.element(action).toBeVisible();
  guest.dispatchEvent(new Event("did-navigate"));
  await expect.element(action).not.toBeInTheDocument();
  expect(Alert.sent).toHaveLength(3);

  Alert.permission = "granted";
  const returning = await incomingAlert();
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await expect.element(action).toBeVisible();
  expect(returning.close).toHaveBeenCalledOnce();
  slot.present(rect, true);
  await expect.element(action).not.toBeInTheDocument();
  slot.present(rect, false);

  await screen.rerender(
    surface("tc-app", "/slack?c=C2&at=p1712345678000100&parent=p1712345677000000"),
  );
  await vi.waitFor(() => expect(navigated).toHaveBeenCalledWith("/slack"));
  expect(guest.loadURL).toHaveBeenCalledWith(
    "https://app.slack.com/client/T1/C2/1712345678.000100?thread_ts=1712345677.000000&cid=C2",
  );
  expect(guest.loadURL).toHaveBeenCalledTimes(1);
  expect(await preloaded.promise).toEqual([
    "slack:C2:1712345678.000100",
    "slack:C2:1712345677.000000",
  ]);
  // Switching projects replaces the panel subtree, while Slack owns its own navigation and draft.
  await screen.rerender(surface("subpar"));
  await screen.rerender(surface("tc-app"));
  expect(screen.container.querySelector(selector)).toBe(guest);
  expect(guest.loadURL).toHaveBeenCalledTimes(1);
  expect(usePantherWebviewStore.getState().ready.slack).toBeDefined();
  await screen.rerender(surface());

  focus.mockReturnValue(false);
  using _timers = fakeTimers();
  const expired = await incomingAlert();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(expired.close).toHaveBeenCalled();
  expect(invite()).toBeNull();
  await act(() => {
    expired.dispatchEvent(new Event("click"));
  });
  expect(screen.router?.state.location.pathname).toBe("/mail");
  const signedOut = await incomingAlert();
  local.removeItem(auth);
  window.dispatchEvent(new StorageEvent("storage", { key: auth }));
  await vi.waitFor(() => expect(signedOut.close).toHaveBeenCalled());
  expect(invite()).toBeNull();
});

it.each(["slack", "calendar"] as const)(
  "recovers %s after desktop guest failures and follows its history",
  async (app) => {
    const local = createMemoryStorage();
    const key = "panther:titlecat-auth";
    local.setItem(key, JSON.stringify({ clientId: "desktop-guest", accessToken: "fixture" }));
    using _storage = stubGlobal("localStorage", local);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    using _fetch = stubGlobal("fetch", async () =>
      Response.json({
        employee: "employee@example.test",
        slack: { connected: false },
        google: { connected: false },
      }),
    );
    let blocked = true;
    const config = async () => {
      if (blocked) throw new Error("Missing session");
      return { partition: "fixture", webPreferences: "", preloadUrl: null };
    };
    getPreviewConfig.mockImplementation(config);
    using _bridge = stubGlobal("desktopBridge", { getSlackWebviewConfig: config });
    using _reset = { [Symbol.dispose]: () => forgetPantherWebview(app) };
    const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("draft"));
    const pane = app === "slack" ? <SlackPage /> : <CalendarPage />;
    const view = (embedded: boolean) => (
      <div style={{ width: 320 }} className="flex h-dvh flex-col">
        <PantherWebviewHost />
        {embedded ? (
          <PantherPanelHostContext
            value={{
              section: app,
              href: `/${app}`,
              surfaceId: "test",
              active: true,
              threadRef: thread,
              composerDraftTarget: thread,
              navigateHref: vi.fn(),
              setTitle: vi.fn(),
              attachToThread: vi.fn(),
            }}
          >
            {pane}
          </PantherPanelHostContext>
        ) : (
          <SidebarProvider>{pane}</SidebarProvider>
        )}
      </div>
    );
    await using screen = await render(view(true), { router: `/${app}` });
    const error = screen.getByRole("alert");
    const back = screen.getByRole("button", { name: "Back", exact: true });
    const forward = screen.getByRole("button", { name: "Forward" });
    const reload = screen.getByRole("button", { name: "Reload" });
    const external = screen.getByRole("link", { name: "Open in browser" });
    await expect.element(error).toBeVisible();
    expect(reload.query()).toBeNull();
    blocked = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect.element(error).not.toBeInTheDocument();
    expect(screen.getByRole("toolbar").query()).toBeNull();
    const selector = `[data-panther-webview-host="${app}"] webview`;
    await vi.waitFor(() => expect(screen.container.querySelector(selector)).not.toBeNull());
    let atLatest = true;
    const guest = Object.assign(screen.container.querySelector(selector)!, {
      canGoBack: () => atLatest,
      canGoForward: () => !atLatest,
      goBack: vi.fn(),
      getURL: () =>
        app === "calendar" ? "https://calendar.google.com/calendar/u/0/r" : "https://app.slack.com",
      send: vi.fn(),
      reload: vi.fn(),
    });
    pantherWebviewReload(app);
    expect(guest.reload).not.toHaveBeenCalled();
    await screen.rerender(view(false));
    await expect.element(back).toBeDisabled();
    await expect.element(external).toHaveAttribute("target", "_blank");
    guest.dispatchEvent(new Event("dom-ready"));
    await expect.element(forward).toBeDisabled();
    await userEvent.click(back);
    atLatest = false;
    guest.dispatchEvent(Object.assign(new Event("did-navigate-in-page"), { isMainFrame: true }));
    await expect.element(back).toBeDisabled();
    await expect.element(forward).toBeEnabled();
    await userEvent.click(reload);
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(forward).toHaveFocus();
    expect(guest.goBack).toHaveBeenCalledOnce();
    expect(guest.reload).toHaveBeenCalledOnce();
    await userEvent.keyboard("{ControlOrMeta>}r{/ControlOrMeta}");
    expect(guest.reload).toHaveBeenCalledTimes(2);
    const failed = (isMainFrame: boolean, errorCode: number) =>
      guest.dispatchEvent(Object.assign(new Event("did-fail-load"), { isMainFrame, errorCode }));
    failed(false, -105);
    failed(true, -3);
    expect(guest.isConnected).toBe(true);
    failed(true, -105);
    await expect.element(error).toBeVisible();
    expect(guest.isConnected).toBe(false);
    using _timers = fakeTimers();
    await act(() => (reload.element() as HTMLButtonElement).click());
    expect(screen.container.querySelector(selector)).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await expect.element(error).toBeVisible();
    await expect.element(reload).toBeEnabled();
    await expect.element(external).toBeVisible();
  },
);

it("connects Slack in the panel, confirms only attached replies and cancels work on account change", async () => {
  const consent = `https://slack.com/oauth/v2/authorize?${new URLSearchParams({
    client_id: "fixture",
    redirect_uri: "https://app.titlecat.com/session-archive/plugin/connections/slack/callback",
    state: "one-time-state",
    user_scope: "chat:write",
  })}`;
  const local = createMemoryStorage();
  const auth = "panther:titlecat-auth";
  local.setItem(auth, JSON.stringify({ clientId: "fixture", accessToken: "fixture" }));
  using _storage = stubGlobal("localStorage", local);
  window.dispatchEvent(new StorageEvent("storage", { key: auth }));
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("draft"));
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  using toast = vi.spyOn(toastManager, "add");
  const root = { ts: "1712345678.000100", user: "U1", text: "Question " + "input ".repeat(12_000) };
  const reply = { ts: "1712345679.000200", thread_ts: root.ts, user: "U1", text: "Selected reply" };
  const page = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  let granted = false;
  let reads = 0;
  using _fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/connections/connect")) {
      expect(JSON.parse(String(init.body))).toEqual({ provider: "slack" });
      return Response.json({ url: consent });
    }
    if (url.pathname.endsWith("/connections"))
      return Response.json({
        employee: "employee@example.test",
        google: { connected: false },
        slack: { connected: granted },
      });
    const request = JSON.parse(String(init.body)) as { path: string };
    switch (request.path) {
      case "auth.test":
        return Response.json({
          user_id: "U1",
          user: "ana",
          team_id: "T1",
          team: "Work",
          url: "https://work.slack.com/",
        });
      case "users.list":
        return Response.json({ members: [{ id: "U1", name: "Ana" }] });
      case "users.conversations":
        return Response.json({ channels: [{ id: "C1", name: "orders" }] });
      case "chat.getPermalink":
        return Response.json({ permalink: "https://work.slack.com/archives/C1/test" });
      case "conversations.replies": {
        reads += 1;
        if (reads === 2) {
          started.resolve();
          return page.promise;
        }
        return Response.json({ messages: reads === 1 ? [root, reply] : [root] });
      }
      default:
        throw new Error("Unexpected request");
    }
  });
  const panel = () => (
    <div style={{ width: 320 }} className="flex h-dvh flex-col">
      <PantherPanelHostContext
        value={{
          section: "slack",
          href: "/slack",
          surfaceId: "test",
          active: true,
          threadRef: thread,
          composerDraftTarget: thread,
          navigateHref: vi.fn(),
          setTitle: vi.fn(),
          attachToThread: attach,
        }}
      >
        <SlackPage />
      </PantherPanelHostContext>
    </div>
  );
  await using screen = await render(panel());
  const connect = screen.getByRole("button", { name: "Connect Slack" });
  expect(connect.query()).toBeNull();
  expect(screen.getByRole("button", { name: "Reload" }).query()).toBeNull();
  expect(screen.getByRole("link", { name: "Open in browser" }).query()).toBeNull();
  expect(screen.getByRole("link", { name: "Open Slack" }).element().getAttribute("target")).toBe(
    "_blank",
  );
  const getWebAppSignInStatus = async () => ({ google: false, slack: true });
  const connectSlack = vi.fn(getWebAppSignInStatus);
  const openExternal = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", {
    getSlackWebviewConfig: vi.fn(),
    getWebAppSignInStatus,
    signInWebApp: vi.fn(),
    connectSlack,
    openExternal,
  });
  await screen.rerender(panel());
  await expect.element(connect).toBeVisible();
  await userEvent.click(connect);
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(consent));
  openExternal.mockClear();
  granted = true;
  window.dispatchEvent(new Event("focus"));
  await expect.element(connect).not.toBeInTheDocument();
  await vi.waitFor(() => expect(readSlackDirectory()?.identity.team_id).toBe("T1"));
  let team = "T1";
  const guest = Object.assign(document.createElement("webview"), {
    getURL: () => `https://app.slack.com/client/${team}/C1`,
  });
  attachPantherWebviewElement("slack", guest as PantherWebviewElement);
  const showReply = () => {
    handleSlackWebviewIpcMessage("panther:slack-context", { teamId: team, channelId: "C1" });
    handleSlackWebviewIpcMessage("panther:slack-visible", {
      teamId: team,
      channelId: "C1",
      keys: [`slack:C1:${reply.ts}`],
    });
  };
  showReply();
  const add = () =>
    handleSlackWebviewIpcMessage("panther:slack-ask", {
      channelId: "C1",
      ts: reply.ts,
      threadTs: root.ts,
    });
  add();
  add();
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  const item = attach.mock.calls[0]![0].objects[0]!;
  expect(item).toMatchObject({
    complete: true,
    id: `slack:C1:${reply.ts}`,
    body: expect.stringContaining("Selected reply"),
  });
  const plan = planWorkItemFiles([workObjectRecord(item)], "");
  expect(plan?.records[0]).toMatchObject({ payload: { archive: "[private]" } });
  expect(plan?.files).toHaveLength(1);
  const file = await plan!.files[0]!.file!.text();
  expect(file).toContain(root.text);
  expect(file.endsWith(reply.text)).toBe(true);
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ type: "success", title: expect.stringContaining("1 reply") }),
  );
  expect(reads).toBe(1);

  add();
  await started.promise;
  window.dispatchEvent(new StorageEvent("storage", { key: "panther:provider-change:slack" }));
  page.resolve(Response.json({ messages: [root, reply] }));
  await vi.waitFor(() => expect(readSlackDirectory()?.identity.team_id).toBe("T1"));
  add();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        description: expect.stringContaining("no longer available"),
      }),
    ),
  );
  expect(reads).toBe(3);
  expect(attach).toHaveBeenCalledTimes(1);
  team = "T2";
  showReply();
  await userEvent.click(screen.getByRole("button", { name: "Connect Slack", exact: true }));
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(consent));
  await expect.element(screen.getByText(/Open your connected Slack workspace/)).toBeVisible();
  expect(connectSlack).not.toHaveBeenCalled();
  add();
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "info",
        title: expect.stringContaining("Open your connected Slack workspace"),
      }),
    ),
  );
  expect(attach).toHaveBeenCalledTimes(1);
  forgetPantherWebview("slack");
  local.removeItem(auth);
  window.dispatchEvent(new StorageEvent("storage", { key: auth }));
  await expect.element(screen.getByRole("link", { name: "Open Slack" })).not.toBeInTheDocument();
});
