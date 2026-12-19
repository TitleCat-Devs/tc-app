import { createMemoryHistory } from "@tanstack/react-router";
import {
  type PreviewOpenInput,
  type WorkBrowserBridge,
  type WorkBrowserState,
  type PreviewSessionSnapshot,
  type PantherChromeExtensionState,
  type VcsStatusStreamEvent,
  ProjectId,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { resetPreviewStateForTests } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../../test/render";
import {
  startMainAppLocationTracking,
  useCloseAppModal,
} from "../../components/sidebar/mainAppLocation";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { onNavigationBlocked } from "../../lib/navigationBlockers";
import { createMemoryStorage } from "../../lib/storage";
import { installChatRouteCommands } from "../../shortcuts/chatRouteCommands";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { chromeTabThreadKey, isChromeTabThread } from "../chrome-extension/runtime";
import {
  clearPantherDraftContexts,
  readPantherDraftContextRecords,
} from "../panel/pantherComposerContextStore";
import { workspaceBrowserRef } from "../panel/workspaceBrowser";
import { WorkBrowserPage } from "../work-browser/WorkBrowserPage";
import { readTitlecatProject } from "../project/titlecatProject";
import {
  usePantherWebviewStore,
  attachPantherWebviewElement,
  notifyPantherWebviewDomReady,
  pantherWebviewLoadUrl,
  type PantherWebviewElement,
} from "../webview/pantherWebviewStore";
import { AccountsSettings } from "./AccountsSettings";
import { PantherSetup } from "./PantherSetup";
import { AccountRows } from "./AccountRows";
import { reloadConnections } from "./connections";
import { useDesktopLogins } from "./slackSignIn";
import { TITLECAT_MCP_URL } from "./titlecatMcp";
import { completeSetup, setupNeeded } from "./setupState";

const chromeSidePanel = vi.hoisted(() =>
  vi.fn<typeof import("../chrome-extension/runtime").chromeSidePanel>().mockReturnValue(null),
);
vi.mock(import("../chrome-extension/runtime"), async (load) => ({
  ...(await load()),
  chromeSidePanel,
  isChromeSidePanel: () => chromeSidePanel() !== null,
}));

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
  await page.viewport(1440, 900);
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
  completeSetup();
  const router = getRouter(createMemoryHistory({ initialEntries: ["/home"] }));
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  using _commands = { [Symbol.dispose]: installChatRouteCommands(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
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
  await userEvent.click(newThreadButton());
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toMatch(/^\/draft\//));
  const draftId = DraftId.make(router.state.location.pathname.slice("/draft/".length));
  expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(scratch);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-draft-project-trigger]")?.textContent).toBe("General"),
  );
  using _restricted = installFakeEnvironment([], { providers: [] });
  await router.navigate({ to: "/setup" });
  await expect.element(page.getByText(/Choose a project to start agent threads/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Open Panther" })).toBeDisabled();
});

it("keeps required setup pending across Escape, settings and a return from Voice", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  using _environment = installFakeEnvironment([], { scratchWorkspaceRoot: "/workspace/render" });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("button", { name: "Review agents" })).toBeVisible();
  const open = page.getByRole("button", { name: "Open Panther" });
  await expect.element(open).toBeDisabled();
  expect(page.getByRole("button", { name: "Skip for now" }).query()).toBeNull();
  for (const app of ["TitleCat tools for agents", "Google", "Slack"]) {
    await expect.element(page.getByText(app, { exact: true })).toBeVisible();
  }
  await userEvent.keyboard("{Escape}");
  expect(router.state.location.pathname).toBe("/setup");
  expect(setupNeeded()).toBe(true);
  const blocked = Promise.withResolvers<void>();
  using _blocked = {
    [Symbol.dispose]: onNavigationBlocked(router.history, () => blocked.resolve()),
  };
  void router.navigate({ to: "/home" });
  await blocked.promise;
  expect(router.state.location.pathname).toBe("/setup");
  expect(setupNeeded()).toBe(true);
  {
    const prepare = vi.fn();
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getPreferredSystemLanguages: () => ["en-US"],
      appleSpeech: { supportedLocales: async () => ["en-US"], prepare },
    });
    chooseAudioDestination({ kind: "device" });
    window.dispatchEvent(new Event("focus"));
    await expect.element(page.getByText("Apple Speech · en-US")).toBeVisible();
    expect(prepare).not.toHaveBeenCalled();
  }
  await userEvent.click(page.getByRole("link", { name: "Voice settings" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/settings/voice"));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "Transcribe with" }));
  await userEvent.click(page.getByRole("option", { name: "Off", exact: true }));
  await userEvent.click(
    page
      .getByRole("dialog", { name: "Settings" })
      .getByRole("button", { name: "Close", exact: true }),
  );
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/setup"));
  await expect.element(page.getByText("Off", { exact: true })).toBeVisible();
  await expect.element(open).toBeDisabled();
  expect(setupNeeded()).toBe(true);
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
  completeSetup();
  const router = getRouter(createMemoryHistory({ initialEntries: ["/home"] }));
  using _commands = { [Symbol.dispose]: installChatRouteCommands(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const create = newThreadButton();
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  const rail = (label: string) =>
    document.querySelector<HTMLButtonElement>(`[data-panther-rail] button[aria-label="${label}"]`)!;
  const tab = (section: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-panther-tab="${section}"] button[aria-pressed]`,
    )!;
  const checkTabs = () => {
    expect(document.querySelectorAll("[data-right-panel-tabbar]")).toHaveLength(1);
    expect(
      Array.from(document.querySelectorAll("[data-panther-tab]"), (node) =>
        node.getAttribute("data-panther-tab"),
      ),
    ).toEqual(["home", "crm", "slack"]);
  };
  await userEvent.click(page.getByRole("button", { name: "Filter Needs you" }));
  const filter = page.getByRole("searchbox", { name: "Filter this page" });
  await userEvent.fill(filter, "county");
  // Give the empty fixture the scroll range of a long queue.
  const queue = document.querySelector<HTMLElement>(
    '[data-panther-panel-tab="panther:home"] .overflow-y-auto',
  )!;
  (queue.firstElementChild as HTMLElement).style.minHeight = "1800px";
  queue.scrollTop = 173;
  expect(queue.scrollTop).toBe(173);
  await userEvent.click(rail("CRM"));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/crm"));
  await userEvent.click(rail("Slack"));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/slack"));
  checkTabs();
  const plus = page.getByRole("button", { name: "Add panel surface" });
  await userEvent.click(plus);
  await expect.element(page.getByRole("menuitem", { name: "Persistent browser" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Slack" }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  const modifier = navigator.platform.includes("Mac") ? "Meta" : "Control";
  await userEvent.keyboard(`{${modifier}>}{Shift>}{ArrowLeft}{/Shift}{/${modifier}}`);
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/crm"));
  await userEvent.keyboard(`{${modifier}>}{Shift>}{ArrowRight}{/Shift}{/${modifier}}`);
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/slack"));
  await userEvent.click(create);
  const project = () => document.querySelector("[data-draft-project-trigger]")?.textContent;
  await vi.waitFor(() => expect(project()).toBe("General"));
  checkTabs();
  expect(queue.scrollTop).toBe(173);
  const draft = router.state.location.href;
  expect(tab("slack")).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(plus);
  await expect.element(page.getByRole("menuitem", { name: /^Browser/ })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Persistent browser" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByRole("button", { name: "Close thread", exact: true }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/slack"));
  await userEvent.click(tab("home"));
  await expect.element(filter).toHaveValue("county");
  expect(queue.isConnected).toBe(true);
  expect(queue.scrollTop).toBe(173);
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  expect(page.getByTestId("composer-editor").query()).toBeNull();
  checkTabs();
  await userEvent.click(page.getByRole("button", { name: "Close Slack", exact: true }));
  await userEvent.click(plus);
  await expect.element(page.getByRole("menuitem", { name: "Slack" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard(`{${modifier}>}{Shift>}t{/Shift}{/${modifier}}`);
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/slack"));
  checkTabs();
  await userEvent.click(tab("home"));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  await router.navigate({ href: draft });
  await vi.waitFor(() => expect(project()).toBe("General"));
  await expect.element(filter).toHaveValue("county");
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

it("opens TitleCat from the rail in one persistent browser, even with no agent browser", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  using _environment = installFakeEnvironment([], {
    serverBrowser: false,
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  const initial = useRightPanelStore.getState();
  using _reset = {
    [Symbol.dispose]() {
      useRightPanelStore.setState(initial);
    },
  };
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  completeSetup();
  const router = getRouter(createMemoryHistory({ initialEntries: ["/home"] }));
  await router.load();
  using browser = localBrowserFixture();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Add panel surface" }));
  expect(page.getByRole("menuitem", { name: "Work browser" }).query()).toBeNull();
  expect(page.getByRole("menuitem", { name: "TitleCat", exact: true }).query()).toBeNull();
  const menuItem = page.getByRole("menuitem", { name: /^Persistent browser/ });
  await expect.element(menuItem).toBeEnabled();
  await userEvent.click(menuItem);
  await expect.element(page.getByRole("button", { name: "New browser tab" })).toBeVisible();
  const address = page.getByRole("textbox", { name: "Persistent browser address" });
  await userEvent.click(address);
  const modifier = navigator.platform.includes("Mac") ? "Meta" : "Control";
  await userEvent.keyboard(`{${modifier}>}t{/${modifier}}`);
  expect(browser.send).toHaveBeenCalledWith(expect.any(String), { type: "new" });
  await userEvent.keyboard(`{${modifier}>}w{/${modifier}}`);
  expect(browser.send).toHaveBeenCalledWith(expect.any(String), { type: "close", tab: 1 });
  await userEvent.click(page.getByRole("button", { name: "Open Webshare extension" }));
  expect(browser.send).toHaveBeenCalledWith(expect.any(String), {
    type: "extension",
    name: "Webshare",
  });
  const rail = page.getByRole("button", { name: "TitleCat", exact: true });
  await userEvent.click(rail);
  await expect
    .element(page.getByRole("button", { name: /Inspect Title commitment #123/ }))
    .toBeVisible();
  await expect.element(rail).toHaveAttribute("aria-current", "page");
  await userEvent.click(page.getByRole("button", { name: "Home", exact: true }).first());
  await userEvent.click(rail);
  await vi.waitFor(() => {
    expect(browser.send.mock.calls.filter(([, a]) => a.type === "titlecat")).toHaveLength(2);
    expect(router.state.resolvedLocation?.href).toBe("/browser?persistent=1");
  });
  expect(document.querySelectorAll('[data-panther-tab="persistent-browser"]')).toHaveLength(1);
  expect(JSON.stringify(useRightPanelStore.getState().byThreadKey)).not.toContain(
    "app.titlecat.com",
  );
  await userEvent.click(address);
  const reload = () => userEvent.keyboard(`{${modifier}>}r{/${modifier}}`);
  await reload();
  const commands = (type: string) => browser.send.mock.calls.filter(([, a]) => a.type === type);
  expect(commands("reload")).toHaveLength(1);
  browser.update({ address: "https://app.titlecat.com/tc/123" });
  await userEvent.click(page.getByRole("button", { name: "Browser settings" }));
  const settings = page.getByRole("heading", { name: "Browser settings" });
  await expect.element(settings).toBeVisible();
  const reads = commands("attach").length;
  await reload();
  expect(commands("reload")).toHaveLength(1);
  expect(commands("attach")).toHaveLength(reads + 1);
  await expect.element(settings).toBeVisible();
});

it("follows a captured draft or sent thread when switching Chrome tabs", async () => {
  await page.viewport(400, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const sent = threadWithHistory("sent-record-investigation", 1);
  using _environment = installFakeEnvironment([sent]);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const drafts = useComposerDraftStore.getState();
  const firstDraft = DraftId.make("chrome-first");
  let secondDraft: DraftId | undefined;
  using _restore = {
    [Symbol.dispose]() {
      chromeSidePanel.mockReturnValue(null);
      clearPantherDraftContexts(firstDraft);
      if (secondDraft) clearPantherDraftContexts(secondDraft);
      useComposerDraftStore.setState(drafts);
    },
  };
  const firstThread = "chrome-first-thread";
  drafts.setProjectDraftThreadId(
    { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    firstDraft,
    { threadId: ThreadId.make(firstThread) },
  );
  const queueKey = "pantherCapture:1";
  const stored = new Map<string, unknown>();
  const activationListeners = new Set<(info: { tabId: number; windowId: number }) => void>();
  const storageListeners = new Set<
    (changes: Readonly<Record<string, { readonly newValue?: unknown }>>) => void
  >();
  let activeTabId = 11;
  const activate = async (tabId: number, windowId = 1) => {
    if (windowId === 1) activeTabId = tabId;
    await act(() => {
      for (const listener of activationListeners) listener({ tabId, windowId });
    });
  };
  const store = (key: string, value: unknown) => {
    stored.set(key, value);
    for (const listener of storageListeners) listener({ [key]: { newValue: value } });
  };
  const sendMessage = vi.fn(async (value: unknown) => {
    if (!value || typeof value !== "object" || !("destination" in value)) return { ok: true };
    const { destination } = value;
    if (!isChromeTabThread(destination)) throw new Error("Missing capture destination");
    const [capture] = stored.get(queueKey) as Array<{ tabId: number }>;
    if (!capture) throw new Error("Missing queued capture");
    store(chromeTabThreadKey(capture.tabId), destination);
    store(queueKey, []);
    return { ok: true };
  });
  chromeSidePanel.mockReturnValue({
    runtime: { id: "extension", sendMessage },
    windows: { getCurrent: async () => ({ id: 1 }) },
    tabs: {
      create: async () => ({}),
      getCurrent: async () => undefined,
      query: async () => [{ id: activeTabId }],
      remove: async () => {},
      onActivated: {
        addListener: (listener) => activationListeners.add(listener),
        removeListener: (listener) => activationListeners.delete(listener),
      },
    },
    storage: {
      session: {
        get: async (key) =>
          key === null ? Object.fromEntries(stored) : { [key]: stored.get(key) },
        set: async (items) => {
          for (const [key, value] of Object.entries(items)) store(key, value);
        },
        onChanged: {
          addListener: (listener) => storageListeners.add(listener),
          removeListener: (listener) => storageListeners.delete(listener),
        },
      },
    },
    permissions: { request: async () => true },
  });
  const firstPath = `/draft/${firstDraft}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [firstPath] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const capture = (tabId: number, recordId: number, newThread: boolean) =>
    act(() =>
      store(queueKey, [
        {
          id: `capture-${recordId}`,
          tabId,
          kind: "titlecat-record",
          url: `https://app.titlecat.com/documents/${recordId}`,
          newThread,
        },
      ]),
    );
  await capture(11, 51, false);
  await vi.waitFor(() =>
    expect(stored.get(chromeTabThreadKey(11))).toEqual({
      draftId: firstDraft,
      environmentId: ENVIRONMENT_ID,
      threadId: firstThread,
    }),
  );
  await activate(22);
  await capture(22, 52, true);
  await vi.waitFor(() => expect(stored.get(chromeTabThreadKey(22))).toBeDefined());
  const second = stored.get(chromeTabThreadKey(22));
  if (!isChromeTabThread(second) || !second.draftId) throw new Error("Missing second draft");
  const secondId = DraftId.make(second.draftId);
  secondDraft = secondId;
  const secondPath = `/draft/${secondId}`;
  expect(secondPath).not.toBe(firstPath);
  const recordForDraft = (draftId: DraftId) =>
    readPantherDraftContextRecords(draftId, drafts.getComposerDraft(draftId)?.prompt ?? "");
  expect(recordForDraft(firstDraft)).toMatchObject([
    { payload: { link: "https://app.titlecat.com/documents/51" } },
  ]);
  expect(recordForDraft(secondId)).toMatchObject([
    { payload: { link: "https://app.titlecat.com/documents/52" } },
  ]);
  const shows = (path: string) =>
    vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe(path));
  await shows(secondPath);
  await activate(11);
  await shows(firstPath);
  await activate(22, 2);
  await shows(firstPath);
  await activate(22);
  await shows(secondPath);
  await act(() => {
    drafts.markDraftThreadPromoting(secondId, { environmentId: ENVIRONMENT_ID, threadId: sent.id });
    drafts.finalizePromotedDraftThread(secondId);
  });
  await activate(11);
  await shows(firstPath);
  await activate(22);
  await shows(`/${ENVIRONMENT_ID}/${sent.id}`);
});

it("keeps persistent browsers across projects and closes the TitleCat split without reopening the composer", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const project = ProjectId.make("browser-general");
  const thread = threadWithHistory("second-browser-project", 1);
  using _environment = installFakeEnvironment([thread], {
    extraProjects: [{ id: project, title: "scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
    serverBrowser: true,
  });
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: project }),
  );
  const opened: PreviewSessionSnapshot[] = [];
  using _open = answerRpc(WS_METHODS.previewOpen, ({ threadId, url }: PreviewOpenInput) => {
    const snapshot: PreviewSessionSnapshot = {
      threadId,
      tabId: `test-${opened.length}`,
      navStatus: url ? { _tag: "Success", url, title: "TitleCat files" } : { _tag: "Idle" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    opened.push(snapshot);
    return Effect.succeed(snapshot);
  });
  const initial = useRightPanelStore.getState();
  using _reset = {
    [Symbol.dispose]() {
      resetPreviewStateForTests();
      useRightPanelStore.setState(initial);
    },
  };
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  completeSetup();
  const router = getRouter(createMemoryHistory({ initialEntries: ["/home"] }));
  using _commands = { [Symbol.dispose]: installChatRouteCommands(router) };
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const add = async (label: RegExp) => {
    await userEvent.click(page.getByRole("button", { name: "Add panel surface" }));
    await userEvent.click(page.getByRole("menuitem", { name: label }));
  };
  const tabs = () =>
    Array.from(
      document.querySelectorAll("[data-right-panel-tabbar] button[aria-pressed]"),
      (node) => node.textContent,
    );
  await add(/^Persistent browser/);
  await vi.waitFor(() => expect(tabs()).toEqual(["Home", "Persistent browser"]));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/browser"));
  await userEvent.click(newThreadButton());
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toMatch(/^\/draft\//));
  const draft = router.state.location.href;
  const draftId = DraftId.make(draft.slice("/draft/".length));
  const original = useComposerDraftStore.getState().getDraftSession(draftId)!;
  expect(original.projectId).toBe(project);
  await add(/^Browser/);
  await vi.waitFor(() => expect(tabs()).toEqual(["Home", "Persistent browser", "Browser"]));
  await add(/^TitleCat$/);
  const shared = ["Home", "Persistent browser", "TitleCat files"];
  await vi.waitFor(() => expect(tabs()).toEqual([...shared, "Browser"]));
  await userEvent.click(page.getByRole("button", { name: "Close thread", exact: true }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/browser"));
  expect(tabs()).toEqual(shared);
  await userEvent.click(
    document.querySelector<HTMLButtonElement>('[data-panther-tab="home"] button[aria-pressed]')!,
  );
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  expect(page.getByTestId("composer-editor").query()).toBeNull();
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` });
  await expect.element(page.getByText("second-browser-project: question 0")).toBeVisible();
  expect(tabs()).toEqual(shared);
  await userEvent.click(page.getByRole("button", { name: "TitleCat files", exact: true }));
  await router.navigate({ href: draft });
  await vi.waitFor(() => expect(tabs()).toEqual([...shared, "Browser"]));
  const owner = workspaceBrowserRef(ENVIRONMENT_ID);
  expect(opened.map((entry) => entry.threadId)).toEqual([
    owner.threadId,
    original.threadId,
    owner.threadId,
  ]);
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

it("keeps a deep link locked until the current employee is verified and locks it again on expiry", async () => {
  const local = createMemoryStorage();
  using _storage = stubGlobal("localStorage", local);
  using _environment = installFakeEnvironment([threadWithHistory("delivery", 1)], {
    signedOutOfTitlecat: true,
  });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  completeSetup();
  const stop = vi.fn();
  const startWorkspace = vi.fn(() => stop);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/slack"] }), { startWorkspace });
  const key = "panther:titlecat-auth";
  const signIn = (sessionId: string) =>
    act(() => {
      local.setItem(key, JSON.stringify({ clientId: "test", sessionId, accessToken: "fixture" }));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
  const employee = () =>
    Response.json({
      employee: "employee@example.test",
      google: { connected: false },
      slack: { connected: false },
    });
  const pending = Promise.withResolvers<Response>();
  const check = vi
    .fn<() => Promise<Response>>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(employee())
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  const original = window.fetch;
  using _fetch = stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    input instanceof URL && input.pathname.endsWith("/api/connections")
      ? check()
      : original(input, init),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const signInButton = page.getByRole("button", { name: "Sign in with TitleCat" });
  const slack = page.getByRole("link", { name: "Open Slack" });
  await expect.element(signInButton).toBeVisible();
  expect(signInButton.elements()).toHaveLength(1);
  expect(slack.query()).toBeNull();
  expect(newThreadButton().query()).toBeNull();
  expect(check).not.toHaveBeenCalled();
  expect(startWorkspace).not.toHaveBeenCalled();
  await signIn("first");
  await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
  expect(slack.query()).toBeNull();
  await signIn("second");
  await expect.element(page.getByText("This account can’t open Panther")).toBeVisible();
  await act(() => pending.resolve(employee()));
  expect(startWorkspace).not.toHaveBeenCalled();
  expect(slack.query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Try again" }));
  await expect.element(slack).toBeVisible();
  expect(router.state.location.pathname).toBe("/slack");
  const originalLink = slack.element();
  await act(reloadConnections);
  await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(4));
  expect(slack.element()).toBe(originalLink);
  expect(startWorkspace).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  const notice = page.getByText("Added to draft", { exact: true });
  await act(() => {
    toastManager.add({ type: "success", title: "Added to draft", timeout: 0 });
  });
  await expect.element(notice).toBeVisible();
  await act(reloadConnections);
  await expect.element(signInButton).toBeVisible();
  expect(check).toHaveBeenCalledTimes(5);
  expect(stop).toHaveBeenCalledOnce();
  expect(notice.query()).toBeNull();
  expect(slack.query()).toBeNull();
  expect(newThreadButton().query()).toBeNull();

  const warning = page.getByText("Signed out on this device", { exact: true });
  await act(() => {
    toastManager.add({ type: "warning", title: "Signed out on this device", timeout: 0 });
  });
  await expect.element(warning).toBeVisible();
  check.mockResolvedValueOnce(employee());
  await signIn("third");
  await expect.element(slack).toBeVisible();
  expect(warning.query()).toBeNull();
  expect(notice.query()).toBeNull();
});

it("verifies the workspace, a usable agent and a separate gateway login before opening Panther", async () => {
  const key = "panther:titlecat-auth";
  const local = createMemoryStorage();
  using _storage = stubGlobal("localStorage", local);
  using _environment = installFakeEnvironment([], {
    signedOutOfTitlecat: true,
    scratchWorkspaceRoot: "/workspace/render",
  });
  const update = vi.fn(() => Effect.die("Unexpected settings change"));
  const signIn = vi.fn(() => Effect.die("Unexpected sign-in"));
  using _settings = answerRpc(WS_METHODS.serverUpdateSettings, update);
  using _signIn = answerRpc(WS_METHODS.mcpGatewaySignInStart, signIn);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const review = page.getByRole("button", { name: "Review agents" });
  await expect.element(page.getByRole("button", { name: "Sign in with TitleCat" })).toBeVisible();
  expect(review.query()).toBeNull();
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
  const open = page.getByRole("button", { name: "Open Panther" });
  await expect.element(open).toBeDisabled();
  const settings = {
    mcpGatewayEnabled: true,
    mcpServers: {
      titlecat: { enabled: true, transport: { type: "http", url: TITLECAT_MCP_URL, headers: [] } },
    },
  };
  using _servers = answerRpc(WS_METHODS.mcpGatewayServers, () =>
    Effect.succeed({
      enabled: true,
      servers: [{ name: "titlecat", summary: TITLECAT_MCP_URL, signIn: "signed-in" }],
    }),
  );
  using _withoutAgent = installFakeEnvironment([], { providers: [], settings });
  using _replacedFetch = stubGlobal("fetch", accounts);
  await expect.element(page.getByRole("button", { name: "Set up an agent" })).toBeVisible();
  await expect.element(page.getByText("Agents signed in separately.")).toBeVisible();
  await expect.element(open).toBeDisabled();
  expect(page.getByText("Your workspace is ready").query()).toBeNull();
  const projectSettings = (enabled: boolean) => ({
    ...settings,
    projectSettingsOverrides: {
      [PROJECT_ID]: { providerInstances: { codex: { enabled: false }, projectAgent: { enabled } } },
    },
  });
  using _withAgent = installFakeEnvironment([], { settings: projectSettings(false) });
  using _restoreFetch = stubGlobal("fetch", accounts);
  await expect.element(open).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: "Choose a project" }));
  await userEvent.click(page.getByRole("menuitem", { name: /render/ }));
  await expect.element(open).toBeDisabled();
  const setup = page.getByRole("link", { name: "Set up an agent" });
  await expect.element(setup).toBeVisible();
  expect(setup.element().getAttribute("href")).toContain("checkout=");
  expect(page.getByText("Your workspace is ready").query()).toBeNull();
  using _projectOnly = installFakeEnvironment([], {
    providers: [
      CODEX_PROVIDER,
      { ...CODEX_PROVIDER, instanceId: "projectAgent", displayName: "Project agent" },
    ],
    settings: {
      ...projectSettings(true),
      providerInstances: { projectAgent: { driver: "codex", enabled: false } },
    },
  });
  using _projectFetch = stubGlobal("fetch", accounts);
  await expect.element(page.getByText("Ready · Project agent", { exact: true })).toBeVisible();
  await expect.element(open).toBeEnabled();
  await expect.element(page.getByText("Your workspace is ready")).toBeVisible();
  expect(setupNeeded()).toBe(true);
  await userEvent.click(open);
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  expect(setupNeeded()).toBe(false);
  await router.navigate({ to: "/setup" });
  local.removeItem(key);
  window.dispatchEvent(new StorageEvent("storage", { key }));
  await expect.element(page.getByRole("button", { name: "Sign in with TitleCat" })).toBeVisible();
  expect(open.query()).toBeNull();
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
      return Response.json({ url: slackConsentLink("first") });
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
  expect(popup.location.replace).toHaveBeenCalledWith(slackConsentLink("first"));
  granted = true;
  calls.length = 0;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await expect.element(screen.getByText("Connected as team@example.test")).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Connect Slack" }).query()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Open Panther" })).toBeDisabled();
  expect(setupNeeded()).toBe(true);
});

function slackConsentLink(state: string) {
  return `https://slack.com/oauth/v2/authorize?${new URLSearchParams({
    client_id: "fixture",
    redirect_uri: "https://app.titlecat.com/session-archive/plugin/connections/slack/callback",
    state,
    user_scope: "chat:write",
  })}`;
}

function connectionFixture(provider: "google" | "slack" = "slack") {
  const local = createMemoryStorage();
  const key = "panther:titlecat-auth";
  const storage = stubGlobal("localStorage", local);
  let email = "employee@example.test";
  const employee = (clientId: string, accessToken = "fixture", nextEmail = email) => {
    email = nextEmail;
    local.setItem(key, JSON.stringify({ clientId, accessToken }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  employee("first");
  const connection = { connected: false, unavailable: false, missingScopes: [] as string[] };
  const links: string[] = [];
  const checks = vi.fn(() =>
    Response.json({
      employee: email,
      google: provider === "google" ? connection : { connected: false },
      slack: provider === "slack" ? connection : { connected: true },
    }),
  );
  const fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/connections/connect")) {
      expect(JSON.parse(String(init.body))).toEqual({ provider });
      const state = `attempt-${links.length}`;
      const link =
        provider === "slack"
          ? slackConsentLink(state)
          : `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
              client_id: "fixture",
              redirect_uri: "https://app.titlecat.com/titlecat-email/oauth/callback",
              response_type: "code",
              scope: "openid email",
              state,
              nonce: "one-time-nonce",
              code_challenge_method: "S256",
              code_challenge: "a".repeat(43),
            })}`;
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

it("prepares the Chrome extension during optional setup and also offers it in Accounts", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const ready = {
    status: "ready",
    directory: "/managed/Panther for Chrome",
    version: "1.2026.1216.1",
  } as const;
  const pantherChromeExtension = vi
    .fn(async (_action: string): Promise<PantherChromeExtensionState> => ready)
    .mockResolvedValueOnce({ status: "unavailable" });
  using _bridge = stubGlobal("desktopBridge", {
    pantherChromeExtension,
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus: async () => ({ google: false, slack: false }),
  });
  await using screen = await render(<PantherSetup />, { router: "/setup" });

  await expect.element(screen.getByRole("heading", { name: "Optional setup" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Panther for Chrome" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Set up Chrome" }));
  const dialog = page.getByRole("dialog", { name: "Set up Panther for Chrome" });
  await expect.element(dialog.getByText(/download is unavailable/)).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Copy folder path" }))
    .not.toBeInTheDocument();
  await userEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await expect.element(dialog.getByText("Load unpacked")).toBeVisible();
  await expect.element(dialog.getByText(ready.directory, { exact: true })).toBeVisible();
  using writePath = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await userEvent.click(dialog.getByRole("button", { name: "Copy folder path" }));
  await expect.element(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(writePath).toHaveBeenCalledExactlyOnceWith(ready.directory);
  await userEvent.click(dialog.getByRole("button", { name: "Open Chrome and show folder" }));
  expect(pantherChromeExtension.mock.calls).toEqual([["prepare"], ["prepare"], ["open"]]);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(screen.getByText(`Version ${ready.version} ready`)).toBeVisible();
  expect(setupNeeded()).toBe(true);
  await screen.rerender(<AccountRows mode="settings" />);
  await expect.element(screen.getByRole("button", { name: "Set up Chrome" })).toBeVisible();
});

it("finishes onboarding on General when the browser can't check personal GitHub access", async () => {
  await page.viewport(1440, 900);
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  using _environment = installFakeEnvironment([], {
    scratchWorkspaceRoot: "/workspace/scratch",
    newProjectsRoot: "/workspace/repos",
    settings: {
      mcpGatewayEnabled: true,
      mcpServers: {
        titlecat: {
          enabled: true,
          transport: { type: "http", url: TITLECAT_MCP_URL, headers: [] },
        },
      },
    },
  });
  using _servers = answerRpc(WS_METHODS.mcpGatewayServers, () =>
    Effect.succeed({
      enabled: true,
      servers: [{ name: "titlecat", summary: TITLECAT_MCP_URL, signIn: "signed-in" }],
    }),
  );
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/setup"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("heading", { name: "Optional setup" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Choose a project" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Clone TitleCat" }))
    .not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: "Open Panther" }));
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/home"));
  expect(setupNeeded()).toBe(false);
  expect(readTitlecatProject().ref).toBeNull();

  await router.navigate({ to: "/settings/accounts" });
  await userEvent.click(page.getByRole("button", { name: "Choose a project" }));
  await expect.element(page.getByRole("menuitem", { name: "Clone TitleCat" })).toBeVisible();
});

it.each([true, false])(
  "tracks a thread's production revision with linked PR = %s",
  async (linked) => {
    await page.viewport(1440, 900);
    using _storage = stubGlobal("localStorage", createMemoryStorage());
    const initialPanels = useRightPanelStore.getState();
    using _panels = { [Symbol.dispose]: () => useRightPanelStore.setState(initialPanels) };
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    completeSetup();
    const pullUrl = "https://github.com/owner/repo/pull/42";
    const threadName = linked ? "release-pr" : "release";
    const thread = {
      ...threadWithHistory(threadName, 1),
      pullRequests: linked
        ? [
            {
              host: "github.com",
              repository: "owner/repo",
              number: 42,
              url: pullUrl,
              source: "manual" as const,
              linkedAt: "2026-12-16T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ]
        : [],
    };
    using _environment = installFakeEnvironment([thread]);
    using _git = answerRpc(WS_METHODS.subscribeVcsStatus, () =>
      Stream.succeed({
        _tag: "snapshot",
        local: {
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: true,
          refName: "main",
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
        },
        remote: null,
      } satisfies VcsStatusStreamEvent),
    );
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const fixtureFetch = globalThis.fetch;
    const revision = "d".repeat(40);
    const commitUrl = `https://github.com/owner/repo/commit/${revision}`;
    const previousRevision = "e".repeat(40);
    const previousUrl = `https://github.com/owner/${linked ? "repo" : "another-repo"}/commit/${previousRevision}`;
    const workflowUrl = "https://github.com/owner/repo/actions/runs/99";
    const openExternalWebLink = vi.fn<NonNullable<WorkBrowserBridge["openExternalWebLink"]>>(
      async () => "opened",
    );
    const checks = vi.fn();
    const workflowReady = Promise.withResolvers<void>();
    using _finishWorkflow = { [Symbol.dispose]: () => workflowReady.resolve() };
    using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname !== "/api/panther/production") {
        return fixtureFetch(input, init);
      }
      const payload = (await request.json()) as {
        includeWorkflows?: boolean;
        workflowFor?: string;
      };
      checks(payload);
      if (linked && checks.mock.calls.length === 1) return Response.json({ commits: [] });
      if (payload.workflowFor === commitUrl) await workflowReady.promise;
      return Response.json({
        commits: [
          {
            url: commitUrl,
            replacedBy: null,
            evidence: {
              revision,
              commitUrl,
              title: "Verify rollout",
              checks: "passed",
              ...(payload.workflowFor === commitUrl && {
                workflows: [
                  {
                    name: "Deploy",
                    url: workflowUrl,
                    stages: [
                      { id: "build", name: "Build", state: "passed", needs: [], url: null },
                      {
                        id: "deploy",
                        name: "Web rollout",
                        state: "passed",
                        needs: ["build"],
                        target: "Web",
                        url: `${workflowUrl}/job/102`,
                      },
                    ],
                  },
                ],
              }),
              targets: [
                {
                  name: "Web",
                  state: "verified",
                  revision,
                  url: workflowUrl,
                },
              ],
            },
          },
          {
            url: previousUrl,
            replacedBy: linked ? commitUrl : null,
            ...(linked && { replacementPull: pullUrl }),
            evidence: {
              revision: previousRevision,
              commitUrl: previousUrl,
              title: "Prepare worker",
              checks: "passed",
              targets: [],
            },
          },
        ],
      });
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    using browser = localBrowserFixture(openExternalWebLink);
    const lastPlace = () =>
      browser.send.mock.calls.findLast(([, action]) => action.type === "place")?.[1];
    const root = document.createElement("div");
    root.id = "root";
    await using _app = await render(<AppRoot router={router} />, {
      router: false,
      container: root,
    });
    await expect.element(page.getByText(`${threadName}: question 0`)).toBeVisible();
    await act(() =>
      useRightPanelStore
        .getState()
        .openPanther(
          { environmentId: ENVIRONMENT_ID, threadId: thread.id },
          { section: "persistent-browser", href: "/browser" },
        ),
    );
    await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: expect.any(Object) }));
    const dot = page.getByRole("button", {
      name: linked ? "Production status. 1 live" : "Production status. 1 live · 1 unverified",
    });
    if (linked) {
      await userEvent.click(
        page.getByRole("button", { name: "Production status. No commits linked yet" }),
      );
      await userEvent.click(page.getByRole("button", { name: "Refresh production status" }));
      await expect.element(dot).toBeVisible();
    } else {
      await userEvent.click(dot);
    }
    const dialog = page.getByRole("dialog", { name: "Production status" });
    expect(dialog.element().closest("#root")).toBe(root);
    await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: null }));
    expect(checks.mock.calls.every(([request]) => !request.includeWorkflows)).toBe(true);
    const currentStages = dialog.getByRole("button", { name: "Stages for Verify rollout. Live" });
    await expect.element(currentStages).toHaveAttribute("aria-expanded", "false");
    const card = currentStages.element().parentElement;
    if (!card) throw new Error("Missing production card");
    await userEvent.hover(page.elementLocator(card));
    await expect.element(dialog.getByRole("link", { name: /Web live dddddddd/ })).toBeVisible();
    await expect
      .element(dialog.getByRole("link", { name: /Web rollout Live/ }))
      .not.toBeInTheDocument();
    await userEvent.click(currentStages, { position: { x: 60, y: 12 } });
    await expect.element(dialog.getByText("Loading stages…")).toBeVisible();
    await expect.element(dialog.getByRole("link", { name: "Web Live", exact: true })).toBeVisible();
    workflowReady.resolve();
    await expect.element(dialog.getByRole("link", { name: /Web rollout Live/ })).toBeVisible();
    expect(checks).toHaveBeenCalledWith({ threadId: thread.id });
    expect(checks).toHaveBeenCalledWith({
      threadId: thread.id,
      includeWorkflows: true,
      workflowFor: commitUrl,
    });
    expect(
      checks.mock.calls
        .filter(([request]) => request.includeWorkflows)
        .map(([request]) => request.workflowFor),
    ).toEqual([commitUrl]);
    await userEvent.click(dialog.getByRole("button", { name: "Refresh production status" }));
    await vi.waitFor(() =>
      expect(
        checks.mock.calls.filter(([request]) => request.workflowFor === commitUrl),
      ).toHaveLength(2),
    );
    await expect.element(dialog.getByRole("link", { name: /Web rollout Live/ })).toBeVisible();
    if (!linked) {
      const anotherStages = dialog.getByRole("button", {
        name: "Stages for Prepare worker. Unverified",
      });
      await expect.element(anotherStages).toHaveAttribute("aria-expanded", "false");
      await userEvent.click(anotherStages);
      await expect.element(currentStages).toHaveAttribute("aria-expanded", "true");
      await expect.element(anotherStages).toHaveAttribute("aria-expanded", "true");
      await userEvent.click(anotherStages);
      await expect.element(currentStages).toHaveAttribute("aria-expanded", "true");
    }
    const commit = page.getByRole("link", { name: revision.slice(0, 8), exact: true }).first();
    await expect.element(commit).toHaveAttribute("href", commitUrl);
    const previousLink = page.getByRole("link", {
      name: previousRevision.slice(0, 8),
      exact: true,
    });
    await expect.element(previousLink).toHaveAttribute("href", previousUrl);
    if (linked) expect(previousLink.element().parentElement?.textContent).toContain("→");
    await userEvent.click(commit);
    await userEvent.keyboard("{Meta>}");
    try {
      await userEvent.click(commit);
    } finally {
      await userEvent.keyboard("{/Meta}");
    }
    await commit.click({ button: "right" });
    expect(openExternalWebLink).toHaveBeenNthCalledWith(1, {
      url: commitUrl,
      action: { type: "click", alternate: false },
    });
    expect(openExternalWebLink).toHaveBeenNthCalledWith(2, {
      url: commitUrl,
      action: { type: "click", alternate: true },
    });
    expect(openExternalWebLink).toHaveBeenNthCalledWith(3, {
      url: commitUrl,
      action: {
        type: "menu",
        source: "mouse",
        position: { x: expect.any(Number), y: expect.any(Number) },
      },
    });
    await expect.element(page.getByRole("dialog", { name: "Production status" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dot).toHaveAttribute("aria-expanded", "false");
    await expect.element(dot).toHaveFocus();
    await expect
      .element(page.getByRole("dialog", { name: "Production status" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: expect.any(Object) }));
    if (!linked) {
      await userEvent.click(dot);
      await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: null }));
      const element = dialog.element();
      const parent = element.parentElement;
      if (!parent) throw new Error("Missing production overlay parent");
      const next = element.nextSibling;
      element.remove();
      try {
        await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: expect.any(Object) }));
      } finally {
        parent.insertBefore(element, next);
      }
    }
    await expect
      .element(page.getByLabelText("GitHub commit or pull request link"))
      .not.toBeInTheDocument();
  },
);

