import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import "../theme.css";
import { act, render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../../components/ConfirmDialogHost";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import {
  clearPantherDraftContexts,
  readPantherDraftContextRecords,
} from "../panel/pantherComposerContextStore";
import { createMemoryStorage } from "../../lib/storage";
import { isMacPlatform } from "../../lib/utils";
import { useQuietThreadProjection } from "../../state/entities";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { CheckpointExcerpts } from "../capture/CheckpointExcerpts";
import {
  confirmedTeamShare,
  isPrivateWithdrawalPending,
  makeItemSessionPrivate,
} from "../links/itemSessionsStore";
import { workObjectRecord } from "../objects/workObject";
import { PantherPanelHostContext } from "../panel/pantherRouter";
import { PantherAccess } from "../connections/PantherAccess";
import { completeTitlecatSignIn } from "../titlecat/titlecatAdmin";
import { ShareCheckpoint } from "./CheckpointEditor";
import { estimateFreshTokens, handoverSource, sessionContext } from "./teamSessions";
import { TeamSessionsPage } from "./TeamSessionsPage";
import type { TeamQuestion, TeamSession } from "./teamSessionsApi";
import { refreshTeamThreads } from "./useSessionQuery";

vi.mock("../sessions/sessionProject", () => ({
  useSessionProject: () => ({
    ref: null,
    destination: "General",
    getProject: async () => ({ id: "team-drafts", environmentId: "test-machine" }),
  }),
}));

