import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "../theme.css";
import { act, render, stubGlobal } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { createMemoryStorage, type StateStorage } from "../../lib/storage";
import { applyPreviewServerSnapshot, resetPreviewStateForTests } from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { MailText } from "../mail/MailMessageView";
import { ChromeCaptureQueue } from "../chrome-extension/ChromeCaptureQueue";
import type { WorkObject } from "../objects/workObject";
import {
  clearPantherDraftContexts,
  readPantherDraftContextRecords,
} from "../panel/pantherComposerContextStore";
import { usePromotePageToPanel } from "../panel/usePromotePageToPanel";
import { workspaceBrowserRef } from "../panel/workspaceBrowser";
import { TitlecatRecordAction } from "../titlecat-site/TitlecatRecordAction";
import { CompanyRecords } from "./CompanyRecords";
import { ComposerRecordLinks } from "./ComposerRecordLinks";
import { openCommandPalette } from "../../commandPaletteBus";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { CommandPalette } from "../../components/CommandPalette";
import { RecordInspectorHost } from "./RecordInspectorHost";
import { closeRecord, useRecordInspection } from "./recordInspector";

const draft = vi.hoisted(() =>
  vi.fn<
    ({ objects }: { objects: ReadonlyArray<WorkObject>; newThread?: boolean }) => Promise<void>
  >(async () => {}),
);
const chromeSidePanel = vi.hoisted(() =>
  vi.fn<typeof import("../chrome-extension/runtime").chromeSidePanel>().mockReturnValue(null),
);
vi.mock(import("../chrome-extension/runtime"), async (load) => ({
  ...(await load()),
  chromeSidePanel,
}));
vi.mock(import("../panel/useAddItemsToThread"), async (load) => {
  const real = await load();
  return {
    ...real,
    useAddItemsToThread() {
      const attach = real.useAddItemsToThread();
      return async (input) => {
        if (input.composer && !input.newThread) return attach(input);
        await draft(input);
        return scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("new"));
      };
    },
  };
});
vi.mock(import("../../state/session"), async (load) => ({
  ...(await load()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));

function changeAccount(storage: StateStorage, sessionId: string) {
  const key = "panther:titlecat-auth";
  storage.setItem(key, JSON.stringify({ clientId: "test", sessionId, accessToken: "test" }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
}

it("inspects an email link only on demand and returns to the same report after a denied lookup", async () => {
  const site = `https://${TITLECAT_ADMIN_HOSTNAME}`;
  const id = "11bca6ae-1890-4262-b06c-40dcc7b92b11";
  const href = "/mail?mailbox=support&thread=ticket";
  const storage = createMemoryStorage();
  using _storage = stubGlobal("localStorage", storage);
  changeAccount(storage, "reader");
  const requests: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith("/api/item-sessions/query")) return Response.json({ sessions: [] });
    const request = JSON.parse(String(init?.body));
    requests.push(request);
    if (request.path === `/panther-records/commitment/${id}`) {
      return Response.json({
        record: {
          kind: "commitment",
          id,
          title: "File 912",
          related: [{ kind: "document", id: "77", title: "Deed" }],
        },
      });
    }
    return Response.json({ error: "Sensitive message" }, { status: 403 });
  });
  const source = `${site}/title-commitments/${id}/12-oak-st?token=private`;
  await using screen = await render(
    <MailText
      inspectRecords
      text={`Please investigate ${source} and ${source}.\n\n> ${site}/tc/88`}
    />,
    { router: href },
  );
  const trigger = screen.getByRole("button", { name: /Inspect Title commitment/ });
  await expect.element(trigger).toBeVisible();
  const links = screen.getByRole("link", { name: source }).elements();
  expect(links).toHaveLength(2);
  for (const link of links) expect(link.getAttribute("href")).toBe(source);
  expect(requests).toEqual([]);
  await userEvent.click(trigger);
  await expect.element(screen.getByRole("heading", { name: "File 912" })).toBeVisible();
  await userEvent.click(screen.getByRole("link", { name: /Deed/ }));
  await expect.element(screen.getByText(/This record is unavailable/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Back to email" })).toHaveFocus();
  expect(screen.container.textContent).not.toContain("Sensitive message");
  await userEvent.click(screen.getByRole("button", { name: "Back to email" }));
  await expect.element(trigger).toHaveFocus();
  expect(screen.router?.state.location.href).toBe(href);
  await userEvent.click(trigger);
  await expect.element(screen.getByRole("heading", { name: "File 912" })).toBeVisible();
  await act(() => changeAccount(storage, "another-reader"));
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  expect(screen.container.textContent).not.toContain("File 912");
  expect(requests).toEqual([
    { method: "GET", path: `/panther-records/commitment/${id}` },
    { method: "GET", path: "/panther-records/document/77" },
    { method: "GET", path: `/panther-records/commitment/${id}` },
  ]);
});

it("inspects links in the current thread without saving the signed URL to the panel", async () => {
  const thread = scopeThreadRef(EnvironmentId.make("records"), ThreadId.make("inspect"));
  using _thread = {
    [Symbol.dispose]: closeRecord,
  };
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread);
  const url = `https://${TITLECAT_ADMIN_HOSTNAME}/documents/51/viewer?token=private`;
  let prompt = `Review ${url}.`;
  await using screen = await render(
    <ComposerRecordLinks
      threadRef={thread}
      prompt={prompt}
      editPrompt={(edit) => {
        prompt = edit(prompt);
      }}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Replace .* link with the record ID/ }));
  expect(prompt).toBe("Review titlecat-record:document:51.");
  await userEvent.click(screen.getByRole("button", { name: /Inspect Recorded document/ }));
  expect(useRecordInspection.getState()?.target).toEqual({ kind: "document", id: "51" });
  expect(panel().surfaces).toHaveLength(0);
  await screen.rerender(
    <TitlecatRecordAction threadRef={thread} url={`https://example.org/documents/52`} />,
  );
  expect(screen.container.textContent).toBe("");
  await screen.rerender(
    <TitlecatRecordAction
      threadRef={thread}
      url={`https://${TITLECAT_ADMIN_HOSTNAME}/tc/52?token=private`}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Inspect Title commitment/ }));
  expect(useRecordInspection.getState()?.target).toEqual({ kind: "commitment", id: "52" });
  expect(panel().surfaces).toHaveLength(0);
  expect(JSON.stringify(panel())).not.toContain("private");
});