it("checks Slack approval separately from local sign-in and retries missing permissions in the same profile", async () => {
  using fixture = connectionFixture();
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
  const connect = screen.getByRole("button", { name: "Approve Slack access in Panther" });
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
  expect(screen.getByText("Connected · Login found on this device").query()).toBeNull();
  fixture.connection.unavailable = false;
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  await expect.element(screen.getByText("Connected · Login found on this device")).toBeVisible();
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
  using fixture = connectionFixture();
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
  const connect = screen.getByRole("button", { name: "Approve Slack access in Panther" });
  await userEvent.click(connect);
  await vi.waitFor(() => expect(connectSlack).toHaveBeenCalledOnce());
  fixture.employee("second");
  await expect.element(connect).toBeEnabled();
  expect(cancelSlackConnect).toHaveBeenCalledOnce();
  expect(fixture.checks).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Connected · Login found on this device").query()).toBeNull();
  expect(screen.getByText(/Approve access for Panther/).query()).toBeNull();
});

it("defaults to browser consent, rechecks after cancellation and keeps Slack login separate on reconnect", async () => {
  using fixture = connectionFixture();
  const openExternal = vi.fn(async () => true);
  const status = { google: true, slack: false };
  const signInWebApp = vi.fn(async () => {
    status.slack = true;
    return { ...status };
  });
  const connectSlack = vi.fn().mockRejectedValue(new Error("interrupted"));
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus: async () => ({ ...status }),
    signInWebApp,
    connectSlack,
    openExternal,
  });
  await using screen = await render(<AccountRows mode="settings" />);
  const browser = screen.getByRole("button", { name: "Connect Slack", exact: true });
  await userEvent.click(browser);
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(fixture.links[0]));
  expect(connectSlack).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(fixture.checks).toHaveBeenCalledTimes(2));
  await expect.element(browser).toBeEnabled();
  expect(signInWebApp).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Approve Slack access in Panther" }));
  await vi.waitFor(() => expect(connectSlack).toHaveBeenCalledWith(fixture.links[1]));
  expect(openExternal).toHaveBeenCalledOnce();
  await userEvent.click(browser);
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(fixture.links[2]));
  fixture.connection.connected = true;
  window.dispatchEvent(new Event("focus"));
  await expect.element(screen.getByText(/Sign in on this device to open Slack/)).toBeVisible();
  expect(signInWebApp).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Sign in to Slack" }));
  await expect.element(screen.getByText("Connected · Login found on this device")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Reconnect Slack" }));
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(fixture.links[3]));
  expect(signInWebApp).toHaveBeenCalledWith("slack");
  expect(connectSlack).toHaveBeenCalledOnce();
  expect(fixture.links).toHaveLength(4);
});