vi.mock(import("../../state/entities"), async (load) => ({
  ...(await load()),
  useQuietThreadProjection: vi.fn(() => null),
}));
vi.mock(import("../../state/session"), async (load) => ({
  ...(await load()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("../capture/usePrivatePantherThread"), async (load) => ({
  ...(await load()),
  canSharePantherThread: () => true,
}));

it("keeps a team deep link behind the workspace sign-in and returns to it after approval", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  using _session = stubGlobal("sessionStorage", createMemoryStorage());
  const href = "/sessions?session=thread%3A" + "b".repeat(32);
  await using screen = await render(
    <PantherAccess>
      <TeamSessionsPage />
    </PantherAccess>,
    { router: href },
  );
  const openExternal = vi.fn(async (_url: string) => true);
  using _bridge = stubGlobal("desktopBridge", {
    openExternal,
    getLocalEnvironmentEnabled: () => true,
  });
  using _fetch = stubGlobal("fetch", async (url: string) =>
    Response.json(url.endsWith("/register") ? { client_id: "desktop" } : { access_token: "test" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Sign in with TitleCat" }));
  await expect.element(screen.getByRole("button", { name: "Reopen sign-in" })).toBeVisible();
  const state = new URL(openExternal.mock.lastCall![0]).searchParams.get("state")!;
  await screen.unmount();
  const target = await completeTitlecatSignIn(new URLSearchParams({ state, code: "ok" }));
  expect(target).toBe(href);
});

it("requires fresh consent after edits and clears the pending checkpoint when the employee changes", async () => {
  const owner = "lee@example.test";
  const session: TeamSession = {
    id: `panther:${"f".repeat(32)}`,
    title: "Check the queue",
    source: "panther",
    owner,
    author: owner,
    status: "working",
    tool: "panther",
    following: false,
    mine: true,
    offeredTo: null,
    canRevoke: true,
    messageCount: 1,
    updatedAt: "2026-10-12T12:00:00Z",
    version: 3,
    indexing: false,
  };
  const local = createMemoryStorage();
  using _storage = stubGlobal("localStorage", local);
  const writes: string[] = [];
  let employee = owner;
  using _fetch = stubGlobal("fetch", async (url: URL) => {
    const path = url.pathname;
    if (path.endsWith("/api/connections")) {
      return Response.json({ employee, google: { connected: false }, slack: { connected: false } });
    }
    if (path.endsWith("/api/sessions/search")) {
      return Response.json({
        sessions: [session],
        owners: [owner],
        total: 1,
        viewer: employee,
        nextCursor: null,
      });
    }
    if (path.endsWith("/api/sessions/read")) {
      if (employee !== owner) return Response.json({ code: "unavailable" }, { status: 400 });
      return Response.json({
        session,
        viewer: owner,
        messages: [],
        checkpoint: "Request queued.",
        nextCursor: null,
      });
    }
    if (path.includes("/api/sessions/")) writes.push(path);
    return Response.json({}, { status: 404 });
  });
  const signIn = (email: string) => {
    employee = email;
    const key = "panther:titlecat-auth";
    local.setItem(key, JSON.stringify({ clientId: "test", sessionId: email, accessToken: "test" }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  signIn(owner);
  await using screen = await render(<TeamSessionsPage />, { router: "/sessions" });
  await userEvent.fill(
    screen.getByRole("searchbox", { name: "Search sessions" }),
    "customer-lookup",
  );
  await userEvent.click(screen.getByRole("button", { name: "Search", exact: true }));
  await userEvent.click(screen.getByRole("link", { name: /Check the queue/ }));
  await userEvent.click(screen.getByRole("button", { name: "Update or hand over" }));
  expect(screen.router!.state.location.href).not.toContain("customer-lookup");

  const body = page.getByRole("textbox", { name: "Checkpoint note" });
  const approval = page.getByRole("checkbox", { name: /I reviewed/ });
  const save = page.getByRole("button", { name: "Save changes" });
  await userEvent.fill(body, "Replacement queued.");
  await userEvent.click(approval);
  await expect.element(save).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: "Add handover template" }));
  await expect.element(approval).not.toBeChecked();
  await expect
    .element(body)
    .toHaveValue(
      "Replacement queued.\n\nOutcome\n\nEvidence\n\nOutstanding work\n\nActions to verify before retrying\n",
    );
  await userEvent.click(page.getByRole("button", { name: "Remove template" }));
  await expect.element(body).toHaveValue("Replacement queued.");
  await userEvent.click(approval);
  await userEvent.fill(body, "New, unreviewed content");
  await expect.element(approval).not.toBeChecked();
  await expect.element(save).toBeDisabled();
  await userEvent.click(approval);
  await userEvent.click(page.getByRole("checkbox", { name: "Offer a handover" }));
  await expect.element(approval).not.toBeChecked();
  await userEvent.fill(page.getByRole("combobox", { name: "Teammate email" }), "sam@example.test");
  await userEvent.click(approval);
  await userEvent.fill(page.getByRole("combobox", { name: "Teammate email" }), "alex@example.test");
  await expect.element(approval).not.toBeChecked();
  await act(() => signIn("alex@example.test"));
  await expect.element(screen.getByText(/session is unavailable/)).toBeVisible();
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(document.body.textContent).not.toContain("New, unreviewed content");
  await userEvent.click(screen.getByRole("link", { name: "Team sessions" }));
  await expect.element(screen.getByRole("searchbox", { name: "Search sessions" })).toHaveValue("");
  expect(writes).toEqual([]);
});

it.each(["exchange", "summary"])(
  "opens only the reviewed %s in an unsent draft and leaves the previous draft intact",
  async (mode) => {
    const local = createMemoryStorage();
    local.setItem(
      "panther:titlecat-auth",
      JSON.stringify({ clientId: "test", accessToken: "test" }),
    );
    using _storage = stubGlobal("localStorage", local);
    const viewer = "sam@example.test";
    const owner = "lee@example.test";
    const session: TeamSession = {
      id: `archive:${"f".repeat(64)}`,
      title: "Find the order",
      source: "archive",
      owner,
      author: owner,
      status: "idle",
      tool: "codex",
      following: false,
      mine: false,
      offeredTo: null,
      canRevoke: false,
      messageCount: 4000,
      updatedAt: "2026-10-12T12:00:00Z",
      version: 0,
      indexing: false,
    };
    const writes: string[] = [];
    const prompt = {
      id: "11109999",
      role: "user",
      text: "Where is my order?",
      timestamp: null,
      truncated: false,
    };
    const answer = { ...prompt, id: "11110000", role: "assistant", text: "Last visible answer" };
    const original = mode === "summary" ? [prompt] : [prompt, answer];
    let latestMessages = original;
    let latestViewer = viewer;
    let failed = false;
    const latestReads: unknown[] = [];
    using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
      const path = url.pathname;
      if (path.endsWith("/api/sessions/read")) {
        const body = JSON.parse(String(init?.body));
        const latest = body.latest === true;
        if (latest) {
          latestReads.push(body);
          if (failed) return Response.json({}, { status: 503 });
        }
        return Response.json({
          session: latest && mode === "summary" ? { ...session, indexing: true } : session,
          viewer: latest ? latestViewer : viewer,
          checkpoint: null,
          nextCursor: body.endingAt === "latest" ? 9_543_210 : null,
          messages: latest
            ? latestMessages
            : body.endingAt === 9_543_210
              ? [
                  { ...answer, id: "1", text: "Early unselected history" },
                  { ...answer, id: "2", text: "<pending>" },
                  { ...answer, id: "3", text: "![Receipt](https://media.invalid/image.png)" },
                  {
                    ...answer,
                    id: "4",
                    text: '<video src="https://media.invalid/video.mp4"></video>',
                  },
                ]
              : [prompt, { ...answer, text: "**Last visible answer**" }],
        });
      }
      if (path.endsWith("/api/sessions/search")) {
        return Response.json({
          sessions: [session],
          owners: [owner],
          viewer,
          total: 1,
          nextCursor: null,
        });
      }
      if (path.includes("/api/sessions/") || path.endsWith("/api/item-sessions")) writes.push(path);
      return Response.json({}, { status: 404 });
    });
    const project = scopeProjectRef(
      EnvironmentId.make("test-machine"),
      ProjectId.make("team-drafts"),
    );
    const old = DraftId.make("old");
    const drafts = useComposerDraftStore.getState();
    using _drafts = {
      [Symbol.dispose]: () => {
        const opened = drafts.getDraftSessionByProjectRef(project);
        if (opened) clearPantherDraftContexts(opened.draftId);
        useComposerDraftStore.setState(drafts, true);
      },
    };
    drafts.setProjectDraftThreadId(project, old);
    drafts.setPrompt(old, "Keep my current work");
    await using screen = await render(
      <div className="flex h-[740px] flex-col">
        <TeamSessionsPage />
      </div>,
      {
        router: `/sessions?session=${session.id}`,
      },
    );
    await expect.element(screen.getByText("Last visible answer")).toBeVisible();
    expect(
      screen.getByText("Where is my order?").element().closest('[data-message-role="user"]'),
    ).not.toBeNull();
    expect(
      screen
        .getByText("Last visible answer")
        .element()
        .closest('[data-message-role="assistant"] strong'),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Use excerpt" }).query()).toBeNull();
    expect(screen.getByRole("heading", { name: owner }).query()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Load earlier turns" }));
    await expect.element(screen.getByText("Early unselected history")).toBeVisible();
    await expect.element(screen.getByText("<pending>")).toBeVisible();
    await expect.element(screen.getByText("[Receipt]")).toBeVisible();
    expect(
      document.querySelector("[data-message-role] :is(img, audio, video, iframe)[src]"),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Load earlier turns" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Ask owner" }).query()).toBeNull();
    const edit = page.getByRole("textbox", { name: "Context to attach" });
    const open = page.getByRole("button", { name: "Open unsent draft" });
    const reviewed =
      mode === "exchange"
        ? "User: Where is my order?\n\nAssistant: It shipped."
        : "Only the reviewed summary";
    const continueButton = screen.getByRole("button", { name: "Continue in new thread" });
    if (mode === "summary") {
      await userEvent.click(continueButton);
      await expect.element(edit).toHaveValue("User: Where is my order?");
      await expect.element(page.getByText(/No reply is available/)).toBeVisible();
      await expect.element(page.getByText(/archive may be incomplete/)).toBeVisible();
      await userEvent.click(page.getByRole("button", { name: "My summary" }));
      await expect.element(open).toBeDisabled();
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "Large summary. ".repeat(1_000));
      const paste = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      await act(() => {
        edit.element().dispatchEvent(paste);
      });
      expect(paste.defaultPrevented).toBe(true);
      await expect.element(page.getByText(/Nothing was pasted/)).toBeVisible();
      await userEvent.fill(edit, reviewed);
    } else {
      expect(latestReads).toEqual([]);
      failed = true;
      await userEvent.click(continueButton);
      await expect.element(page.getByText(/Couldn’t load the latest/)).toBeVisible();
      await expect.element(open).toBeDisabled();
      expect(latestReads).toEqual([{ id: session.id, latest: true, limit: 20 }]);
      failed = false;
      await userEvent.click(page.getByRole("button", { name: "Try again" }));
      const snapshot = "User: Where is my order?\n\nAssistant: Last visible answer";
      await expect.element(edit).toHaveValue(snapshot);
      const cost = (text: string) =>
        `About ${estimateFreshTokens(session, text).toLocaleString()} fresh input tokens`;
      await expect.element(page.getByText(cost(snapshot))).toBeVisible();
      await userEvent.fill(edit, reviewed);
      await expect.element(page.getByText(cost(reviewed))).toBeVisible();
      await userEvent.click(page.getByRole("button", { name: "My summary" }));
      await expect.element(edit).toHaveValue("");
      await userEvent.fill(edit, "Separate notes");
      await userEvent.click(page.getByRole("button", { name: "Latest exchange" }));
      await expect.element(edit).toHaveValue(reviewed);

      latestMessages = [{ ...prompt, text: "Changed request" }, answer];
      await userEvent.click(open);
      await expect.element(page.getByText(/session changed/)).toBeVisible();
      expect(drafts.getDraftSessionByProjectRef(project)?.draftId).toBe(old);
      latestMessages = original;
      failed = true;
      await userEvent.click(open);
      await expect.element(page.getByText(/Check access/)).toBeVisible();
      failed = false;
      latestViewer = owner;
      await userEvent.click(open);
      await expect.element(page.getByText(/session changed/)).toBeVisible();
      await expect.element(edit).toHaveValue(reviewed);
      latestViewer = viewer;
    }
    expect(drafts.getDraftSessionByProjectRef(project)?.draftId).toBe(old);
    await userEvent.click(open);
    await vi.waitFor(() => {
      const opened = drafts.getDraftSessionByProjectRef(project);
      expect(opened?.draftId).not.toBe(old);
      const prompt = drafts.getComposerDraft(opened!.draftId)?.prompt ?? "";
      const records = readPantherDraftContextRecords(opened!.draftId, prompt);
      if (!records) throw new Error("Missing session attachment");
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        kind: "panther-item",
        label: "Session",
        payload: { kind: "team-session", body: reviewed, archive: "[private]" },
      });
      expect(prompt).not.toContain(session.title);
      expect(JSON.stringify({ records, prompt })).not.toMatch(
        /unselected history|Last visible answer|Separate notes|Changed request/,
      );
    });
    expect(drafts.getComposerDraft(old)?.prompt).toBe("Keep my current work");
    expect(writes).toEqual([]);
  },
);

