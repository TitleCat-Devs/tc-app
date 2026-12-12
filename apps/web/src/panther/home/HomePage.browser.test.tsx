import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "../theme.css";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { createMemoryStorage } from "../../lib/storage";
import { isPrivateWorkItem, workObjectPayload } from "../objects/workObject";
import { PantherPanelHostContext, type PantherPanelHost } from "../panel/pantherRouter";
import { cacheKeys, readCache } from "../persistedCache";
import { HomePage } from "./HomePage";
import type { SupportRow } from "./workApi";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("home"));
const auth = "panther:titlecat-auth";
const openDraft = vi.hoisted(() => vi.fn(async () => null));
vi.mock(import("../sessions/newThread"), async (load) => ({
  ...(await load()),
  useOpenPantherDraft: () => openDraft,
}));

function home(attach: PantherPanelHost["attachToThread"], width = 540, href = "/home") {
  return (
    <div style={{ width }} className="flex h-dvh flex-col">
      <PantherPanelHostContext
        value={{
          surfaceId: "test",
          section: "home",
          active: true,
          threadRef: thread,
          composerDraftTarget: thread,
          href,
          navigateHref: () => {},
          setTitle: () => {},
          attachToThread: attach,
        }}
      >
        <HomePage />
      </PantherPanelHostContext>
    </div>
  );
}

function signedInHome() {
  const local = createMemoryStorage();
  const storage = stubGlobal("localStorage", local);
  local.setItem(
    auth,
    JSON.stringify({ clientId: "test", sessionId: "home-test", accessToken: "test" }),
  );
  window.dispatchEvent(new StorageEvent("storage", { key: auth }));
  return {
    signOut() {
      local.removeItem(auth);
      window.dispatchEvent(new StorageEvent("storage", { key: auth }));
    },
    [Symbol.dispose]() {
      if (local.getItem(auth)) this.signOut();
      storage[Symbol.dispose]();
    },
  };
}

const support: SupportRow = {
  id: "ea37ce95-69f8-41dd-85cb-1c56c29967ca",
  threadId: "abc123",
  subject: "Survey correction requested",
  status: "needs_review",
  ownerId: null,
  mine: false,
  version: 1,
  companyId: null,
  awaitingTriageSince: null,
  deliveryIssueAt: null,
  lastInboundAt: null,
  lastMessageAt: null,
  lastOutboundAt: null,
  lastKitAction: null,
  nextActionDue: null,
  resolvedAt: null,
  updatedAt: "2026-09-10T12:00:00Z",
};