it("uses the browser on older desktops, then finishes local sign-in without reauthorizing or importing", async () => {
  using fixture = connectionFixture();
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
  await expect.element(screen.getByText(/quit Chrome before importing/)).toBeVisible();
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
  await expect.element(screen.getByText("Connected · Login found on this device")).toBeVisible();
  expect(fixture.links).toHaveLength(1);
  expect(signInWebApp.mock.calls).toEqual([["slack"]]);
  await screen.rerender(<AccountRows mode="setup" />);
  expect(screen.getByRole("button", { name: "Import from browser" }).query()).toBeNull();
  expect(listBrowserImportSources).not.toHaveBeenCalled();
  expect(importWebAppCookies).not.toHaveBeenCalled();
});

it("keeps Calendar sign-in separate after Google approval and imports only the missing login", async () => {
  using fixture = connectionFixture("google");
  const status = { google: false, slack: true };
  const getWebAppSignInStatus = vi.fn(async () => ({ ...status }));
  const openExternal = vi.fn(async () => true);
  const signInWebApp = vi.fn();
  const listBrowserImportSources = vi.fn(async () => [
    { id: "chrome", name: "Chrome", profiles: [{ directory: "Profile 1", name: "Work" }] },
  ]);
  const importWebAppCookies = vi.fn(async () => {
    status.google = true;
    return { result: { imported: 1, skipped: 0, skippedDomains: [] }, status: { ...status } };
  });
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getWebAppSignInStatus,
    signInWebApp,
    openExternal,
    importWebAppCookies,
    preview: { listBrowserImportSources },
  });
  function OtherView() {
    const logins = useDesktopLogins();
    return <output>{logins.status?.google ? "Calendar available" : "Calendar unavailable"}</output>;
  }
  await using screen = await render(
    <>
      <AccountRows mode="setup" />
      <OtherView />
    </>,
  );
  await expect.element(screen.getByText("Calendar unavailable")).toBeVisible();
  expect(getWebAppSignInStatus).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Connect Google" }));
  await expect.element(screen.getByRole("button", { name: "Check again" })).toBeVisible();
  expect(openExternal).toHaveBeenCalledWith(fixture.links[0]);
  fixture.connection.connected = true;
  window.dispatchEvent(new Event("focus"));
  await expect.element(screen.getByText("Connected", { exact: true })).toBeVisible();
  const signIn = screen.getByRole("button", { name: "Sign in to Google" });
  await expect.element(signIn).toBeVisible();
  expect(listBrowserImportSources).not.toHaveBeenCalled();
  const start = screen.getByRole("button", { name: "Import from browser" });
  await userEvent.click(start);
  await userEvent.click(page.getByRole("menuitem", { name: "Chrome" }));
  expect(importWebAppCookies).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Import", exact: true }));
  await userEvent.click(page.getByRole("button", { name: "Done" }));
  expect(importWebAppCookies.mock.calls).toEqual([
    [{ sourceId: "chrome", sourceProfileDirectory: "Profile 1", target: "google" }],
  ]);
  await expect.element(start).not.toBeInTheDocument();
  await expect.element(signIn).not.toBeInTheDocument();
  await expect.element(screen.getByText("Calendar available")).toBeVisible();
  expect(signInWebApp).not.toHaveBeenCalled();
  expect(openExternal).toHaveBeenCalledOnce();
});

