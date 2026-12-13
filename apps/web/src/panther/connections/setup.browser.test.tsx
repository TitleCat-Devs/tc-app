import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../test/render";
import {
  startMainAppLocationTracking,
  useCloseAppModal,
} from "../../components/sidebar/mainAppLocation";
import { Button } from "../../components/ui/button";
import { createMemoryStorage } from "../../lib/storage";
import { installChatRouteCommands } from "../../shortcuts/chatRouteCommands";
import { readProjects } from "../../state/entities";
import { readTitlecatProject } from "../project/titlecatProject";
import { usePantherWebviewStore } from "../webview/pantherWebviewStore";
import { AccountsSettings } from "./AccountsSettings";
import { PantherSetup } from "./PantherSetup";
import { AccountRows } from "./AccountRows";
import { completeSetup, setupNeeded } from "./setupState";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("returns Home after revisiting setup and uses the default folder after clearing a project", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const scratch = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [
      { id: scratch, title: "scratch" },
      ...Array.from({ length: 8 }, (_, index) => ({
        id: ProjectId.make(`project-${index}`),
        title: `Library ${index}`,
      })),
    ],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratch }),
  );
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  expect(setupNeeded()).toBe(true);
  await userEvent.click(page.getByRole("button", { name: "Skip for now" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  expect(setupNeeded()).toBe(false);
  await router.navigate({ to: "/settings/accounts" });
  await userEvent.click(page.getByRole("link", { name: "Reopen setup" }));
  await userEvent.click(page.getByRole("button", { name: "Choose a project" }));
  await expect.element(page.getByLabelText("Find a project")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByLabelText("Find a project")).not.toBeInTheDocument();
  expect(router.state.location.href).toBe("/setup#accounts");
  await userEvent.click(page.getByRole("button", { name: "Choose a project" }));
  await userEvent.fill(page.getByLabelText("Find a project"), "/workspace/render");
  await userEvent.click(page.getByRole("menuitem", { name: /render/ }));
  expect(readTitlecatProject().ref).toEqual({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
  });
  await userEvent.click(page.getByRole("button", { name: "Back to Accounts" }));
  await userEvent.click(page.getByRole("button", { name: "Use default folder" }));
  expect(readTitlecatProject().ref).toBeNull();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  await userEvent.click(page.getByRole("button", { name: "Start a thread" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toMatch(/^\/draft\//));
  const draftId = DraftId.make(router.state.location.pathname.slice("/draft/".length));
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(scratch);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-draft-project-trigger]")?.textContent).toBe("General"),
  );
  using _restricted = installFakeEnvironment([], { providers: [] });
  await router.navigate({ to: "/setup" });
  await expect.element(page.getByText(/Choose a project to start agent threads/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
});

it("opens a local draft without company sign-in or an existing checkout", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  using _environment = installFakeEnvironment([], { scratchWorkspaceRoot: "/workspace/render" });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: PROJECT_ID }),
  );
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("button", { name: "Review agents" })).toBeVisible();
  expect(page.getByText("TitleCat tools for agents").query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByRole("button", { name: "Start a thread" }));
  await vi.waitFor(() =>
    expect(document.querySelector("[data-draft-project-trigger]")?.textContent).toBe("General"),
  );
  expect(setupNeeded()).toBe(false);
  expect(readTitlecatProject().ref).toBeNull();
  expect(readProjects().filter((project) => !project.isScratch)).toEqual([]);
  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await expect.element(page.getByText("Ask a question or describe a task")).toBeVisible();
  expect(page.getByRole("button", { name: "Toggle terminal drawer" }).query()).toBeNull();
  expect(document.body.innerText).not.toContain("No project");
});

function newThreadButton() {
  return page.getByRole("button", { name: "New thread", exact: true });
}