it("keeps decisions browsable without starting sessions, protects stale claims and drops remote data on sign-out", async () => {
  using session = signedInHome();
  const issue = {
    id: "fc821a20-e791-44df-a960-712a5f4c52ca",
    kind: "task",
    title: "Verify address",
    staffWide: true,
    input_question: "Which county should we use?",
    people: [{ name: "Unrelated person" }],
    drafts: [{ id: "9d92300b-4513-4f4b-9f31-cf287e629672", to: "team@example.com" }],
  };
  const writes: unknown[] = [];
  let row: SupportRow = { ...support, issueIds: [issue.id] };
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  using _fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const path = url.pathname;
    if (path.endsWith("/api/connections")) {
      return Response.json({
        employee: "team@example.com",
        google: { connected: false },
        slack: { connected: false },
      });
    }
    if (path.endsWith("/api/attention")) {
      const waiting = url.searchParams.get("filter_by") === "waiting";
      return Response.json({
        items: waiting ? [issue] : [issue, { id: "later", kind: "task", title: "Routine task" }],
      });
    }
    if (path.endsWith("/api/crm")) return Response.json({ proposals: [] });
    if (path.endsWith("/api/workspace")) return Response.json({ items: [] });
    if (path.endsWith("/api/sessions/search")) {
      return Response.json({
        sessions: [],
        viewer: "team@example.com",
        total: 2,
        nextCursor: null,
        owners: [],
      });
    }
    if (path.endsWith("/api/work")) {
      return Response.json({ supportEnabled: true, cases: [row], page: 1, hasMore: false });
    }
    if (path.endsWith(`/api/work/support/${support.id}`)) {
      writes.push(JSON.parse(String(init.body)));
      if (row.version === 1) {
        row = { ...row, version: 2, subject: "Revised request" };
        return Response.json({ code: "conflict" }, { status: 409 });
      }
      row = { ...row, mine: true, ownerId: "team@example.com", version: 3 };
      return Response.json({ case: row });
    }
    return Response.json({}, { status: 404 });
  });
  await using screen = await render(home(attach));
  const review = screen.getByRole("link", { name: /Verify address/ });
  await expect.element(review).toHaveAttribute("href", `/crm/drafts/${issue.drafts[0]!.id}`);
  await expect
    .element(screen.getByRole("link", { name: "Review 2 session handovers" }))
    .toHaveAttribute("href", "/sessions?view=handovers");
  const mail = screen.getByRole("link", { name: /Survey correction requested/ });
  await expect.element(mail).toHaveAttribute("href", "/mail?mailbox=support&thread=abc123");
  expect(mail.element().closest("li")).toBe(review.element().closest("li"));
  expect(screen.container.textContent).not.toContain("Support to review");
  const queue = JSON.stringify(readCache("query:home-queue"));
  expect(queue).toContain(issue.title);
  expect(queue).not.toContain("Unrelated person");
  expect(cacheKeys("query:volatile:")).toEqual([]);
  expect(screen.container.textContent).not.toContain("Routine task");
  expect(openDraft).not.toHaveBeenCalled();
  expect(attach).not.toHaveBeenCalled();
  expect(writes).toEqual([]);

  await userEvent.click(screen.getByRole("button", { name: "More actions for Verify address" }));
  await expect
    .element(page.getByRole("menuitem", { name: "Open issue" }))
    .toHaveAttribute("href", `/crm/issues/${issue.id}`);
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Add Verify address to thread" }));
  expect(attach).toHaveBeenCalledOnce();
  const attached = attach.mock.calls[0]![0];
  expect(workObjectPayload(attached.objects[0]!)).toMatchObject({ archive: "[private]" });
  expect(isPrivateWorkItem(attached.links![0]!)).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Claim Survey correction requested" }));
  await userEvent.click(screen.getByRole("button", { name: "Claim Revised request" }));
  await expect.element(screen.getByText("Yours")).toBeVisible();
  expect(writes).toEqual([
    { action: "claim", version: 1 },
    { action: "claim", version: 2 },
  ]);

  await userEvent.click(screen.getByRole("button", { name: "Filter Needs you" }));
  await userEvent.fill(screen.getByRole("searchbox"), "county");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(review).toHaveFocus();
  expect(screen.container.textContent).toContain("Revised request");
  await userEvent.fill(screen.getByRole("searchbox"), "Revised");
  await expect.element(review).toBeVisible();
  await userEvent.fill(screen.getByRole("searchbox"), "unknown");
  expect(screen.container.textContent).not.toContain("Revised request");

  await act(() => session.signOut());
  const start = screen.getByRole("button", { name: "Start a thread" });
  await expect.element(start).toBeVisible();
  expect(screen.container.textContent).not.toContain("Verify address");
  expect(screen.getByRole("searchbox").elements()).toHaveLength(0);
  await userEvent.click(start);
  expect(openDraft).toHaveBeenCalledOnce();
});