it("drops a pending device login and Calendar navigation when employees switch", async () => {
  using account = connectionFixture("google");
  const pending = Promise.withResolvers<{ google: boolean; slack: boolean }>();
  const signInWebApp = vi.fn(() => pending.promise);
  const check = vi.fn(async () => ({ google: false, slack: true }));
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getClientSettings: async () => ({}),
    getWebAppSignInStatus: check,
    signInWebApp,
  });
  const apps = usePantherWebviewStore.getState();
  using _restore = {
    [Symbol.dispose]: () => {
      attachPantherWebviewElement("calendar", null);
      usePantherWebviewStore.setState(apps, true);
      pending.resolve({ google: true, slack: true });
    },
  };
  apps.activate("calendar");
  apps.activate("slack");
  const loadURL = vi.fn(async () => {});
  const guest = Object.assign(document.createElement("webview"), { loadURL });
  attachPantherWebviewElement("calendar", guest as PantherWebviewElement);
  await using screen = await render(<AccountRows mode="setup" />, { router: "/setup" });
  const signIn = screen.getByRole("button", { name: "Sign in to Google" });
  await userEvent.click(signIn);
  expect(signInWebApp).toHaveBeenCalledOnce();
  const reads = check.mock.calls.length;
  account.employee("first", "rotated");
  expect(check).toHaveBeenCalledTimes(reads);
  expect(usePantherWebviewStore.getState().activated.slack).toBeDefined();
  pantherWebviewLoadUrl("calendar", "https://calendar.google.com/calendar/u/0/r");
  account.employee("second");
  expect(usePantherWebviewStore.getState().activated.slack).toBeUndefined();
  expect(usePantherWebviewStore.getState().activated.calendar).toBeUndefined();
  notifyPantherWebviewDomReady("calendar");
  expect(loadURL).not.toHaveBeenCalled();
  await expect.element(signIn).toBeEnabled();
  expect(check.mock.calls.length).toBeGreaterThan(reads);
  pending.resolve({ google: true, slack: true });
  await pending.promise;
  await expect.element(signIn).toBeEnabled();
  expect(loadURL).not.toHaveBeenCalled();
});