it("starts from Home in General, reveals the composer from a maximized panel and offers project choices in split view", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const scratch = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [
      { id: scratch, title: "scratch" },
      { id: ProjectId.make("project-second"), title: "Second" },
    ],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratch }),
  );
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  using _commands = { [Symbol.dispose]: installChatRouteCommands(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Skip for now" }));
  const create = newThreadButton();
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  await userEvent.click(create);
  const project = () => document.querySelector("[data-draft-project-trigger]")?.textContent;
  await vi.waitFor(() => expect(project()).toBe("General"));
  await userEvent.click(page.getByRole("button", { name: "Maximize panel" }));
  await expect.element(page.getByRole("button", { name: "Restore panel size" })).toBeVisible();
  await userEvent.click(create);
  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Maximize panel" })).toBeVisible();
  await userEvent.click(create);
  await userEvent.click(page.getByRole("option", { name: /render/ }));
  await vi.waitFor(() => expect(project()).toMatch(/render/));
});

it("starts a new thread in the active checkout when no default folder is available", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  completeSetup();
  const thread = threadWithHistory("delivery", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  using _commands = { [Symbol.dispose]: installChatRouteCommands(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("delivery: question 0")).toBeVisible();
  await userEvent.click(newThreadButton());
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toMatch(/^\/draft\//));
  const draftId = DraftId.make(router.state.location.pathname.slice("/draft/".length));
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
  });
});