it("keeps cases without support-visible mail actionable without opening unavailable messages", async () => {
  using _session = signedInHome();
  const imported = { ...support, hasSupportThread: false };
  const issueId = "fc821a20-e791-44df-a960-712a5f4c52ca";
  const companyId = "2658264b-5ed0-4889-8467-6bd90c6ddba3";
  using _fetch = stubGlobal("fetch", async (url: URL) => {
    if (url.pathname.endsWith("/api/attention")) return Response.json({ items: [] });
    if (url.pathname.endsWith("/api/work")) {
      return Response.json({
        supportEnabled: true,
        cases: [
          { ...imported, issueIds: [issueId], companyId },
          { ...imported, id: "company", subject: "Legacy order", companyId },
          {
            ...imported,
            id: "orphan",
            subject: "Bounced request",
            mine: true,
            ownerId: "team@example.com",
            status: "resolved",
            deliveryIssueAt: "2026-09-10T12:05:00Z",
            awaitingTriageSince: "2026-09-10T12:04:00Z",
          },
        ],
        page: 1,
        hasMore: false,
      });
    }
    return Response.json({}, { status: 404 });
  });
  await using screen = await render(home(vi.fn(), 540, "/home?view=activity"));
  await expect
    .element(screen.getByRole("link", { name: /Survey correction requested/ }))
    .toHaveAttribute("href", `/crm/issues/${issueId}`);
  await expect
    .element(screen.getByRole("link", { name: /Legacy order/ }))
    .toHaveAttribute("href", `/crm/companies/${companyId}`);
  expect(screen.getByRole("link", { name: /Bounced request/ }).elements()).toHaveLength(0);
  await expect.element(screen.getByText("No support email")).toBeVisible();
  await expect.element(screen.getByText("Delivery issue")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Case actions for Bounced request" }));
  await expect.element(page.getByRole("menuitem", { name: "Reopen" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Keep resolved" }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
});

it("pages session requests alongside handovers without reading private exchanges or persisting titles", async () => {
  using _session = signedInHome();
  const viewer = "team@example.com";
  const question = {
    id: `question:${"a".repeat(32)}`,
    sessionId: `panther:${"b".repeat(32)}`,
    title: "Record correction",
    owner: viewer,
    asker: "colleague@example.com",
    status: "open",
    unread: false,
    version: 1,
    sessionVersion: 1,
    createdAt: support.updatedAt,
    updatedAt: support.updatedAt,
  };
  const reply = {
    ...question,
    id: `question:${"c".repeat(32)}`,
    title: "Address clarification",
    owner: question.asker,
    asker: viewer,
    status: "answered",
    unread: true,
  };
  const requests: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/api/crm")) return Response.json({ proposals: [] });
    if (url.pathname.endsWith("/api/attention") || url.pathname.endsWith("/api/workspace"))
      return Response.json({ items: [] });
    if (url.pathname.endsWith("/api/sessions/search"))
      return Response.json({
        sessions: [
          {
            id: question.sessionId,
            title: "Verify the filing",
            owner: question.asker,
            author: question.asker,
            source: "panther",
            tool: "panther",
            mine: false,
            status: "idle",
            offeredTo: viewer,
            version: 1,
            messageCount: 1,
            indexing: false,
            following: false,
            canRevoke: false,
            updatedAt: support.updatedAt,
          },
        ],
        viewer,
        total: 1,
        nextCursor: null,
        owners: [],
      });
    if (url.pathname.endsWith("/api/sessions/questions")) {
      const body = JSON.parse(String(init.body)) as { cursor: number };
      requests.push(body);
      return Response.json({
        viewer,
        total: 2,
        questions: [body.cursor === 0 ? question : reply],
        nextCursor: body.cursor === 0 ? 8 : null,
      });
    }
    return Response.json({}, { status: 404 });
  });
  await using screen = await render(home(vi.fn(), 320));
  const answer = screen.getByRole("link", { name: /Answer.*Record correction/ });
  await expect
    .element(answer)
    .toHaveAttribute(
      "href",
      `/sessions?session=${encodeURIComponent(question.sessionId)}&question=${encodeURIComponent(question.id)}`,
    );
  await expect
    .element(screen.getByRole("link", { name: /Review handover.*Verify the filing.*colleague/ }))
    .toHaveAttribute(
      "href",
      `/sessions?view=handovers&session=${encodeURIComponent(question.sessionId)}`,
    );
  expect(requests).toEqual([{ cursor: 0, limit: 3 }]);
  await userEvent.click(screen.getByRole("button", { name: "Next" }));
  await expect
    .element(screen.getByRole("link", { name: /Read.*Address clarification/ }))
    .toHaveAttribute(
      "href",
      `/sessions?session=${encodeURIComponent(reply.sessionId)}&question=${encodeURIComponent(reply.id)}`,
    );
  await userEvent.click(screen.getByRole("button", { name: "Previous" }));
  await expect.element(answer).toBeVisible();
  expect(requests).toEqual([
    { cursor: 0, limit: 3 },
    { cursor: 8, limit: 3 },
  ]);
  expect(cacheKeys("query:volatile:")).toEqual([]);
  expect(screen.container.textContent).not.toContain("No decisions due");
});

it("preserves CRM paging and partial results when work and handovers are unavailable on an older server", async () => {
  using _session = signedInHome();
  const cursors: string[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL) => {
    if (url.pathname.endsWith("/api/crm")) return Response.json({ proposals: [] });
    if (url.pathname.endsWith("/api/workspace")) return Response.json({ items: [] });
    if (url.pathname.endsWith("/api/attention")) {
      if (url.searchParams.get("filter_by") === "waiting") {
        return Response.json({ items: [], complete: false });
      }
      const cursor = url.searchParams.get("cursor")!;
      cursors.push(cursor);
      return Response.json({
        items: [{ id: cursor, kind: "task", title: `Priority item ${cursor}`, priority: 1 }],
        next_cursor: cursor === "0" ? 7 : null,
      });
    }
    return Response.json({}, { status: 404 });
  });
  await using screen = await render(home(vi.fn()));
  await expect.element(screen.getByText("Priority item 0")).toBeVisible();
  await expect.element(screen.getByText("Some CRM items couldn’t be loaded.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Next" }));
  await expect.element(screen.getByText("Priority item 7")).toBeVisible();
  expect(cursors).toEqual(["0", "7"]);
  expect(screen.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "Previous" }));
  await expect.element(screen.getByText("Priority item 0")).toBeVisible();
});