it("releases the previous employee’s Slack view without signing out the next employee", async () => {
  const key = "panther:titlecat-auth";
  const local = createMemoryStorage();
  const secondSession = JSON.stringify({ clientId: "second", accessToken: "test" });
  using _storage = stubGlobal("localStorage", local);
  using _environment = installFakeEnvironment([], { scratchWorkspaceRoot: "/workspace/scratch" });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  completeSetup();
  const router = getRouter(createMemoryHistory({ initialEntries: ["/home"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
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
  expect(switched.activated).toEqual({});
  expect(switched.slackContext).toEqual({ teamId: null, channelId: null });
  expect(switched.slackVisibleKeys).toEqual([]);
  switched.activate("slack", "https://app.slack.com/client/T2/C8");
  switched.setSlackContext({ teamId: "T2", channelId: "C8" });
  await expect.element(button).toBeEnabled();
  expect(page.getByRole("button", { name: "Confirm" }).query()).toBeNull();
  expect(signOutWebApp).not.toHaveBeenCalled();
  expect(usePantherWebviewStore.getState().slackContext).toEqual({ teamId: "T2", channelId: "C8" });
  await userEvent.click(button);
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  await expect.element(page.getByRole("button", { name: "Sign in to Slack" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Sign in to Google again" })).toBeVisible();
  expect(signOutWebApp.mock.calls).toEqual([[{ app: "slack", loginId: "local-slack" }]]);
  const state = usePantherWebviewStore.getState();
  expect(state.activated).toEqual({});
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

function localBrowserFixture(openExternalWebLink?: WorkBrowserBridge["openExternalWebLink"]) {
  const snapshot: WorkBrowserState = {
    address: "",
    active: 1,
    tabs: [{ id: 1, title: "New tab" }],
    loading: false,
    popup: null,
    back: false,
    forward: false,
    onePasswordReady: null,
    error: null,
    proxy: "off",
    extensions: [
      { name: "1Password", status: "ready", version: "1.0" },
      { name: "Webshare", status: "ready", version: "1.0" },
    ],
  };
  const publish = new Map<string, (state: WorkBrowserState) => void>();
  const send = vi.fn<WorkBrowserBridge["send"]>(async (key, action) => {
    if (action.type === "attach") publish.get(key)?.(snapshot);
    if (action.type === "titlecat")
      publish.get(key)?.({
        ...snapshot,
        address: "https://app.titlecat.com/tc/123",
        tabs: [{ id: 1, title: "TitleCat files" }],
      });
    return true;
  });
  const workBrowser: WorkBrowserBridge = {
    ...(openExternalWebLink ? { openExternalWebLink } : {}),
    send,
    subscribe(key, onState) {
      publish.set(key, onState);
      return () => {
        publish.delete(key);
      };
    },
  };
  const setClientSettings = vi.fn(async () => {});
  const bridge = stubGlobal("desktopBridge", {
    workBrowser,
    getClientSettings: async () => ({}),
    setClientSettings,
    getLocalEnvironmentBootstraps: () => [],
    onMenuAction: () => () => {},
    onQuitShortcut: () => () => {},
    onTrackpadScrollBegin: () => () => {},
    onTrackpadScrollEnd: () => () => {},
    onNotificationBadgeClear: () => () => {},
    getLocalEnvironmentEnabled: () => true,
    getWindowZoomFactor: () => 1,
    getClientPlatform: () => "darwin",
    getPreferredSystemLanguages: () => ["en-US"],
    getWebAppSignInStatus: async () => ({ google: false, slack: false }),
  });
  return {
    send,
    setClientSettings,
    update: (patch: Partial<WorkBrowserState>) => {
      Object.assign(snapshot, patch);
      for (const publishState of publish.values()) publishState({ ...snapshot });
    },
    [Symbol.dispose]: () => bridge[Symbol.dispose](),
  };
}

it("saves the default browser for external links on this device", async () => {
  using _account = connectionFixture();
  using browser = localBrowserFixture();
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  using _restore = { [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS) };
  await using screen = await render(<AccountsSettings />, { router: "/settings/accounts" });
  const choice = screen.getByRole("radiogroup", { name: "Open external links in" });
  await expect.element(choice.getByRole("radio", { name: "Persistent browser" })).toBeChecked();
  const chrome = choice.getByRole("radio", { name: "Google Chrome" });
  await userEvent.click(chrome);
  await expect.element(chrome).toBeChecked();
  await vi.waitFor(() =>
    expect(browser.setClientSettings).toHaveBeenCalledWith(
      expect.objectContaining({ pantherSlackLinkTarget: "chrome" }),
    ),
  );
});

it("keeps new tabs clear and reuses the employee’s browser profile after signing in again", async () => {
  using account = connectionFixture();
  using browser = localBrowserFixture();
  await using screen = await render(<AccountRows mode="setup" />, { router: "/setup" });
  await userEvent.click(screen.getByRole("button", { name: "Set up 1Password" }));
  await expect.element(page.getByRole("button", { name: "Browser settings" })).toBeVisible();
  expect(page.getByText("Extensions").query()).toBeNull();
  browser.update({ onePasswordReady: true, popup: "1Password" });
  await expect.element(page.getByRole("heading", { name: "1Password is ready" })).toBeVisible();
  expect(page.getByRole("button", { name: "Close extension" }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() =>
    expect(browser.send).toHaveBeenCalledWith(expect.any(String), { type: "dismiss" }),
  );
  browser.update({ popup: null });
  await userEvent.click(page.getByRole("button", { name: "Browser settings" }));
  await expect.element(page.getByText("Extensions", { exact: true })).toBeVisible();
  expect(page.getByText("Desktop integration").query()).toBeNull();
  expect(page.getByText("Passkeys", { exact: true }).query()).toBeNull();
  expect(page.getByRole("button", { name: "Set up", exact: true }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Back to setup" }));
  await expect.element(page.getByText("Ready in Persistent browser")).toBeVisible();
  await screen.rerender(<AccountRows mode="settings" />);
  await expect.element(page.getByText("Ready in Persistent browser")).toBeVisible();
  expect(page.getByRole("button", { name: "Set up 1Password" }).query()).toBeNull();
  const checks = account.checks.mock.calls.length;
  account.employee("renewed");
  await vi.waitFor(() => expect(account.checks.mock.calls.length).toBeGreaterThan(checks));
  await expect.element(page.getByText("Ready in Persistent browser")).toBeVisible();
  browser.send.mockClear();
  await screen.rerender(
    <>
      <AccountRows mode="settings" />
      <WorkBrowserPage />
    </>,
  );
  await vi.waitFor(() =>
    expect(browser.send).toHaveBeenCalledWith(expect.any(String), {
      type: "attach",
      login: "first",
    }),
  );
  browser.update({ onePasswordReady: null });
  browser.send.mockClear();
  account.employee("second", "fixture", "another@example.test");
  await expect.element(page.getByRole("button", { name: "Set up 1Password" })).toBeVisible();
  await vi.waitFor(() =>
    expect(browser.send).toHaveBeenCalledWith(expect.any(String), {
      type: "attach",
      login: "second",
    }),
  );
});

it("requires a user choice for a failed Webshare restore and retries just that extension", async () => {
  using _account = connectionFixture();
  using browser = localBrowserFixture();
  await using screen = await render(<AccountRows mode="setup" />, { router: "/setup" });
  await userEvent.click(screen.getByRole("button", { name: "Set up 1Password" }));
  await expect.element(page.getByRole("button", { name: "Browser settings" })).toBeVisible();
  browser.update({
    proxy: "blocked",
    extensions: [
      { name: "1Password", status: "ready", version: "1.0" },
      { name: "Webshare", status: "store-changed", version: null },
    ],
  });
  const resume = page.getByRole("button", { name: "Use system connection for this session" });
  await expect.element(resume).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Retry Webshare" }));
  expect(browser.send).toHaveBeenCalledWith(expect.any(String), {
    type: "retryExtension",
    name: "Webshare",
  });
  expect(browser.send).not.toHaveBeenCalledWith(expect.any(String), { type: "useSystemProxy" });
  await userEvent.click(page.getByRole("button", { name: "Browser settings" }));
  await expect.element(page.getByText(/The Web Store now offers a different build/)).toBeVisible();
  await userEvent.click(resume);
  expect(browser.send).toHaveBeenCalledWith(expect.any(String), { type: "useSystemProxy" });
  browser.update({ proxy: "off" });
  await expect.element(resume).not.toBeInTheDocument();
});

it("keeps a native tab under a reused dialog portal and resumes setup only on a fresh click", async () => {
  using _account = connectionFixture();
  using browser = localBrowserFixture();
  const original = browser.send.getMockImplementation()!;
  let blocked = true;
  browser.send.mockImplementation(async (key, action) =>
    blocked && action.type === "setup" ? "stale" : original(key, action),
  );
  await using screen = await render(<AccountRows mode="setup" />, { router: "/setup" });
  await userEvent.click(screen.getByRole("button", { name: "Set up 1Password" }));
  const resume = page.getByRole("button", { name: "Continue 1Password setup" });
  await expect.element(resume).toBeVisible();
  expect(page.getByText(/Couldn’t reach Persistent/).query()).toBeNull();
  const dialog = page.getByRole("dialog").element();
  const host = dialog.parentElement!;
  const lastPlace = () => browser.send.mock.calls.findLast(([, a]) => a.type === "place")?.[1];
  await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: expect.any(Object) }));
  using cleanup = new DisposableStack();
  const holder = cleanup.adopt(document.createElement("div"), (node) => node.remove());
  host.append(holder);
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  holder.append(menu);
  await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: null }));
  holder.hidden = true;
  await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: expect.any(Object) }));
  holder.hidden = false;
  await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: null }));
  menu.remove();
  await vi.waitFor(() => expect(lastPlace()).toMatchObject({ bounds: expect.any(Object) }));
  blocked = false;
  window.dispatchEvent(new Event("focus"));
  expect(browser.send.mock.calls.filter(([, a]) => a.type === "setup")).toHaveLength(1);
  await userEvent.click(resume);
  await expect.element(resume).not.toBeInTheDocument();
  expect(browser.send.mock.calls.filter(([, a]) => a.type === "setup")).toHaveLength(2);
  await userEvent.click(page.getByRole("button", { name: "Back to setup" }));
});