it("offers separate agent access after workspace sign-in without opening agent setup or granting access", async () => {
  const key = "panther:titlecat-auth";
  const local = createMemoryStorage();
  using _storage = stubGlobal("localStorage", local);
  using _environment = installFakeEnvironment([], { scratchWorkspaceRoot: "/workspace/render" });
  const update = vi.fn(() => Effect.die("Unexpected settings change"));
  const signIn = vi.fn(() => Effect.die("Unexpected sign-in"));
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, update);
  using _signIn = answerRpc(WS_METHODS.mcpGatewaySignInStart, signIn);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const review = page.getByRole("button", { name: "Review agents" });
  await expect.element(review).toBeVisible();
  const accounts = async () =>
    Response.json({
      employee: "employee@example.test",
      google: { connected: false },
      slack: { connected: false },
    });
  using _fetch = stubGlobal("fetch", accounts);
  local.setItem(key, JSON.stringify({ clientId: "test", accessToken: "test" }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  await expect.element(page.getByText("Signed in as employee@example.test")).toBeVisible();
  await expect.element(page.getByText(/Sign in separately to let agents/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Enable tools" })).toBeEnabled();
  expect(review.element().getAttribute("aria-expanded")).toBe("false");
  using _withoutAgent = installFakeEnvironment([], { providers: [] });
  using _replacedFetch = stubGlobal("fetch", accounts);
  await expect.element(page.getByRole("button", { name: "Set up an agent" })).toBeVisible();
  expect(page.getByText("TitleCat tools for agents").query()).toBeNull();
  await expect.element(page.getByRole("button", { name: "Open Panther" })).toBeEnabled();
  local.removeItem(key);
  window.dispatchEvent(new StorageEvent("storage", { key }));
  await expect.element(page.getByRole("button", { name: "Sign in with TitleCat" })).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  expect(signIn).not.toHaveBeenCalled();
});

function CloseSettings() {
  const close = useCloseAppModal();
  return <Button onClick={() => void close()}>Close settings</Button>;
}

it("returns to the original thread when closing Accounts after revisiting setup", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const thread = "/environment-one/thread-one";
  await using screen = await render(<AccountsSettings />, { router: thread });
  const router = screen.router!;
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  await router.navigate({ href: "/settings/accounts" });
  await userEvent.click(screen.getByRole("link", { name: "Reopen setup" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.href).toBe("/setup#accounts"));
  await router.navigate({ href: "/titlecat-callback?code=consumed" });
  await vi.waitFor(() =>
    expect(router.state.resolvedLocation?.pathname).toBe("/titlecat-callback"),
  );
  await router.navigate({ href: "/setup#accounts", replace: true });
  await screen.rerender(<PantherSetup />);
  await expect.element(screen.getByRole("button", { name: "Back to Accounts" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(router.state.resolvedLocation?.pathname).toBe("/settings/accounts"),
  );
  await screen.rerender(<CloseSettings />);
  await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe(thread));
});

it("reuses existing grants, waits for browser consent and refreshes once on return", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  let granted = false;
  const calls: string[] = [];
  using _fetch = stubGlobal("fetch", async (url: string) => {
    const endpoint = new URL(url).pathname;
    calls.push(endpoint);
    if (endpoint.endsWith("/connections/connect")) {
      return Response.json({ url: "https://example.test/authorize" });
    }
    return Response.json({
      employee: "employee@example.test",
      google: { connected: true, email: "work@example.test" },
      slack: { connected: granted, email: "team@example.test" },
    });
  });
  const popup = { opener: window, location: { replace: vi.fn() } };
  using _open = stubGlobal("open", () => popup);
  await using screen = await render(<PantherSetup />, { router: "/setup" });
  await expect.element(screen.getByText("Connected as work@example.test")).toBeVisible();
  expect(screen.getByRole("button", { name: "Connect Google" }).query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Connect Slack" }));
  await expect.element(screen.getByRole("button", { name: "Check again" })).toBeVisible();
  expect(popup.opener).toBeNull();
  expect(popup.location.replace).toHaveBeenCalledWith("https://example.test/authorize");
  granted = true;
  calls.length = 0;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await expect.element(screen.getByText("Connected as team@example.test")).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Connect Slack" }).query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Open Panther" }));
  await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/home"));
});

function slackFixture() {
  const local = createMemoryStorage();
  const key = "panther:titlecat-auth";
  const storage = stubGlobal("localStorage", local);
  const employee = (clientId: string) => {
    local.setItem(key, JSON.stringify({ clientId, accessToken: "fixture" }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  employee("first");
  const connection = { connected: false, unavailable: false, missingScopes: [] as string[] };
  const links: string[] = [];
  const checks = vi.fn(() =>
    Response.json({
      employee: "employee@example.test",
      google: { connected: false },
      slack: connection,
    }),
  );
  const fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/connections/connect")) {
      expect(JSON.parse(String(init.body))).toEqual({ provider: "slack" });
      const link = `https://example.test/authorize/${links.length}`;
      links.push(link);
      return Response.json({ url: link });
    }
    return checks();
  });
  return {
    employee,
    connection,
    links,
    checks,
    [Symbol.dispose]() {
      local.removeItem(key);
      window.dispatchEvent(new StorageEvent("storage", { key }));
      fetch[Symbol.dispose]();
      storage[Symbol.dispose]();
    },
  };
}

it("checks Slack approval separately from local sign-in and retries missing permissions in the same profile", async () => {
  using fixture = slackFixture();
  const status = { google: true, slack: false };
  const connectSlack = vi.fn(async () => {
    status.slack = true;
    return { ...status };
  });
  const signInWebApp = vi.fn();
  const openExternal = vi.fn();
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus: async () => ({ ...status }),
    connectSlack,
    signInWebApp,
    openExternal,
  });
  await using screen = await render(<AccountRows mode="setup" />);
  const connect = screen.getByRole("button", { name: "Connect Slack", exact: true });
  await userEvent.click(connect);
  await expect.element(screen.getByText(/Approve access for Panther/)).toBeVisible();
  expect(fixture.checks).toHaveBeenCalledTimes(2);
  fixture.connection.connected = true;
  fixture.connection.missingScopes.push("chat:write");
  await userEvent.click(connect);
  await expect.element(screen.getByText(/additional Slack permissions/)).toBeVisible();
  fixture.connection.missingScopes.length = 0;
  fixture.connection.unavailable = true;
  await userEvent.click(connect);
  await expect.element(screen.getByText(/Couldn't check Slack access/)).toBeVisible();
  expect(screen.getByText("Connected · Signed in on this device").query()).toBeNull();
  fixture.connection.unavailable = false;
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  await expect.element(screen.getByText("Connected · Signed in on this device")).toBeVisible();
  await expect.element(connect).not.toBeInTheDocument();
  await screen.rerender(<AccountRows mode="settings" />);
  await expect.element(screen.getByRole("button", { name: "Disconnect Slack" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Slack app" }).query()).toBeNull();
  expect(connectSlack.mock.calls).toEqual(fixture.links.map((link) => [link]));
  expect(fixture.links).toHaveLength(3);
  expect(signInWebApp).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
});

it("cancels pending Slack approval and discards its result after an employee change", async () => {
  using fixture = slackFixture();
  const pending = Promise.withResolvers<{ google: boolean; slack: boolean }>();
  const cancelSlackConnect = vi.fn(async () => pending.resolve({ google: true, slack: true }));
  const connectSlack = vi.fn(() => pending.promise);
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus: async () => ({ google: true, slack: false }),
    signInWebApp: vi.fn(),
    connectSlack,
    cancelSlackConnect,
  });
  await using screen = await render(<AccountRows mode="setup" />);
  const connect = screen.getByRole("button", { name: "Connect Slack", exact: true });
  await userEvent.click(connect);
  await vi.waitFor(() => expect(connectSlack).toHaveBeenCalledOnce());
  fixture.employee("second");
  await expect.element(connect).toBeEnabled();
  expect(cancelSlackConnect).toHaveBeenCalledOnce();
  expect(fixture.checks).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/Signed in on this device/).query()).toBeNull();
});