it("adds a clean record reference to the visible draft without reading the record", async () => {
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("review"));
  const target = DraftId.make("review-draft");
  const id = "11bca6ae-1890-4262-b06c-40dcc7b92b11";
  const url = `https://${TITLECAT_ADMIN_HOSTNAME}/title-commitments/${id}/12-oak-st?token=secret#pane`;
  const showTitlecatChromeMenu = vi.fn().mockResolvedValue("cancelled");
  using _bridge = stubGlobal("desktopBridge", { showTitlecatChromeMenu });
  const storage = createMemoryStorage();
  using _storage = stubGlobal("localStorage", storage);
  changeAccount(storage, "reader");
  const panel = useRightPanelStore.getState();
  const drafts = useComposerDraftStore.getState();
  using _restore = {
    [Symbol.dispose]() {
      clearPantherDraftContexts(target);
      clearPantherDraftContexts(thread);
      resetPreviewStateForTests();
      useRightPanelStore.setState(panel);
      useComposerDraftStore.setState(drafts);
      draft.mockClear();
    },
  };
  drafts.setProjectDraftThreadId(
    scopeProjectRef(thread.environmentId, ProjectId.make("project")),
    target,
    { threadId: thread.threadId },
  );
  drafts.setPrompt(target, "Review this.");
  const show = (tabId: string, address = url) => {
    applyPreviewServerSnapshot(thread, {
      threadId: thread.threadId,
      tabId,
      navStatus: { _tag: "Success", url: address, title: "Hidden page title" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    panel.openBrowser(thread, tabId);
  };
  show("file");
  const fetchRecord = vi.fn(async () => Response.json({}, { status: 503 }));
  using _fetch = stubGlobal("fetch", fetchRecord);
  await using screen = await render(<TitlecatRecordAction threadRef={thread} url={url} />, {
    router: `/draft/${target}`,
  });
  const add = screen.getByRole("button", { name: /Add Title commitment/ });
  const chrome = screen.getByRole("button", { name: "Open in Chrome" });
  chrome.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  show("file", url + "2");
  await userEvent.click(chrome);
  expect(showTitlecatChromeMenu).not.toHaveBeenCalled();
  show("file");
  await userEvent.click(chrome);
  expect(showTitlecatChromeMenu.mock.calls).toEqual([[{ kind: "commitment", id }]]);
  show("other", url + "2");
  await userEvent.click(add);
  expect(drafts.getComposerDraft(target)?.prompt).toBe("Review this.");
  show("file");
  await userEvent.click(add);
  await expect.element(add).toBeEnabled();
  const prompt = drafts.getComposerDraft(target)!.prompt;
  expect(prompt).toContain("Review this.");
  const records = readPantherDraftContextRecords(target, prompt);
  const payload = {
    archive: "[private]",
    title: `Title commitment ${id}`,
    body: "",
    id: `titlecat-record:commitment:${id}`,
    link: `https://${TITLECAT_ADMIN_HOSTNAME}/title-commitments/${id}`,
  };
  expect(records).toMatchObject([
    {
      kind: "panther-item",
      payload,
    },
  ]);
  expect(JSON.stringify({ records, prompt })).not.toMatch(
    /oak-st|secret|pane|Hidden page title|Related deed/,
  );
  expect(projectComposerContextForProvider({ text: prompt, records: records ?? [] })).toContain(
    JSON.stringify({ title: payload.title, reference: payload.link, archive: "[private]" }),
  );
  expect(draft).not.toHaveBeenCalled();
  show("file");
  await userEvent.keyboard("{Shift>}");
  await userEvent.click(add);
  await userEvent.keyboard("{/Shift}");
  expect(draft).toHaveBeenCalledWith(expect.objectContaining({ newThread: true }));
  expect(drafts.getComposerDraft(target)?.prompt).toBe(prompt);

  drafts.markDraftThreadPromoting(target, thread);
  drafts.finalizePromotedDraftThread(target);
  drafts.setPrompt(thread, "Check the next version.");
  await act(() => screen.router!.navigate({ href: "/local/review" }));
  await userEvent.click(add);
  await expect.element(add).toBeEnabled();
  const reply = drafts.getComposerDraft(thread)!.prompt;
  expect(reply).toContain("Check the next version.");
  expect(readPantherDraftContextRecords(thread, reply)).toMatchObject([{ payload }]);
  expect(fetchRecord).not.toHaveBeenCalled();
});

it("starts a fresh draft from the standalone website without promoting the signed page", async () => {
  const url = `https://${TITLECAT_ADMIN_HOSTNAME}/documents/51/viewer?token=secret`;
  const storage = createMemoryStorage();
  using _storage = stubGlobal("localStorage", storage);
  changeAccount(storage, "reader");
  const thread = workspaceBrowserRef(EnvironmentId.make("local"));
  const panel = useRightPanelStore.getState();
  const drafts = useComposerDraftStore.getState();
  using _restore = {
    [Symbol.dispose]() {
      resetPreviewStateForTests();
      useRightPanelStore.setState(panel);
      useComposerDraftStore.setState(drafts);
      draft.mockClear();
    },
  };
  panel.openBrowser(thread, "standalone");
  applyPreviewServerSnapshot(thread, {
    threadId: thread.threadId,
    tabId: "standalone",
    navStatus: { _tag: "Success", url, title: "" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  using _fetch = stubGlobal("fetch", async () =>
    Response.json({ record: { kind: "document", id: "51", title: "Deed" } }),
  );
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  function Page() {
    usePromotePageToPanel();
    return <TitlecatRecordAction threadRef={thread} url={url} />;
  }
  await using screen = await render(<Page />, { router: "/titlecat" });
  draft.mockImplementationOnce(async () => {
    drafts.setProjectDraftThreadId(
      scopeProjectRef(thread.environmentId, ProjectId.make("project")),
      DraftId.make("fresh"),
      { threadId: ThreadId.make("new") },
    );
    await screen.router!.navigate({ href: "/draft/fresh" });
  });
  await userEvent.click(screen.getByRole("button", { name: /Add Recorded document/ }));
  await expect.element(screen.getByRole("button", { name: /Add Recorded document/ })).toBeEnabled();
  expect(draft).toHaveBeenCalledWith(
    expect.objectContaining({
      newThread: true,
      objects: [expect.objectContaining({ id: "titlecat-record:document:51" })],
    }),
  );
  expect(JSON.stringify(draft.mock.calls)).not.toContain("secret");
  expect(screen.router?.state.location.pathname).toBe("/draft/fresh");
  expect(open).not.toHaveBeenCalled();
  await act(() => screen.router!.navigate({ href: "/titlecat" }));
  await act(() => screen.router!.navigate({ href: "/draft/fresh" }));
  expect(open).not.toHaveBeenCalled();
  const fresh = scopeThreadRef(thread.environmentId, ThreadId.make("new"));
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, fresh).surfaces,
  ).toMatchObject([{ id: "panther:browser:standalone" }]);
});

it("adds a TitleCat reference from the Chrome inbox without touching the record API", async () => {
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("chrome-review"));
  const target = DraftId.make("chrome-review-draft");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(
    scopeProjectRef(thread.environmentId, ProjectId.make("project")),
    target,
    { threadId: thread.threadId },
  );
  const source = `https://${TITLECAT_ADMIN_HOSTNAME}/tc/51?token=secret`;
  const acknowledge = vi.fn(async () => ({ ok: true }));
  chromeSidePanel.mockReturnValue({
    runtime: { id: "extension", sendMessage: acknowledge },
    windows: { getCurrent: async () => ({ id: 1 }) },
    storage: {
      session: {
        get: async () => ({
          "pantherCapture:1": [
            { id: "capture", kind: "titlecat-record", url: source, newThread: false },
          ],
        }),
        set: async () => {},
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    },
    permissions: { request: async () => true },
  });
  using _restore = {
    [Symbol.dispose]() {
      chromeSidePanel.mockReturnValue(null);
      clearPantherDraftContexts(target);
      useComposerDraftStore.setState(drafts);
    },
  };
  const fetchRecord = vi.fn(async () => Response.json({}, { status: 503 }));
  using _fetch = stubGlobal("fetch", fetchRecord);
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/draft/$draftId",
    component: () => <ChromeCaptureQueue>Draft</ChromeCaptureQueue>,
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [`/draft/${target}`] }),
  });
  // The fixture router supplies the same draft params as the real side panel route.
  await using _screen = await render(<RouterProvider router={router} />, { router: false });
  await vi.waitFor(() =>
    expect(acknowledge).toHaveBeenCalledWith({
      type: "pantherCaptureAck",
      windowId: 1,
      id: "capture",
    }),
  );
  const text = drafts.getComposerDraft(target)!.prompt;
  const records = readPantherDraftContextRecords(target, text)!;
  const projected = projectComposerContextForProvider({ text, records });
  expect(projected).toContain(
    JSON.stringify({
      title: "Title commitment #51",
      reference: `https://${TITLECAT_ADMIN_HOSTNAME}/tc/51`,
    }).slice(0, -1),
  );
  expect(projected).not.toContain("secret");
  expect(fetchRecord).not.toHaveBeenCalled();
});