it("requires a fresh handover review after a competing update without starting a draft or running work", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const viewer = "sam@example.test";
  const owner = "lee@example.test";
  let session: TeamSession = {
    id: `panther:${"5".repeat(32)}`,
    title: "Verify the order",
    source: "panther",
    owner,
    author: owner,
    status: "working",
    tool: "panther",
    following: false,
    mine: false,
    offeredTo: viewer,
    canRevoke: false,
    messageCount: 1,
    updatedAt: "2026-10-12T12:00:00Z",
    version: 3,
    indexing: false,
  };
  const writes: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const path = url.pathname;
    if (path.endsWith("/api/sessions/read")) {
      return Response.json({
        session,
        viewer,
        checkpoint: session.version === 3 ? "Original task." : "Revised task.",
        nextCursor: null,
        messages: [],
      });
    }
    if (path.endsWith("/api/sessions/takeover")) {
      writes.push(JSON.parse(String(init?.body)));
      if (session.version === 3) {
        session = { ...session, version: 4 };
        return Response.json({ code: "conflict" }, { status: 400 });
      }
      session = {
        ...session,
        owner: viewer,
        offeredTo: null,
        mine: true,
        canRevoke: true,
        status: "idle",
        version: 5,
      };
      return Response.json({
        session,
        viewer,
        messages: [],
        nextCursor: null,
        checkpoint: "Revised task.",
      });
    }
    if (path.includes("/api/sessions/")) writes.push(path);
    return Response.json({}, { status: 404 });
  });
  const href = `/sessions?view=handovers&session=${session.id}`;
  const previousDrafts = useComposerDraftStore.getState().listDraftThreadKeys();
  await using screen = await render(<TeamSessionsPage />, { router: href });
  const open = screen.getByRole("button", { name: "Review handover" });
  const accept = page.getByRole("button", { name: "Accept only" });
  await expect.element(page.getByRole("dialog").getByText("Original task.")).toBeVisible();
  await expect.element(page.getByRole("dialog").getByText(session.title)).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/Check pending actions before retrying/)).toBeVisible();
  expect(writes).toEqual([]);
  await userEvent.click(accept);
  await expect.element(screen.getByText("Revised task.")).toBeVisible();
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(writes).toEqual([{ id: session.id, version: 3 }]);
  await userEvent.click(open);
  await expect.element(page.getByRole("dialog").getByText("Revised task.")).toBeVisible();
  await userEvent.click(accept);
  await expect.element(screen.getByText(/Owned by you/)).toBeVisible();
  expect(writes).toEqual([
    { id: session.id, version: 3 },
    { id: session.id, version: 4 },
  ]);
  expect(useComposerDraftStore.getState().listDraftThreadKeys()).toEqual(previousDrafts);
  expect(screen.router!.state.location.pathname).toBe("/sessions");
});

const sender = "sam@example.test";
const recipient = "lee@example.test";
const shared: TeamSession = {
  id: `panther:${"5".repeat(32)}`,
  title: "Verify the order",
  source: "panther",
  owner: recipient,
  author: recipient,
  status: "working",
  tool: "panther",
  following: false,
  mine: false,
  offeredTo: sender,
  canRevoke: false,
  messageCount: 1,
  updatedAt: "2026-10-12T12:00:00Z",
  version: 3,
  indexing: false,
};
const queued: TeamQuestion = {
  id: `question:${"4".repeat(32)}`,
  sessionId: shared.id,
  title: shared.title,
  asker: sender,
  owner: recipient,
  question: "Was the notification delivered?",
  answer: null,
  unread: false,
  status: "open",
  version: 1,
  sessionVersion: 2,
  createdAt: shared.updatedAt,
  updatedAt: shared.updatedAt,
};
const sessionLink = `/sessions?session=${encodeURIComponent(shared.id)}`;
const questionLink = `${sessionLink}&question=${encodeURIComponent(queued.id)}`;
const encodeSnapshot = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2ThreadStreamItem));
const encodeHistory = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));

it("rechecks withdrawn conversations before showing them again after browsing handovers", async () => {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", accessToken: "test" }),
  );
  using _storage = stubGlobal("localStorage", storage);
  const conversation: TeamSession = {
    ...shared,
    source: "thread",
    id: "thread:" + "6".repeat(32),
    tool: "panther",
    offeredTo: null,
    completed: true,
    omitted: 0,
  };
  const empty = { sessions: [], viewer: sender, owners: [recipient], nextCursor: null, total: 0 };
  const pending = Promise.withResolvers<Response>();
  let withdrawn = false;
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (!url.pathname.endsWith("/api/sessions/search")) return new Response(null, { status: 404 });
    if (JSON.parse(String(init?.body)).source !== "thread") return Response.json(empty);
    if (withdrawn) return pending.promise;
    return Response.json({ ...empty, sessions: [conversation], total: 1 });
  });
  await using screen = await render(<TeamSessionsPage />, { router: "/sessions" });
  const title = screen.getByText(conversation.title);
  await expect.element(title).toBeVisible();
  await userEvent.click(screen.getByRole("radio", { name: "Handovers" }));
  await expect.element(screen.getByText("No matching sessions")).toBeVisible();
  withdrawn = true;
  await userEvent.click(screen.getByRole("radio", { name: "All", exact: true }));
  await expect.element(screen.getByRole("radio", { name: "All", exact: true })).toBeChecked();
  expect(title.query()).toBeNull();
  pending.resolve(Response.json(empty));
  await expect.element(screen.getByText("No threads yet")).toBeVisible();
});