it("offers browser consent explicitly when embedded Slack approval fails", async () => {
  using fixture = slackFixture();
  const openExternal = vi.fn(async () => true);
  const signInWebApp = vi.fn(async () => ({ google: true, slack: true }));
  const connectSlack = vi.fn().mockRejectedValue(new Error("interrupted"));
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus: async () => ({ google: true, slack: false }),
    signInWebApp,
    connectSlack,
    openExternal,
  });
  await using screen = await render(<AccountRows mode="setup" />);
  await userEvent.click(screen.getByRole("button", { name: "Connect Slack", exact: true }));
  const browser = screen.getByRole("button", { name: "Approve Slack access in browser" });
  await expect.element(browser).toBeEnabled();
  expect(fixture.checks).toHaveBeenCalledTimes(2);
  expect(openExternal).not.toHaveBeenCalled();
  await userEvent.click(browser);
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(fixture.links[1]));
  fixture.connection.connected = true;
  window.dispatchEvent(new Event("focus"));
  await userEvent.click(screen.getByRole("button", { name: "Sign in to Slack" }));
  await expect.element(screen.getByText("Connected · Signed in on this device")).toBeVisible();
  expect(signInWebApp).toHaveBeenCalledWith("slack");
  expect(connectSlack).toHaveBeenCalledOnce();
  expect(fixture.links).toHaveLength(2);
});

it("uses the browser on older desktops, then finishes local sign-in without reauthorizing or importing", async () => {
  using fixture = slackFixture();
  const openExternal = vi.fn(async () => true);
  const status = { google: true, slack: false };
  const signInWebApp = vi.fn(async () => ({ ...status, slack: true }));
  const importWebAppCookies = vi.fn();
  const listBrowserImportSources = vi.fn();
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus: async () => status,
    signInWebApp,
    openExternal,
    importWebAppCookies,
    preview: { listBrowserImportSources },
  });
  await using screen = await render(<AccountRows mode="setup" />);
  await expect.element(screen.getByText(/browser login for Slack/)).toBeVisible();
  expect(screen.getByRole("button", { name: /Sign in to Google/ }).query()).toBeNull();
  expect(signInWebApp).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Connect Slack" }));
  await expect.element(screen.getByRole("button", { name: "Check again" })).toBeVisible();
  expect(openExternal).toHaveBeenCalledWith(fixture.links[0]);
  fixture.connection.connected = true;
  window.dispatchEvent(new Event("focus"));
  await expect.element(screen.getByRole("button", { name: "Sign in to Slack" })).toBeVisible();
  await screen.rerender(<AccountRows mode="settings" />);
  await userEvent.click(screen.getByRole("button", { name: "Sign in to Slack" }));
  await expect.element(screen.getByText("Connected · Signed in on this device")).toBeVisible();
  expect(fixture.links).toHaveLength(1);
  expect(signInWebApp.mock.calls).toEqual([["slack"]]);
  await screen.rerender(<AccountRows mode="setup" />);
  expect(screen.getByRole("button", { name: "Import from browser" }).query()).toBeNull();
  expect(listBrowserImportSources).not.toHaveBeenCalled();
  expect(importWebAppCookies).not.toHaveBeenCalled();
});