it("keeps the company filter when moving from recent files to a recording search", async () => {
  const companyId = "55667788-1234-4abc-8000-0123456789ab";
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", accessToken: "test" }),
  );
  using _storage = stubGlobal("localStorage", storage);
  const searches: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (_url: URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    searches.push(body.query);
    const records = body.query.query
      ? [{ kind: "document", id: "87", title: "Mortgage" }]
      : ["31", "32", "33", "34"].map((id) => ({ kind: "commitment", id, title: `File ${id}` }));
    return Response.json({ records, hasMore: false });
  });
  await using screen = await render(<CompanyRecords companyId={companyId} compact />);
  await expect.element(screen.getByText("File 33")).toBeVisible();
  expect(screen.container.textContent).not.toContain("File 34");
  await userEvent.click(screen.getByRole("link", { name: "All files" }));
  expect(screen.router?.state.location.href).toBe(`/crm/companies/${companyId}?tab=files`);
  await screen.rerender(<CompanyRecords companyId={companyId} />);
  await expect.element(screen.getByText("File 34")).toBeVisible();
  const search = screen.getByRole("searchbox", { name: "Search company files" });
  await userEvent.fill(search, "rec:54789");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Mortgage")).toBeVisible();
  await expect.element(search).toHaveFocus();
  expect(searches).toEqual([{ company: companyId }, { company: companyId, query: "rec:54789" }]);
  await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await expect.element(screen.getByText("File 34")).toBeVisible();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
});