it("replays the native timeline offline, follows a returning owner and drops saved files on withdrawal", async () => {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", accessToken: "test" }),
  );
  using _storage = stubGlobal("localStorage", storage);
  const id = "thread:" + "2".repeat(32);
  const { threadId, visibleTurnItems: rows } = makeStreamingTimelineFixture();
  const projection = makeThreadProjectionFixture();
  const prompt = rows[3]!.item;
  const tool = rows[4]!.item;
  const reply = rows[5]!.item;
  if (
    prompt.type !== "user_message" ||
    tool.type !== "dynamic_tool" ||
    reply.type !== "assistant_message"
  )
    throw new Error("Missing timeline fixture");
  const attachmentId = "streaming-thread-9f293217-5eaf-44ab-9c22-bbe878bfd3c0-html";
  const imageId = "b".repeat(32);
  const savedPath = "/tmp/generated_images/demo/ig_" + imageId + ".png";
  const itemId = TurnItemId.make("generate-preview");
  const questionId = TurnItemId.make("receipt-question");
  const requestId = RuntimeRequestId.make("receipt");
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    ),
    (c) => c.charCodeAt(0),
  );
  const receipt = {
    type: "image" as const,
    id: "streaming-thread-837577af-9716-4251-94ae-a7db5d7d29a6-png",
    name: "receipt.png",
    sizeBytes: png.length,
    mimeType: "image/png",
  };
  const file = {
    type: "file" as const,
    id: "streaming-thread-837577af-9716-4251-94ae-a7db5d7d29a6-txt",
    name: "totals.txt",
    sizeBytes: 4,
    mimeType: "text/plain",
  };
  const snapshot = (sequence: number, text: string, historyCursor = "earlier") =>
    encodeSnapshot({
      kind: "snapshot",
      snapshotSequence: sequence,
      historyCursor,
      hasMoreHistory: true,
      projection: {
        ...projection,
        thread: { ...projection.thread, id: threadId },
        visibleTurnItems: [
          { ...rows[3]!, item: prompt },
          {
            ...rows[4]!,
            sourceItemId: questionId,
            item: {
              ...tool,
              id: questionId,
              type: "user_input_request",
              requestId,
              questions: [],
              questionAnswer: {
                requestId,
                questionTextById: { receipt: "Which receipt?" },
                answers: { receipt: "The attached one" },
                attachmentsByQuestionId: { receipt: [receipt, file] },
              },
            },
          },
          {
            ...rows[4]!,
            item: {
              ...tool,
              ordinal: 7,
              toolName: "html_render",
              output: { htmlRender: { attachmentId, title: "Report", height: 150 } },
            },
          },
          {
            ...rows[4]!,
            sourceItemId: itemId,
            item: {
              ...tool,
              id: itemId,
              ordinal: 8,
              toolName: "image_gen.imagegen",
              output: { status: "completed", savedPath },
            },
          },
          {
            ...rows[5]!,
            item: {
              ...reply,
              ordinal: 9,
              text:
                text + "\n\nA search marker in the latest reply.\n\n![Preview](" + savedPath + ")",
              streaming: false,
              status: "completed",
            },
          },
        ],
      },
    }) + "\n";
  const history = (snapshotSequence: number) =>
    encodeHistory({
      snapshotSequence,
      items: rows.slice(0, 3).map((row, index) =>
        index === 0 && (row.item.type === "user_message" || row.item.type === "assistant_message")
          ? {
              ...row,
              item: {
                ...row.item,
                text: row.item.text + "\n\nA search marker in older history.",
              },
            }
          : row,
      ),
      nextCursor: null,
      hasMoreHistory: false,
    });
  let version = 1;
  let nativeRead = true;
  let withdrawn = false;
  const saved: number[] = [];
  const pending = Promise.withResolvers<Response>();
  using _fetch = stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (!path.includes("/api/sessions/")) return new Response(null, { status: 404 });
    if (withdrawn) return Response.json({ code: "private_session" }, { status: 403 });
    if (path.endsWith("/api/sessions/read"))
      return Response.json({
        session: {
          ...shared,
          id,
          source: "thread",
          title: "Team version " + version,
          nativeRead,
          archiveVersion: version,
          visualRevision: String(version),
          version: 17,
          status: "idle",
          completed: true,
          omitted: 0,
          offeredTo: null,
        },
        messages: [],
        nextCursor: null,
        checkpoint: null,
        viewer: sender,
      });
    const body = JSON.parse(String(init?.body));
    if (body.id !== id || new Headers(init?.headers).get("Authorization") !== "Bearer test")
      return new Response(null, { status: 403 });
    if (path.endsWith("/read-live") && body.op === "stream") return pending.promise;
    if (body.op === "attachment" && body.target === attachmentId)
      return new Response("<button>Check totals " + version + "</button>");
    if (body.op === "attachment" && body.target === file.id)
      return new Response(path.endsWith("/read-live") ? "1030" : "1010");
    if (body.op === "attachment" && (body.target === imageId || body.target === receipt.id))
      return new Response(png);
    if (body.op === "history") {
      if (path.endsWith("/read-live") && body.target === "native-cursor")
        return Response.json(history(43));
      if (path.endsWith("/thread-archive/read") && body.target === "earlier")
        return Response.json(history(0));
    }
    if (path.endsWith("/thread-archive/read") && body.op === "stream" && body.target === "") {
      saved.push(Number(body.version));
      return new Response(snapshot(version + 40, "Saved answer " + version));
    }
    return new Response(null, { status: 400 });
  });
  await using screen = await render(
    <div className="flex h-[900px] flex-col">
      <TeamSessionsPage />
    </div>,
    { router: "/sessions?session=" + id },
  );
  await expect.element(screen.getByText("Saved answer 1")).toBeVisible();
  const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${modifier}>}f{/${modifier}}`);
  const nativeFind = screen.getByRole("searchbox", { name: "Find in thread" });
  await userEvent.fill(nativeFind, "search marker");
  await expect.element(screen.getByText("1/2", { exact: true }).last()).toBeVisible();
  await expect
    .element(screen.getByText("A search marker in older history."))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("A search marker in older history.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByText("Inspect")).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Generated image" })).toBeVisible();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("iframe")?.srcdoc).toContain("Check totals"),
  );
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const live = stream.writable.getWriter();
  pending.resolve(new Response(stream.readable));
  await live.write(new TextEncoder().encode(snapshot(41, "Live answer", "native-cursor")));
  await expect.element(screen.getByText("Live answer")).toBeVisible();
  await expect.element(screen.getByText("Inspect")).toBeVisible();
  const question = screen.getByText("Which receipt?").first();
  const thumbnail = screen.getByRole("img", { name: receipt.name });
  const totals = screen.getByRole("button", { name: file.name });
  const checkAnswerAttachments = async (expectedTotal: string) => {
    await userEvent.click(question);
    await vi.waitFor(() => expect(thumbnail.element()).toMatchObject({ naturalWidth: 1 }));
    await userEvent.click(thumbnail);
    await expect
      .element(page.getByRole("dialog", { name: "Expanded image preview" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await userEvent.click(totals);
    await expect.element(page.getByText(expectedTotal).first()).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  };
  await checkAnswerAttachments("1030");
  await userEvent.click(question);
  version = 2;
  refreshTeamThreads();
  await expect.element(screen.getByText("Team version 2")).toBeVisible();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("iframe")?.srcdoc).toContain("Check totals 2"),
  );
  expect(saved).toEqual([1]);
  await live.write(new TextEncoder().encode(snapshot(43, "Latest reply", "native-cursor")));
  await expect.element(screen.getByText("Latest reply")).toBeVisible();
  await live.close();
  await vi.waitFor(() => expect(saved).toEqual([1, 2]));
  await expect.element(screen.getByText("Latest reply")).toBeVisible();
  expect(screen.getByText("Saved answer 2").query()).toBeNull();
  await expect.element(screen.getByText("Inspect")).toBeVisible();
  version = 3;
  nativeRead = false;
  refreshTeamThreads();
  await expect.element(screen.getByText("Saved answer 3")).toBeVisible();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("iframe")?.srcdoc).toContain("Check totals"),
  );
  await checkAnswerAttachments("1010");
  withdrawn = true;
  await userEvent.click(totals);
  await expect.element(screen.getByText(/session is unavailable/)).toBeVisible();
  expect(screen.getByText("Saved answer 3").query()).toBeNull();
  expect(screen.container.querySelector("iframe")).toBeNull();
  expect(page.getByRole("dialog").query()).toBeNull();
});

it.each(["live", "saved"] as const)(
  "opens a %s subagent transcript as a teammate",
  async (mode) => {
    const storage = createMemoryStorage();
    storage.setItem(
      "panther:titlecat-auth",
      JSON.stringify({ clientId: "test", accessToken: "test" }),
    );
    using _storage = stubGlobal("localStorage", storage);
    const id = "thread:" + "4".repeat(32);
    const child = ThreadId.make("review-worker");
    const denied = ThreadId.make("private-worker");
    const projection = makeThreadProjectionFixture();
    const { threadId, visibleTurnItems: rows } = makeStreamingTimelineFixture();
    const row = rows[3]!;
    const prompt = row.item;
    const tool = rows[4]!.item;
    if (prompt.type !== "user_message" || tool.type !== "dynamic_tool")
      throw new Error("Missing prompt");
    const subagent = (childThreadId: ThreadId, title: string, ordinal: number) => {
      const itemId = TurnItemId.make(`work-${childThreadId}`);
      return {
        ...row,
        position: ordinal,
        sourceItemId: itemId,
        item: {
          ...prompt,
          id: itemId,
          type: "subagent" as const,
          providerThreadId: null,
          subagentId: NodeId.make(`agent-${childThreadId}`),
          origin: "app_owned" as const,
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: projection.thread.providerInstanceId,
          childThreadId,
          prompt: "Check the file",
          title,
          ordinal,
          result: "Report ready",
        },
      };
    };
    const chartId = "review-worker-9f293217-5eaf-44ab-9c22-bbe878bfd3c0-html";
    const snapshot = (childMode: boolean) =>
      encodeSnapshot({
        kind: "snapshot",
        snapshotSequence: 4,
        historyCursor: null,
        hasMoreHistory: false,
        projection: {
          ...projection,
          thread: {
            ...projection.thread,
            id: childMode ? child : threadId,
            ...(childMode && {
              lineage: {
                rootThreadId: threadId,
                parentThreadId: threadId,
                relationshipToParent: "subagent" as const,
              },
            }),
          },
          visibleTurnItems: childMode
            ? [
                {
                  ...row,
                  sourceThreadId: child,
                  item: { ...prompt, threadId: child, text: "Review worker prompt" },
                },
                {
                  ...rows[4]!,
                  sourceThreadId: child,
                  item: {
                    ...tool,
                    threadId: child,
                    type: "dynamic_tool",
                    toolName: "html_render",
                    input: null,
                    output: {
                      htmlRender: { attachmentId: chartId, title: "Worker report", height: 150 },
                    },
                  },
                },
              ]
            : [row, subagent(child, "Review the invoice", 3), subagent(denied, "Private task", 4)],
        },
      }) + "\n";
    const scopedReads: string[] = [];
    const fallbackVersion = mode === "saved" ? 8 : undefined;
    using _fetch = stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/api/sessions/read"))
        return Response.json({
          session: {
            ...shared,
            id,
            source: "thread",
            mine: false,
            offeredTo: null,
            title: "Shared parent",
            nativeRead: mode === "live",
            archiveVersion: fallbackVersion,
            completed: true,
            indexing: false,
            omitted: 0,
          },
          messages: [],
          nextCursor: null,
          checkpoint: null,
          viewer: sender,
        });
      if (
        !path.endsWith("/api/sessions/read-live") &&
        !path.endsWith("/api/sessions/thread-archive/read")
      )
        return new Response(null, { status: 404 });
      const body = JSON.parse(String(init?.body));
      expect(body.id).toBe(id);
      expect(path.endsWith(mode === "live" ? "/read-live" : "/thread-archive/read")).toBe(true);
      if (body.subagents?.[0] === denied) return new Response(null, { status: 404 });
      if (body.subagents) {
        expect(body.subagents).toEqual([child]);
        scopedReads.push(body.op);
      }
      if (body.op === "attachment" && body.target === chartId && body.subagents?.[0] === child)
        return new Response("<h1>Synthetic worker file</h1>");
      if (body.op !== "stream") return new Response(null, { status: 404 });
      const text = snapshot(body.subagents?.[0] === child);
      if (mode === "saved") return new Response(text);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            init?.signal?.addEventListener(
              "abort",
              () => {
                try {
                  controller.close();
                } catch {
                  /* Reader cancelled. */
                }
              },
              { once: true },
            );
          },
        }),
      );
    });
    await using screen = await render(
      <div className="flex h-[900px] flex-col">
        <TeamSessionsPage />
      </div>,
      { router: "/sessions?session=" + id },
    );
    const work = screen.getByRole("button", { name: /Worked for/ });
    const expandWork = async () => {
      await expect.element(work, { timeout: 3000 }).toBeVisible();
      if (work.element().getAttribute("aria-expanded") !== "true") await work.click();
    };
    const review = screen.getByRole("button", { name: "Open Review the invoice" });
    await expect.element(screen.getByText("Shared parent"), { timeout: 3000 }).toBeVisible();
    await expandWork();
    await expect.element(review, { timeout: 3000 }).toBeVisible();
    await review.click();
    await expect.element(screen.getByText("Review worker prompt"), { timeout: 3000 }).toBeVisible();
    await vi.waitFor(() =>
      expect(screen.container.querySelector("iframe")?.srcdoc).toContain("Synthetic worker file"),
    );
    expect(scopedReads).toEqual(expect.arrayContaining(["stream", "attachment"]));
    expect(screen.getByRole("button", { name: "Send", exact: true }).query()).toBeNull();
    const back = screen.getByRole("button", { name: "Shared session" });
    await expect.element(back, { timeout: 3000 }).toBeVisible();
    await back.click();
    await expandWork();
    const deniedLink = screen.getByRole("button", { name: "Open Private task" });
    await expect.element(deniedLink, { timeout: 3000 }).toBeVisible();
    await deniedLink.click();
    await expect
      .element(screen.getByText("This subagent thread is unavailable or private."), {
        timeout: 3000,
      })
      .toBeVisible();
    expect(screen.getByText("Review worker prompt").query()).toBeNull();
    await screen.getByRole("button", { name: "Shared session" }).click();
    await expandWork();
    await expect.element(review).toBeVisible();
  },
);

it("reads live T3 results in place as a teammate and withdraws the visual with the session", async () => {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", accessToken: "test" }),
  );
  using _storage = stubGlobal("localStorage", storage);
  const sid = "thread:" + "1".repeat(32);
  const attachmentId = "a".repeat(32);
  const imageId = "b".repeat(32);
  const timestamp = shared.updatedAt;
  const prompt = { role: "user", text: "What happened?", timestamp, id: "0", truncated: false };
  const items = [
    { type: "proposed_plan", timestamp, text: "Confirm totals with sales" },
    { type: "image", timestamp, attachmentId: imageId },
    { type: "send_to_user", timestamp, text: "I checked the totals." },
    {
      type: "html_render",
      timestamp,
      attachmentId,
      title: "Weekly totals",
      height: 180,
      heights: [[320, 230]],
    },
  ];
  const answer = {
    role: "assistant",
    text: "The **total** is 10.",
    timestamp,
    id: "1",
    truncated: false,
  };
  let stage: string = "working";
  let reads = 0;
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (stage === "private") return Response.json({ code: "private_session" }, { status: 403 });
    if (url.pathname.endsWith("/read-output")) {
      const req = JSON.parse(String(init?.body));
      if (req.output === imageId) {
        expect(req.id).toBe(sid);
        const png =
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        return new Response(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)));
      }
      expect(req).toEqual({ id: sid, output: attachmentId });
      reads++;
      return new Response(
        '<html><body><button id="increase">10</button><script>window.parent.postMessage("synthetic-chart-loaded","*");</script></body></html>',
      );
    }
    if (!url.pathname.endsWith("/sessions/read")) return Response.json({}, { status: 404 });
    const working = stage === "working";
    return Response.json({
      session: {
        ...shared,
        id: sid,
        source: "thread",
        status: working ? "working" : "idle",
        omitted: 0,
        version: working ? 1 : 2,
        historyVersion: 1,
        messageCount: working ? 1 : 2,
        completed: !working,
        readyOutputs: stage === "ready" ? [attachmentId, imageId] : [],
        offeredTo: null,
      },
      messages: working ? [prompt] : [{ ...prompt, view: { run: 1, items } }, answer],
      viewer: sender,
      nextCursor: null,
      checkpoint: null,
    });
  });
  const loaded = Promise.withResolvers<void>();
  function onMessage(e: MessageEvent) {
    if (e.data === "synthetic-chart-loaded" && e.origin === "null") loaded.resolve();
  }
  window.addEventListener("message", onMessage);
  try {
    await using screen = await render(
      <div className="flex h-[860px] flex-col">
        <TeamSessionsPage />
      </div>,
      { router: "/sessions?session=" + sid },
    );
    await expect.element(screen.getByText("Working…", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy team link" })).toBeVisible();
    stage = "pending";
    refreshTeamThreads();
    await expect.element(screen.getByText("Not synced yet").first()).toBeVisible();
    await expect.element(screen.getByText("I checked the totals.")).toBeVisible();
    expect(screen.getByText("Working…", { exact: true }).query()).toBeNull();
    expect(reads).toBe(0);
    stage = "ready";
    refreshTeamThreads();
    await loaded.promise;
    const frame = document.querySelector('iframe[title="Weekly totals"]');
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame?.getAttribute("srcdoc")).toContain("default-src 'none'");
    expect(reads).toBe(1);
    await expect.element(screen.getByText("Confirm totals with sales")).toBeInTheDocument();
    const image = screen.getByRole("img", { name: "Generated image" });
    await expect.element(image).toBeVisible();
    await vi.waitFor(() => expect(image.element()).toMatchObject({ naturalWidth: 1 }));
    await userEvent.click(screen.getByRole("button", { name: "Expand Weekly totals" }));
    await expect.element(page.getByRole("dialog", { name: "Weekly totals" })).toBeVisible();
    stage = "private";
    refreshTeamThreads();
    await expect.element(screen.getByText(/session is unavailable/)).toBeVisible();
    expect(document.querySelector('iframe[title="Weekly totals"]')).toBeNull();
  } finally {
    window.removeEventListener("message", onMessage);
  }
});

it("finds phrases across every shared history page, starting with the newest match", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const thread = {
    ...shared,
    source: "thread",
    id: `thread:${"7".repeat(32)}`,
    title: "Transcript search",
    completed: true,
    omitted: 0,
    offeredTo: null,
    historyVersion: 1,
  };
  const turns = ["Oldest", "Middle", "Newest"].map((label, index) => ({
    id: String(index),
    role: "assistant",
    timestamp: null,
    truncated: false,
    text: `${label} target phrase.`,
  }));
  const reads: Array<string | number> = [];
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (!url.pathname.endsWith("/api/sessions/read")) return Response.json({}, { status: 404 });
    const { endingAt } = JSON.parse(String(init?.body));
    reads.push(endingAt);
    const end = endingAt === "latest" ? turns.length : Number(endingAt);
    return Response.json({
      session: thread,
      viewer: sender,
      checkpoint: null,
      messages: turns.slice(end - 1, end),
      nextCursor: end - 1 || null,
    });
  });
  await using screen = await render(
    <div className="flex h-[740px] flex-col">
      <TeamSessionsPage />
    </div>,
    { router: `/sessions?session=${thread.id}` },
  );
  await expect.element(screen.getByText(turns[2]!.text)).toBeVisible();
  expect(reads).toEqual(["latest"]);
  const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${modifier}>}f{/${modifier}}`);
  const find = screen.getByRole("searchbox", { name: "Find in thread" });
  await expect.element(find).toHaveFocus();
  await userEvent.fill(find, "target phrase");
  await expect.element(screen.getByText("1/3", { exact: true }).last()).toBeVisible();
  expect(reads).toEqual(["latest", 2, 1]);
  const activeText = () =>
    [...(CSS.highlights.get("t3-thread-find-active") ?? [])].map(
      (range) => range.startContainer.parentElement?.textContent,
    );
  await vi.waitFor(() => expect(activeText()).toEqual([turns[2]!.text]));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(activeText()).toEqual([turns[1]!.text]));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(activeText()).toEqual([turns[0]!.text]));
  await userEvent.keyboard("{Escape}");
  await expect.element(find).not.toBeInTheDocument();
});