it("opens 1Password in the employee’s browser from setup without completing or leaving setup", async () => {
  using account = connectionFixture();
  using browser = localBrowserFixture();
  await using screen = await render(<AccountRows mode="setup" />, { router: "/setup" });
  await userEvent.click(screen.getByRole("button", { name: "Set up 1Password" }));
  await vi.waitFor(() => {
    expect(browser.send).toHaveBeenCalledWith(expect.any(String), {
      type: "attach",
      login: "first",
      setup: true,
    });
    expect(browser.send.mock.calls.filter(([, a]) => a.type === "setup")).toHaveLength(1);
    expect(browser.send.mock.calls.some(([, a]) => a.type === "place" && a.bounds)).toBe(true);
  });
  await userEvent.click(page.getByRole("button", { name: "Back to setup" }));
  await vi.waitFor(() =>
    expect(browser.send).toHaveBeenCalledWith(expect.any(String), { type: "detach" }),
  );
  expect(setupNeeded()).toBe(true);
  await screen.rerender(<AccountRows mode="settings" />);
  await userEvent.click(screen.getByRole("button", { name: "Set up 1Password" }));
  await expect.element(page.getByRole("button", { name: "Back to Accounts" })).toBeVisible();
  account.employee("second");
  await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
  expect(browser.send).not.toHaveBeenCalledWith(expect.any(String), {
    type: "attach",
    login: "second",
    setup: true,
  });
});