it("releases the previous employee’s Slack view without signing out the next employee", async () => {
  const key = "panther:titlecat-auth";
  const local = createMemoryStorage();
  const secondSession = JSON.stringify({ clientId: "second", accessToken: "test" });
  using _storage = stubGlobal("localStorage", local);
  using _environment = installFakeEnvironment([], { scratchWorkspaceRoot: "/workspace/scratch" });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Skip for now" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  const apps = usePantherWebviewStore.getState();
  using _restore = { [Symbol.dispose]: () => usePantherWebviewStore.setState(apps, true) };
  apps.activate("calendar");
  apps.activate("slack", "https://app.slack.com/client/T1/C2");
  apps.setSlackContext({ teamId: "T1", channelId: "C2" });
  apps.setSlackVisibleKeys(["slack:C2:1"]);
  const browser = vi.fn();
  using _open = stubGlobal("open", browser);
  const connectionWrites: string[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL | string, options?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.includes("/api/connections") && options?.method && options.method !== "GET") {
      connectionWrites.push(path);
    }
    return Response.json({
      employee: "second@example.test",
      google: { connected: true, email: "work@example.test" },
      slack: { connected: true, email: "team@example.test" },
    });
  });
  let slack = true;
  const signOutWebApp = vi.fn(async () => {
    slack = false;
    return true;
  });
  const importWebAppCookies = vi.fn();
  using _bridge = stubGlobal("desktopBridge", {
    getClientSettings: async () => ({}),
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    onMenuAction: () => () => {},
    getWebAppSignInStatus: async () => ({
      slack,
      google: true,
      loginIds: { slack: slack ? "local-slack" : null, google: "local-google" },
    }),
    signInWebApp: vi.fn(),
    signOutWebApp,
    importWebAppCookies,
  });
  await router.navigate({ to: "/settings/accounts" });
  const button = page.getByRole("button", { name: "Sign out of Slack app on this device" });
  await userEvent.click(button);
  await expect.element(page.getByText(/ends any huddles/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  await expect.element(button).toBeEnabled();
  expect(signOutWebApp).not.toHaveBeenCalled();
  expect(usePantherWebviewStore.getState().slackContext).toEqual({ teamId: "T1", channelId: "C2" });
  await userEvent.click(button);
  local.setItem(key, secondSession);
  window.dispatchEvent(new StorageEvent("storage", { key }));
  const switched = usePantherWebviewStore.getState();
  expect(switched.activated).toEqual({ calendar: {} });
  expect(switched.slackContext).toEqual({ teamId: null, channelId: null });
  expect(switched.slackVisibleKeys).toEqual([]);
  switched.activate("slack", "https://app.slack.com/client/T2/C8");
  switched.setSlackContext({ teamId: "T2", channelId: "C8" });
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  await expect.element(button).toBeEnabled();
  expect(signOutWebApp).not.toHaveBeenCalled();
  expect(usePantherWebviewStore.getState().slackContext).toEqual({ teamId: "T2", channelId: "C8" });
  await userEvent.click(button);
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  await expect.element(page.getByRole("button", { name: "Sign in to Slack" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Sign in to Google again" })).toBeVisible();
  expect(signOutWebApp.mock.calls).toEqual([[{ app: "slack", loginId: "local-slack" }]]);
  const state = usePantherWebviewStore.getState();
  expect(state.activated).toEqual({ calendar: {} });
  expect(state.slackContext).toEqual({ teamId: null, channelId: null });
  expect(state.slackVisibleKeys).toEqual([]);
  expect(local.getItem(key)).toBe(secondSession);
  await expect
    .element(page.getByText(/Connected as team@example.test. Sign in on this device/))
    .toBeVisible();
  expect(connectionWrites).toEqual([]);
  expect(browser).not.toHaveBeenCalled();
  expect(importWebAppCookies).not.toHaveBeenCalled();
});