it("keeps all loaded turns when a public reply arrives during pagination and clears them on withdrawal", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const thread = {
    ...shared,
    source: "thread",
    id: `thread:${"8".repeat(32)}`,
    title: "[private] Deed 2026023145987",
    offeredTo: null,
    completed: false,
    omitted: 0,
    historyVersion: 1,
  };
  const turns = [
    "Check the deed",
    "Deed located",
    "Review [private] annotation",
    "Review done",
    "Confirm the number",
    "Confirmed 2026023145987",
  ].map((text, index) => ({
    id: String(index),
    role: index % 2 ? "assistant" : "user",
    timestamp: "2999-01-01T00:00:00Z",
    truncated: false,
    text,
  }));
  let count = 5;
  const earlier = Promise.withResolvers<void>();
  const loading = Promise.withResolvers<void>();
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (!url.pathname.endsWith("/api/sessions/read")) return Response.json({}, { status: 404 });
    if (!count) return Response.json({ code: "private_session" }, { status: 403 });
    const { endingAt } = JSON.parse(String(init?.body));
    if (endingAt === 3) {
      loading.resolve();
      await earlier.promise;
    }
    const end = endingAt === "latest" ? count : Number(endingAt);
    const start = Math.max(0, end - 2);
    return Response.json({
      session: {
        ...thread,
        version: count,
        messageCount: count,
        status: count === 5 ? "working" : "idle",
      },
      messages: turns.slice(start, end),
      viewer: sender,
      checkpoint: null,
      nextCursor: start || null,
    });
  });
  await using screen = await render(
    <div className="flex h-[900px] flex-col">
      <TeamSessionsPage />
    </div>,
    { router: `/sessions?session=${thread.id}` },
  );
  await expect.element(screen.getByText("Working", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Confirm the number")).toBeVisible();
  const load = screen.getByRole("button", { name: "Load earlier turns" });
  await userEvent.click(load);
  await loading.promise;
  count = 6;
  refreshTeamThreads();
  await expect.element(screen.getByText("Confirmed 2026023145987")).toBeVisible();
  expect(screen.getByText("Working", { exact: true }).query()).toBeNull();
  expect(screen.getByText("Idle", { exact: true }).query()).toBeNull();
  earlier.resolve();
  await expect.element(screen.getByText("Deed located")).toBeVisible();
  await userEvent.click(load);
  await expect.element(screen.getByText("Check the deed")).toBeVisible();
  expect(load.query()).toBeNull();
  for (const turn of turns) expect(screen.getByText(turn.text).elements()).toHaveLength(1);
  count = 0;
  refreshTeamThreads();
  await expect.element(screen.getByText(/session is unavailable/)).toBeVisible();
  for (const turn of turns) expect(screen.getByText(turn.text).query()).toBeNull();
});