it("keeps cases under active triage in Running and shares the read with Automations", async () => {
  using _timers = fakeTimers({ now: Date.parse(support.updatedAt) + 15 * 60_000 - 1_000 });
  using _session = signedInHome();
  const reads: string[] = [];
  let attentionReads = 0;
  const active = {
    ...support,
    observedVersion: support.version,
    observedAt: support.updatedAt,
  };
  const check = { ...active, state: "running", lastCheckAt: null, nextCheckAt: null, attempts: 1 };
  using _fetch = stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/api/crm")) return Response.json({ proposals: [] });
    if (url.pathname.endsWith("/api/attention") || url.pathname.endsWith("/api/workspace"))
      return Response.json({ items: [] });
    if (url.pathname.endsWith("/api/work")) {
      attentionReads++;
      return Response.json({
        supportEnabled: true,
        cases: [active],
        inProgressIds: [support.id],
        page: 1,
        hasMore: false,
      });
    }
    if (url.pathname.endsWith("/api/work/automation")) {
      reads.push(init.method ?? "GET");
      return Response.json({
        supportEnabled: true,
        hasMore: true,
        automation: {
          enabled: true,
          state: "running",
          lastCheckAt: null,
          nextCheckAt: null,
          pendingCount: 1,
          readyCount: 0,
          retryingCount: 0,
          cases: [check, { ...check, id: "stale", subject: "Unconfirmed newer reply", version: 2 }],
        },
      });
    }
    return Response.json({}, { status: 404 });
  });
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  await using screen = await render(home(attach));
  await expect
    .element(screen.getByRole("link", { name: "Kit is checking a support case" }))
    .toHaveAttribute("href", "/home?view=running");
  expect(screen.container.textContent).not.toContain(support.subject);
  expect(reads).toEqual([]);
  await screen.rerender(home(attach, 320, "/home?view=running"));
  await expect.element(screen.getByText(support.subject)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Unconfirmed newer reply");
  expect(screen.container.textContent).toContain("100 open cases");
  expect(screen.container.textContent).not.toContain("None of your threads are running");
  await screen.rerender(home(attach, 760, "/home?view=automations"));
  await expect.element(screen.getByText("Kit support triage")).toBeVisible();
  await screen.rerender(home(attach));
  expect(screen.container.textContent).not.toContain(support.subject);
  await act(() => vi.advanceTimersByTime(1_000));
  await expect.element(screen.getByText(support.subject)).toBeVisible();
  expect(attentionReads).toBe(1);
  expect(reads).toEqual(["GET"]);
  expect(attach).not.toHaveBeenCalled();
});

it("keeps paused cases actionable, showing the reason only for the current case version", async () => {
  using _timers = fakeTimers({ now: Date.parse(support.updatedAt) + 15 * 60_000 - 1_000 });
  using _session = signedInHome();
  const held = {
    ...support,
    observedVersion: support.version,
    observedAt: support.updatedAt,
    holdReason: "no_progress",
    attempts: 3,
  };
  const cases = [
    held,
    {
      ...held,
      id: "invalid",
      subject: "Missing report",
      holdReason: "invalid_checkpoint",
      attempts: 0,
    },
    { ...held, id: "new", subject: "Updated case", version: 2 },
  ];
  using _fetch = stubGlobal("fetch", async (url: URL) => {
    if (url.pathname.endsWith("/api/crm")) return Response.json({ proposals: [] });
    if (url.pathname.endsWith("/api/attention") || url.pathname.endsWith("/api/workspace"))
      return Response.json({ items: [] });
    if (url.pathname.endsWith("/api/work"))
      return Response.json({
        supportEnabled: true,
        cases,
        page: 1,
        hasMore: false,
        inProgressIds: [held.id],
      });
    if (url.pathname.endsWith("/api/work/automation")) {
      return Response.json({
        supportEnabled: true,
        automation: {
          enabled: true,
          state: "idle",
          lastCheckAt: support.updatedAt,
          nextCheckAt: null,
          pendingCount: 2,
          readyCount: 0,
          retryingCount: 0,
          heldCount: 2,
          cases: cases.map((item) => ({
            ...item,
            state: "held",
            lastCheckAt: support.updatedAt,
            nextCheckAt: null,
          })),
        },
      });
    }
    return Response.json({}, { status: 404 });
  });
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  await using screen = await render(home(attach, 320));
  const paused = screen.getByText(/Kit paused after 3 attempts without progress/);
  await expect.element(paused).toBeVisible();
  await expect.element(screen.getByText(/couldn’t read its saved progress/)).toBeVisible();
  await expect.element(screen.getByText("Updated case")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Claim Survey correction requested" }))
    .toBeVisible();
  await screen.rerender(home(attach, 320, "/home?view=running"));
  await expect.element(screen.getByText("None of your threads are running.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Kit paused");
  await screen.rerender(home(attach, 760, "/home?view=automations"));
  await expect.element(screen.getByText("2 pending (2 paused)", { exact: false })).toBeVisible();
  await expect.element(paused).toBeVisible();
  await screen.rerender(home(attach));
  await act(() => vi.advanceTimersByTime(1_000));
  expect(screen.container.textContent).not.toContain("Kit paused");
  await expect.element(screen.getByText(support.subject)).toBeVisible();
});