it("inspects recordings from Find, attaches only the chosen fields and closes on account change", async () => {
  const record = {
    kind: "document",
    id: "218",
    title: "Deed",
    subtitle: "Reception #123456",
    url: `https://${TITLECAT_ADMIN_HOSTNAME}/documents/218`,
    related: [{ kind: "commitment", id: "731", title: "File 731" }],
    details: [
      { label: "County", value: "Ferry" },
      { label: "Recorded", value: "2026-03-14" },
    ],
  };
  const storage = createMemoryStorage();
  using _storage = stubGlobal("localStorage", storage);
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith("/api/connections")) {
      return Response.json({
        employee: "user@example.test",
        google: { connected: false },
        slack: { connected: false },
      });
    }
    if (url.pathname.endsWith("/api/item-sessions/query")) return Response.json({ sessions: [] });
    const { path } = JSON.parse(String(init?.body));
    if (path === "/panther-records") return Response.json({ records: [record], hasMore: false });
    if (path === "/panther-records/document/218") return Response.json({ record });
    if (path === "/panther-records/commitment/731")
      return Response.json({ record: record.related[0] });
    return Response.json({}, { status: 404 });
  });
  changeAccount(storage, "first");
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  await using _screen = await render(
    <CommandPalette>
      <RecordInspectorHost />
    </CommandPalette>,
  );
  openCommandPalette({ query: "titlecat:" });
  await userEvent.click(page.getByRole("option", { name: /Files and recordings/ }));
  await userEvent.fill(page.getByRole("combobox"), "rec:123456");
  const result = page.getByRole("option", { name: /Deed/ });
  await userEvent.click(result);
  await expect
    .element(page.getByRole("link", { name: "Open in TitleCat" }))
    .toHaveAttribute("href", record.url);
  await userEvent.click(page.getByRole("link", { name: /File 731/ }));
  await expect.element(page.getByRole("heading", { name: "File 731" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Back to record" }));
  await expect.element(page.getByRole("heading", { name: "Deed" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Back to results" }));
  await expect.element(page.getByRole("combobox")).toHaveValue("files: rec:123456");
  await userEvent.click(result);
  await userEvent.click(page.getByRole("button", { name: "Choose fields" }));
  const add = page.getByRole("button", { name: "Add selection to thread" });
  await expect.element(add).toBeDisabled();
  await userEvent.click(page.getByRole("checkbox", { name: "Include Recorded" }));
  await userEvent.click(add);
  expect(draft).toHaveBeenCalledOnce();
  expect(draft.mock.calls[0]?.[0].objects[0]?.fields).toEqual([record.details[1]]);
  expect(JSON.stringify(draft.mock.calls)).not.toMatch(/Deed|Ferry|123456/);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  openCommandPalette({ query: record.url + "?token=private" });
  await userEvent.click(page.getByRole("option", { name: /Recorded document #218/ }));
  await expect.element(page.getByRole("heading", { name: "Deed" })).toBeVisible();
  expect(JSON.stringify(useRecordInspection.getState())).not.toContain("private");
  await act(() => changeAccount(storage, "second"));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(useRecordInspection.getState()).toBeNull();
});