it.each([true, false])(
  "accepts the offer and opens only a matching checkpoint with its archive marker (matches %s)",
  async (matches) => {
    const local = createMemoryStorage();
    local.setItem(
      "panther:titlecat-auth",
      JSON.stringify({ clientId: "test", accessToken: "test" }),
    );
    using _storage = stubGlobal("localStorage", local);
    let session = shared;
    const writes: unknown[] = [];
    using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
      const path = url.pathname;
      if (path.endsWith("/api/sessions/search")) {
        return Response.json({
          sessions: [session],
          viewer: sender,
          total: 1,
          owners: [sender],
          nextCursor: null,
        });
      }
      if (path.endsWith("/api/sessions/takeover")) {
        writes.push(JSON.parse(String(init?.body)));
        session = {
          ...session,
          mine: true,
          owner: sender,
          offeredTo: null,
          version: 4,
          status: "idle",
        };
      } else if (!path.endsWith("/api/sessions/read")) {
        if (path.includes("/api/sessions/") || path.endsWith("/api/item-sessions"))
          writes.push(path);
        return Response.json({}, { status: 404 });
      }
      return Response.json({
        session,
        viewer: sender,
        checkpoint: matches || !session.mine ? "Verify the queued order." : "A different task.",
        nextCursor: null,
        messages: [
          {
            role: "user",
            id: "1",
            text: "Earlier messages stay here.",
            timestamp: null,
            truncated: false,
          },
        ],
      });
    });
    const project = scopeProjectRef(
      EnvironmentId.make("test-machine"),
      ProjectId.make("team-drafts"),
    );
    const drafts = useComposerDraftStore.getState();
    const before = drafts.listDraftThreadKeys();
    using _drafts = {
      [Symbol.dispose]: () => {
        const opened = drafts.getDraftSessionByProjectRef(project);
        if (opened) clearPantherDraftContexts(opened.draftId);
        useComposerDraftStore.setState(drafts, true);
      },
    };
    await using screen = await render(<TeamSessionsPage />, { router: sessionLink });
    await userEvent.click(screen.getByRole("button", { name: "Review handover" }));
    const cost = estimateFreshTokens({ ...session, owner: sender }, "Verify the queued order.");
    const estimate = page.getByText(/sender’s prompt cache/);
    await expect.element(estimate).toBeVisible();
    expect(estimate.element().textContent).toContain(cost.toLocaleString() + " fresh input tokens");
    expect(writes).toEqual([]);
    await userEvent.click(page.getByRole("button", { name: "Accept and open draft" }));
    if (matches) {
      await vi.waitFor(() => {
        const opened = drafts.getDraftSessionByProjectRef(project);
        expect(opened).toBeDefined();
        const prompt = drafts.getComposerDraft(opened!.draftId)?.prompt ?? "";
        const records = readPantherDraftContextRecords(opened!.draftId, prompt);
        expect(records).toHaveLength(1);
        expect(records?.[0]).toMatchObject({
          kind: "panther-item",
          payload: {
            kind: "team-session",
            id: `team-session:${shared.id}`,
            sessionOwner: sender,
            fields: [
              { label: "Session owner", value: sender },
              { label: "Originally shared by", value: recipient },
            ],
            body: "Verify the queued order.",
            archive: "[private]",
          },
        });
        expect(JSON.stringify({ records, prompt })).not.toContain("Earlier messages");
      });
    } else {
      await expect.element(screen.getByText(/Owned by you/)).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Prepare draft" })).toBeVisible();
      expect(drafts.listDraftThreadKeys()).toEqual(before);
    }
    expect(writes).toEqual([{ id: shared.id, version: shared.version }]);
  },
);

it("retains a separate handover while consulting another thread and drops it on an account change", async () => {
  const local = createMemoryStorage();
  const key = "panther:titlecat-auth";
  const login = (id: string) => {
    local.setItem(key, JSON.stringify({ clientId: "test", sessionId: id, accessToken: "test" }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  using _storage = stubGlobal("localStorage", local);
  login("first");
  using _fetch = stubGlobal("fetch", async () =>
    Response.json({
      employee: recipient,
      google: { connected: false },
      slack: { connected: false },
    }),
  );
  const panel = (id: string) => {
    const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(id));
    return (
      <PantherPanelHostContext
        value={{
          threadRef,
          composerDraftTarget: threadRef,
          section: "sessions",
          surfaceId: "sessions",
          active: true,
          href: "/sessions?share=handover",
          navigateHref: vi.fn(),
          setTitle: vi.fn(),
          attachToThread: vi.fn(),
        }}
      >
        <TeamSessionsPage />
      </PantherPanelHostContext>
    );
  };
  await using screen = await render(panel("one"));
  const body = screen.getByRole("textbox", { name: "Checkpoint note" });
  const title = screen.getByRole("textbox", { name: "Shared title" });
  const recipientInput = screen.getByRole("combobox", { name: "Teammate email" });
  await userEvent.fill(title, "Parcel review");
  await userEvent.fill(body, "Check the previous deed.");
  await userEvent.fill(recipientInput, sender);
  await screen.rerender(panel("two"));
  await expect.element(title).toHaveValue("Parcel review");
  await expect.element(body).toHaveValue("Check the previous deed.");
  await expect.element(recipientInput).toHaveValue(sender);
  await act(() => login("second"));
  await expect.element(title).toHaveValue("");
  await expect.element(body).toHaveValue("");
  await expect.element(recipientInput).toHaveValue("");
});

it("offers only manually reviewed text without a device or thread association", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const writes: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const path = url.pathname;
    if (path.endsWith("/api/connections")) {
      return Response.json({
        employee: recipient,
        google: { connected: false },
        slack: { connected: false },
      });
    }
    if (path.endsWith("/api/sessions/search")) {
      return Response.json({
        sessions: [],
        viewer: recipient,
        total: 0,
        owners: [],
        nextCursor: null,
      });
    }
    const session = { ...shared, mine: true, canRevoke: true, status: "idle", detached: true };
    if (path.endsWith("/api/sessions/read")) {
      return Response.json({
        viewer: recipient,
        session,
        messages: [],
        checkpoint: "Check status first.",
        nextCursor: null,
      });
    }
    if (path.includes("/api/sessions/") || path.endsWith("/api/item-sessions")) {
      writes.push({ path, body: JSON.parse(String(init?.body)) });
    }
    if (path.endsWith("/api/sessions/handover")) return Response.json({ session });
    return Response.json({}, { status: 404 });
  });
  await using screen = await render(<TeamSessionsPage />, { router: "/sessions" });
  await userEvent.click(screen.getByRole("link", { name: "New handover" }));
  await expect.element(screen.getByText(/No thread is linked/)).toBeVisible();
  const body = screen.getByRole("textbox", { name: "Checkpoint note" });
  const title = screen.getByRole("textbox", { name: "Shared title" });
  const offer = screen.getByRole("button", { name: "Share and offer" });
  const review = screen.getByRole("checkbox", { name: /I reviewed/ });
  await expect.element(title).toHaveValue("");
  await expect.element(body).toHaveValue("");
  expect(screen.getByRole("button", { name: "Choose a reply" }).query()).toBeNull();
  await userEvent.fill(title, shared.title);
  await userEvent.fill(body, "Check status first.");
  await userEvent.click(review);
  await expect.element(offer).toBeDisabled();
  await userEvent.fill(screen.getByRole("combobox", { name: "Teammate email" }), sender);
  await expect.element(review).not.toBeChecked();
  await userEvent.click(review);
  expect(writes).toEqual([]);
  await userEvent.click(offer);
  await expect.element(screen.getByRole("button", { name: "Manage handover" })).toBeVisible();
  await expect.element(screen.getByText("Summary only")).toBeVisible();
  expect(writes).toEqual([
    {
      path: expect.stringMatching(/\/api\/sessions\/handover$/),
      body: {
        title: shared.title,
        checkpoint: "Check status first.",
        offerTo: sender,
        requestId: expect.any(String),
        reviewed: true,
      },
    },
  ]);
});

it("keeps a continuation shareable and updates its original handover without copying the conversation", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const session = { ...shared, mine: true, owner: recipient, author: sender, offeredTo: null };
  const timeline = makeStreamingTimelineFixture();
  const base = makeThreadProjectionFixture();
  const threadRef = scopeThreadRef(EnvironmentId.make("private-device"), timeline.threadId);
  const record = workObjectRecord(sessionContext(session, "Private edits to the received draft."));
  const projection = {
    ...base,
    thread: { ...base.thread, id: threadRef.threadId },
    visibleTurnItems: timeline.visibleTurnItems.map((row) =>
      row.item.type === "user_message"
        ? {
            ...row,
            item: {
              ...row.item,
              text: "A literal [private] instruction",
              context: { version: 1 as const, records: [record] },
            },
          }
        : row,
    ),
  };
  expect(handoverSource(projection, sender)).toBeNull();
  expect(
    handoverSource(
      {
        ...projection,
        visibleTurnItems: projection.visibleTurnItems.map((row) => ({
          ...row,
          visibility: "inherited" as const,
        })),
      },
      recipient,
    ),
  ).toBeNull();
  vi.mocked(useQuietThreadProjection).mockImplementation((ref) =>
    ref === threadRef ? { projection, environmentId: ref.environmentId } : null,
  );
  using _projection = { [Symbol.dispose]: () => vi.mocked(useQuietThreadProjection).mockReset() };
  const calls: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const path = url.pathname;
    if (path.endsWith("/api/connections")) {
      return Response.json({
        employee: recipient,
        google: { connected: false },
        slack: { connected: false },
      });
    }
    if (path.endsWith("/api/item-sessions")) {
      const { private: hidden } = JSON.parse(String(init?.body));
      calls.push({ operation: "visibility", hidden });
      return Response.json({ ok: true, delta: true, private: hidden, items: [] });
    }
    if (path.includes("/api/sessions/")) {
      calls.push({ operation: path.split("/").at(-1), body: JSON.parse(String(init?.body)) });
    }
    if (path.endsWith("/api/sessions/current")) {
      return Response.json({ viewer: recipient, session: null, checkpoint: null });
    }
    if (path.endsWith("/api/sessions/read")) {
      return Response.json({
        viewer: recipient,
        session,
        messages: [],
        checkpoint: "Shared status.",
        nextCursor: null,
      });
    }
    if (path.endsWith("/api/sessions/update")) return Response.json({ session });
    return Response.json({}, { status: 404 });
  });
  await using screen = await render(
    <>
      <ConfirmDialogHost />
      <ShareCheckpoint
        threadRef={threadRef}
        filters={{ source: "panther", owner: "", q: "", view: "all" }}
      />
    </>,
  );
  const share = screen.getByRole("button", { name: "Share a checkpoint for this thread" });
  await expect.element(share).toBeVisible();
  await act(() => makeItemSessionPrivate(threadRef));
  await expect.element(screen.getByText(/This thread stays private/)).toBeVisible();
  expect(share.query()).toBeNull();
  await vi.waitFor(() => expect(isPrivateWithdrawalPending(threadRef)).toBe(false));
  await act(() => confirmedTeamShare(threadRef));
  await expect.element(share).toBeVisible();
  expect(screen.getByText(/This thread stays private/).query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Update handover" }));
  const body = screen.getByRole("textbox", { name: "Checkpoint note" });
  await expect.element(body).toHaveValue("Shared status.");
  expect(screen.getByRole("button", { name: "Choose a reply" }).query()).toBeNull();
  await userEvent.fill(body, "Verified the queued order.");
  await userEvent.keyboard("{ControlOrMeta>}r{/ControlOrMeta}");
  await expect
    .element(page.getByText("Discard your unsaved changes and reload the checkpoint?"))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(body).toHaveValue("Verified the queued order.");
  await userEvent.click(screen.getByRole("checkbox", { name: /I reviewed/ }));
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await vi.waitFor(() =>
    expect(calls).toEqual([
      { operation: "current", body: threadRef },
      { operation: "visibility", hidden: true },
      { operation: "current", body: threadRef },
      { operation: "read", body: { id: shared.id, cursor: 0, limit: 20 } },
      {
        operation: "update",
        body: {
          id: shared.id,
          version: 3,
          checkpoint: "Verified the queued order.",
          offerTo: null,
          reviewed: true,
        },
      },
    ]),
  );
});

it("stages an editable summary request only on click and preserves an existing draft", async () => {
  const threadRef = scopeThreadRef(
    EnvironmentId.make("summary-device"),
    ThreadId.make("summary-thread"),
  );
  const drafts = useComposerDraftStore.getState();
  using _drafts = { [Symbol.dispose]: () => useComposerDraftStore.setState(drafts, true) };
  drafts.setPrompt(threadRef, "Existing work");
  const add = vi.fn();
  await using screen = await render(
    <PantherPanelHostContext
      value={{
        active: true,
        section: "sessions",
        surfaceId: "test",
        href: "/sessions?share=1",
        threadRef,
        composerDraftTarget: threadRef,
        navigateHref: vi.fn(),
        setTitle: vi.fn(),
        attachToThread: vi.fn(),
      }}
    >
      <CheckpointExcerpts threadRef={threadRef} maxLength={8000} onAdd={add} />
    </PantherPanelHostContext>,
  );
  const button = screen.getByRole("button", { name: "Draft a summary request" });
  await expect.element(button).toBeDisabled();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toBe("Existing work");
  await act(() => drafts.setPrompt(threadRef, ""));
  await expect.element(button).toBeEnabled();
  expect(drafts.getComposerDraft(threadRef)?.prompt ?? "").toBe("");
  await userEvent.click(button);
  await expect.element(button).toBeDisabled();
  expect(drafts.getComposerDraft(threadRef)?.prompt).toContain("brief handover for my review");
  expect(add).not.toHaveBeenCalled();
});

function questionServer(viewer: string, initial: TeamQuestion | null, competingCancel = false) {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  const storage = stubGlobal("localStorage", local);
  let current = initial;
  const writes: unknown[] = [];
  const reads: unknown[] = [];
  const fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const path = url.pathname;
    if (path.endsWith("/api/sessions/read")) {
      return Response.json({
        viewer,
        session: { ...shared, mine: viewer === recipient },
        checkpoint: "Do not retry yet.",
        messages: [],
        nextCursor: null,
      });
    }
    if (!path.includes("/api/sessions/")) return Response.json({}, { status: 404 });
    const body = JSON.parse(String(init?.body));
    if (path.endsWith("/questions")) {
      reads.push(body);
      return Response.json({
        viewer,
        questions: current ? [current] : [],
        total: current ? 1 : 0,
        nextCursor: null,
      });
    }
    writes.push(body);
    if (path.endsWith("/ask")) {
      current = { ...queued, question: body.question, sessionVersion: body.version };
      return Response.json({ question: current });
    }
    if (path.endsWith("/respond") && current) {
      if (competingCancel) {
        current = null;
        return Response.json({ code: "conflict" }, { status: 400 });
      }
      if (body.action === "acknowledge") current = { ...current, unread: false };
      else
        current = {
          ...current,
          version: current.version + 1,
          status:
            body.action === "reply"
              ? "answered"
              : body.action === "decline"
                ? "declined"
                : "cancelled",
          answer: body.answer ?? null,
        };
      return Response.json({ ok: true });
    }
    return Response.json({}, { status: 404 });
  });
  return {
    writes,
    reads,
    [Symbol.dispose]() {
      fetch[Symbol.dispose]();
      storage[Symbol.dispose]();
    },
  };
}

it("lets the asker ask about a handover and cancel without transferring ownership or sending a draft", async () => {
  using server = questionServer(sender, null);
  const previousDrafts = useComposerDraftStore.getState().listDraftThreadKeys();
  await using screen = await render(<TeamSessionsPage />, { router: sessionLink });
  await userEvent.click(screen.getByRole("button", { name: "Ask owner" }));
  const question = page.getByRole("textbox", { name: "Question" });
  const review = page.getByRole("checkbox", { name: /I reviewed this question for lee/ });
  const send = page.getByRole("button", { name: "Send question" });
  await userEvent.fill(question, "[PRIVATE] account number");
  await expect.element(review).toBeDisabled();
  await userEvent.fill(question, "Did you send it?");
  await userEvent.click(review);
  await userEvent.fill(question, queued.question);
  await expect.element(review).not.toBeChecked();
  await expect.element(send).toBeDisabled();
  expect(server.writes).toEqual([]);
  await userEvent.click(review);
  await userEvent.click(send);
  await expect.element(page.getByText("Awaiting reply")).toBeVisible();
  expect(page.getByRole("textbox", { name: "Question" }).query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Cancel question" }));
  await expect.element(page.getByText("Cancelled")).toBeVisible();
  await expect.element(question).toHaveValue("");
  expect(server.writes).toEqual([
    {
      id: shared.id,
      version: shared.version,
      question: queued.question,
      reviewed: true,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    },
    { id: queued.id, version: 1, action: "cancel" },
  ]);
  expect(useComposerDraftStore.getState().listDraftThreadKeys()).toEqual(previousDrafts);
  expect(screen.router!.state.location.href).not.toContain("notification");
});

it.each(["reply", "decline", "competing cancel"])(
  "opens the exact question from Home and reconciles %s against its version",
  async (action) => {
    using server = questionServer(recipient, queued, action === "competing cancel");
    await using screen = await render(<TeamSessionsPage />, { router: questionLink });
    await expect.element(page.getByText(queued.question)).toBeVisible();
    await expect.element(page.getByText(/Asked on session version 2/)).toBeVisible();
    await userEvent.click(page.getByText(/Current checkpoint/));
    await expect.element(page.getByRole("dialog").getByText("Do not retry yet.")).toBeVisible();
    expect(server.reads[0]).toEqual({ id: shared.id, questionId: queued.id, limit: 5, cursor: 0 });
    expect(server.writes).toEqual([]);
    if (action === "decline") {
      await userEvent.click(page.getByRole("button", { name: "Decline", exact: true }));
      await expect.element(page.getByText("Declined")).toBeVisible();
      expect(server.writes).toEqual([{ id: queued.id, version: 1, action: "decline" }]);
      return;
    }
    const reply = page.getByRole("textbox", { name: "Reply" });
    const review = page.getByRole("checkbox", { name: /I reviewed this reply for sam/ });
    const send = page.getByRole("button", { name: "Send reply" });
    await userEvent.fill(reply, "Yes.");
    await userEvent.click(review);
    await userEvent.fill(reply, "Yes, delivered.");
    await expect.element(send).toBeDisabled();
    await userEvent.click(review);
    await userEvent.click(send);
    if (action === "competing cancel") {
      await expect.element(page.getByText("This question is no longer available.")).toBeVisible();
      expect(document.body.textContent).not.toContain(queued.question);
      expect(document.body.textContent).not.toContain("Yes, delivered.");
    } else {
      await expect.element(page.getByText("Answered", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Yes, delivered.")).toBeVisible();
    }
    expect(server.writes).toEqual([
      { id: queued.id, version: 1, action: "reply", answer: "Yes, delivered.", reviewed: true },
    ]);
    expect(reply.query()).toBeNull();
    expect(screen.router!.state.location.href).not.toContain("delivered");
  },
);

it("keeps answers unread until explicitly acknowledged, then closes the deep link", async () => {
  using server = questionServer(sender, {
    ...queued,
    version: 2,
    status: "answered",
    answer: "Yes, delivered.",
    unread: true,
  });
  await using screen = await render(<TeamSessionsPage />, { router: questionLink });
  const acknowledge = page.getByRole("button", { name: "Mark as read" });
  await expect.element(page.getByText("Yes, delivered.")).toBeVisible();
  expect(server.writes).toEqual([]);
  await userEvent.click(acknowledge);
  await expect.element(page.getByText("Yes, delivered.")).toBeVisible();
  await expect.element(acknowledge).not.toBeInTheDocument();
  expect(server.writes).toEqual([{ id: queued.id, version: 2, action: "acknowledge" }]);
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: "Ask owner" })).toBeVisible();
  expect(screen.router!.state.location.href).not.toContain("question=");
  expect(document.body.textContent).not.toContain("Yes, delivered.");
});
