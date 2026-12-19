import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadTranscript,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  TurnItemId,
  WS_METHODS,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { teamThreadAppPath, teamThreadLink } from "@t3tools/shared/forkBrand";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import "../theme.css";
import { AppRoot } from "../../AppRoot";
import { openCommandPalette } from "../../commandPaletteBus";
import "../../components/ChatView";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { readThreadShell } from "../../state/entities";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import * as chromeAccount from "../chrome-extension/chromeTitlecatAccount";
import * as chromeRuntime from "../chrome-extension/runtime";
import { attachWorkObjectsToComposer } from "../panel/pantherComposerContextStore";
import { readLiveEvent } from "../liveEvents";
import { isPrivateWithdrawalPending, refreshPresence } from "../links/itemSessionsStore";
import { hostThreadRead } from "../capture/hostThreadRead";
import { setPublication, forgetPublication } from "../capture/publicThreads";
import { ConnectedTeamThread } from "./ConnectedTeamThread";
import { requestTitlecat, uploadToTitlecat, openTitlecatStream } from "../titlecat/titlecatAdmin";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("../titlecat/titlecatAdmin"), async (load) => ({
  ...(await load()),
  openTitlecatStream: vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
  uploadToTitlecat: vi.fn().mockResolvedValue(undefined),
  isTitlecatSignedIn: () => true,
  titlecatSessionId: () => "visibility-test",
  requestTitlecat: vi.fn().mockImplementation(async (path: string) => {
    if (path === "/api/connections")
      return {
        employee: "employee@example.test",
        google: { connected: false },
        slack: { connected: false },
      };
    if (path === "/api/item-sessions") return { ok: true, delta: true, private: true, items: [] };
    if (path === "/api/sessions/thread-index")
      return { threads: [], version: 0, privateVersion: "a".repeat(64) };
    if (path === "/api/sessions/sync-thread")
      return { ok: true, id: "thread:" + "b".repeat(32), version: 1 };
    throw new Error("Offline test");
  }),
}));

vi.mock(import("../chrome-extension/chromeTitlecatAccount"), { spy: true });
vi.mock(import("../chrome-extension/runtime"), { spy: true });

const visibility = (label: string) =>
  page.getByRole("switch", { name: "Thread visibility, " + label });
const encodeTranscript = Schema.encodeSync(OrchestrationV2ThreadTranscript);
const encodeBounded = Schema.encodeSync(OrchestrationV2ThreadBoundedSnapshot);
const encodeSnapshot = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2ThreadStreamItem));

async function openChat(path: string) {
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const container = document.createElement("div");
  container.className = "fixed inset-0";
  const screen = await render(<AppRoot router={router} />, {
    container,
    // AppRoot brings its own router.
    router: false,
  });
  return Object.assign(screen, { navigation: router });
}

it("keeps visibility commands local and reverses the draft choice without losing a chip or text", async () => {
  using _environment = installFakeEnvironment([]);
  const target = DraftId.make("visibility-draft");
  const threadId = ThreadId.make("visibility-thread");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), target, { threadId });
  await using _app = await openChat(`/draft/${target}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(visibility("Public")).toBeVisible();
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: "/priv" });
  await expect.element(page.getByText("/private", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(editor).toHaveTextContent("/private");
  await userEvent.keyboard("{Enter}");
  await expect.element(visibility("Private")).toBeVisible();
  expect(store.getComposerDraft(target)?.prompt ?? "").toBe("");
  attachWorkObjectsToComposer({
    target,
    threadRef: { threadId, environmentId: ENVIRONMENT_ID },
    objects: [{ kind: "email", source: "Gmail", title: "Test mail", body: "Synthetic body" }],
  });
  const chip = store.getComposerDraft(target)!.prompt;
  await expect.element(editor).toHaveTextContent("Test mail");
  await userEvent.click(editor);
  await userEvent.keyboard("{End}");
  await cdp().send("Input.insertText", { text: " /public " });
  await userEvent.keyboard("{Enter}");
  await expect.element(visibility("Public")).toBeVisible();
  expect(store.getComposerDraft(target)?.prompt.trim()).toBe(chip.trim());
  await cdp().send("Input.insertText", { text: ' Explain "/private" and [private]' });
  const text = store.getComposerDraft(target)?.prompt;
  expect(text).toContain('Explain "/private" and [private]');
  await userEvent.click(visibility("Public"));
  await expect.element(visibility("Private")).toBeVisible();
  expect(store.getComposerDraft(target)?.prompt).toBe(text);
  expect(
    dispatchedCommands().filter((command) => command.type === "message.dispatch"),
  ).toHaveLength(0);
});

function serveTranscript(
  thread: ReturnType<typeof threadWithHistory>,
  text: string,
  visual?: string,
) {
  const transcript = encodeTranscript({
    threadId: thread.id,
    title: thread.title,
    updatedAt: thread.items[0]!.updatedAt,
    items: thread.items.map((item) => ({
      item: item.type === "user_message" ? { ...item, text } : item,
      sourceThreadId: thread.id,
      sourceItemId: item.id,
      position: item.ordinal,
      visibility: "local",
    })),
  });
  const fetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/" + thread.id + "/transcript")) return Response.json(transcript);
    if (visual && new URL(url).pathname.endsWith("/" + thread.id + "/bounded")) {
      const projection = makeThreadProjectionFixture();
      return Response.json(
        encodeBounded({
          snapshotSequence: 11,
          historyCursor: null,
          hasMoreHistory: false,
          latestLocalTurnOrdinal: thread.items.at(-1)!.ordinal,
          projection: {
            ...projection,
            thread: { ...projection.thread, id: thread.id },
            visibleTurnItems: thread.items.map((item, position) => ({
              position,
              visibility: "local",
              sourceThreadId: thread.id,
              sourceItemId: item.id,
              item,
            })),
          },
        }),
      );
    }
    if (visual && url.endsWith("/api/assets/test/chart.html"))
      return new Response(visual, { headers: { "content-type": "text/html; charset=utf-8" } });
    return fetch(input, init);
  });
}

it("switches immediately in either direction while a withdrawal is still in flight", async () => {
  const thread = threadWithHistory("rapid-toggle", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _transcript = serveTranscript(thread, "Shared history");
  await using _app = await openChat(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  setPublication({ ref, id: "thread:" + "c".repeat(32), status: "public", version: 1 });
  const copy = page.getByRole("button", { name: "Copy team link" });
  await expect.element(copy).toBeVisible();
  await page.viewport(320, 650);
  const more = page.getByRole("button", { name: "Thread links and sharing" });
  await expect.element(more).toBeVisible();
  await expect.element(copy).not.toBeInTheDocument();
  const details = page.getByRole("button", { name: /^Toggle thread detail/ });
  expect(visibility("Public").element().getBoundingClientRect().right).toBeLessThan(
    details.element().getBoundingClientRect().left,
  );
  await userEvent.click(more);
  await expect.element(copy).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(more).toHaveFocus();
  const reply = Promise.withResolvers<void>();
  const request = vi.mocked(requestTitlecat);
  const serve = request.getMockImplementation()!;
  const from = request.mock.calls.length;
  let offline = true;
  await request.withImplementation(
    async (path, options) => {
      if (path === "/api/item-sessions") {
        await reply.promise;
        if (offline) throw new Error("Offline");
      }
      return serve(path, options);
    },
    async () => {
      try {
        await userEvent.click(visibility("Public"));
        await expect.element(visibility("Private")).toHaveAttribute("aria-checked", "false");
        await userEvent.click(visibility("Private"));
        await expect.element(visibility("Public")).toHaveAttribute("aria-checked", "true");
        await userEvent.click(visibility("Public"));
        await expect.element(visibility("Private")).toBeVisible();
      } finally {
        reply.resolve();
      }
      const retry = page.getByRole("button", { name: /couldn’t confirm privacy/ });
      await expect
        .element(more)
        .toHaveAttribute("aria-description", expect.stringContaining("Earlier messages"));
      await userEvent.click(more);
      await expect.element(retry).toBeVisible();
      await expect
        .element(page.getByRole("status").filter({ hasText: "Earlier messages" }))
        .toBeVisible();
      await expect.element(copy).not.toBeInTheDocument();
      await page.viewport(1440, 900);
      await expect.element(more).not.toBeInTheDocument();
      await expect.element(retry).toBeVisible();
      await expect.element(visibility("Private")).toBeVisible();
      offline = false;
      await userEvent.click(retry);
      await vi.waitFor(() => expect(isPrivateWithdrawalPending(ref)).toBe(false));
      await expect.element(retry).not.toBeInTheDocument();
    },
  );
  const writes = request.mock.calls.slice(from).map(([path]) => path);
  expect(writes.filter((path) => path === "/api/item-sessions").length).toBeGreaterThanOrEqual(2);
  // The publisher can refresh the original public copy before the first click.
  const withdrawal = writes.indexOf("/api/item-sessions");
  expect(writes.slice(withdrawal)).not.toContain("/api/sessions/sync-thread");
  await expect.element(visibility("Private")).toBeVisible();
});

it("publishes previously private history only on the standalone /public command", async () => {
  const thread = threadWithHistory("visible-again", 1);
  const text = 'What does "[private]" mean?';
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _transcript = serveTranscript(thread, text);
  await using _app = await openChat(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: "/private" });
  await userEvent.keyboard("{Enter}");
  await expect.element(visibility("Private")).toBeVisible();
  await cdp().send("Input.insertText", { text: "/public" });
  await userEvent.keyboard("{Enter}");
  await expect.element(visibility("Public")).toBeVisible();
  await vi.waitFor(() =>
    expect(requestTitlecat).toHaveBeenCalledWith(
      "/api/sessions/sync-thread",
      expect.objectContaining({
        body: expect.objectContaining({
          threadId: thread.id,
          approvedPrivateVersion: "a".repeat(64),
          messages: [
            expect.objectContaining({ text }),
            expect.objectContaining({ role: "assistant" }),
          ],
        }),
      }),
    ),
  );
  const literal = '/private explain "/public" and [private]';
  await cdp().send("Input.insertText", { text: literal });
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual([
      expect.objectContaining({ text: literal }),
    ]),
  );
  await expect.element(visibility("Public")).toBeVisible();
});

it("repairs a partial team copy after reconnect without opening its original thread", async () => {
  const thread = threadWithHistory("original", 2);
  const other = threadWithHistory("another", 1);
  using _environment = installFakeEnvironment([thread, other]);
  const text = "Deed 2026023145987 [private]";
  using _transcript = serveTranscript(thread, text);
  const id = "thread:" + "c".repeat(32);
  const uploads: unknown[] = [];
  const attempt = vi.fn(async (path: string, options?: { body?: unknown }) => {
    if (path === "/api/sessions/thread-index")
      return {
        threads: [
          {
            id,
            threadId: thread.id,
            environmentId: ENVIRONMENT_ID,
            updatedAt: "2030-01-01T00:00:00Z",
            version: 3,
            projectionVersion: 1,
            needsArchive: true,
            settled: false,
            status: "idle",
            completed: true,
          },
        ],
      };
    if (path === "/api/sessions/sync-thread") {
      uploads.push(options?.body);
      if (uploads.length > 1) return { ok: true, id, version: 4 };
    }
    throw new Error("Offline test");
  });
  await vi.mocked(requestTitlecat).withImplementation(attempt, async () => {
    await using _app = await openChat(`/${ENVIRONMENT_ID}/${other.id}`);
    await expect.element(page.getByText("Answer 0 for another.")).toBeVisible();
    await vi.waitFor(() => expect(uploads).toHaveLength(1));
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]).toMatchObject({
      threadId: thread.id,
      projectionVersion: 4,
      baseVersion: 3,
      completed: true,
      messages: [
        { role: "user", text },
        { role: "assistant", text: expect.stringContaining("Answer 0") },
        { role: "user", text },
        { role: "assistant", text: expect.stringContaining("Answer 1") },
      ],
    });
    await expect.element(page.getByText("Answer 0 for another.")).toBeVisible();
  });
});

it("republishes a completed T3 visual from the original environment when upgrading an existing team copy", async () => {
  const original = threadWithHistory("original-chart", 1);
  const other = threadWithHistory("other-project", 1);
  const output = "4ac86b955eaf44ab9c22bbe878bfd3c0";
  const attachmentId = "original-chart-4ac86b95-5eaf-44ab-9c22-bbe878bfd3c0-html";
  const id = "thread:" + "d".repeat(32);
  const chart = "<!doctype html><button>Toggle history</button>";
  const thread = {
    ...original,
    items: [
      original.items[0]!,
      {
        ...original.items[1]!,
        id: TurnItemId.make("chart"),
        providerThreadId: null,
        type: "dynamic_tool" as const,
        toolName: "html_render",
        input: { path: "owner-only.html" },
        output: { htmlRender: { attachmentId, title: "Company activity", height: 345 } },
      },
      { ...original.items[1]!, ordinal: 2 },
    ],
  };
  using _environment = installFakeEnvironment([thread, other]);
  using _transcript = serveTranscript(thread, "Compare activity", chart);
  const mint = vi.fn(() =>
    Effect.succeed({ relativeUrl: "/api/assets/test/chart.html", expiresAt: Date.now() + 60_000 }),
  );
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, mint);
  const bodies: unknown[] = [];
  const manifests: unknown[] = [];
  await vi.mocked(requestTitlecat).withImplementation(
    async (path: string, options?: { body?: unknown }) => {
      if (path === "/api/sessions/thread-index")
        return {
          threads: [
            {
              id,
              threadId: thread.id,
              environmentId: ENVIRONMENT_ID,
              updatedAt: "2030-01-01T00:00:00Z",
              version: 5,
              projectionVersion: 2,
              needsArchive: true,
              settled: false,
              status: "idle",
              completed: true,
            },
          ],
        };
      if (path === "/api/sessions/sync-thread") {
        bodies.push(options?.body);
        return { ok: true, id, version: 6 };
      }
      if (path.endsWith("thread-archive/prepare"))
        return {
          missing: (options?.body as { hashes: string[] } | undefined)?.hashes,
          available: [],
        };
      if (path.endsWith("thread-archive/commit")) {
        manifests.push(options?.body);
        return { ok: true, archiveVersion: 1 };
      }
      throw new Error("Offline test");
    },
    async () => {
      await using _app = await openChat("/" + ENVIRONMENT_ID + "/" + other.id);
      await expect.element(page.getByText("Answer 0 for other-project.")).toBeVisible();
      await vi.waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({
        messages: [
          { view: { run: 1, items: [{ type: "html_render", attachmentId: output }] } },
          { view: { run: 1, items: [] } },
        ],
      });
      expect(JSON.stringify(bodies)).not.toContain("owner-only");
      await vi.waitFor(() =>
        expect(mint).toHaveBeenCalledWith(
          expect.objectContaining({
            resource: expect.objectContaining({ attachmentId, disposition: "inline" }),
          }),
        ),
      );
      await vi.waitFor(() => expect(manifests).toHaveLength(1));
      expect(manifests[0]).toMatchObject({
        id,
        version: 6,
        complete: true,
        packets: [expect.any(Array), expect.any(Array), expect.any(Array)],
      });
      const uploads = vi.mocked(uploadToTitlecat).mock.calls;
      expect(uploads.map(([path]) => path)).toEqual([
        "/api/sessions/thread-archive/stage",
        "/api/sessions/thread-archive/stage",
      ]);
      expect(await uploads[1]![1].body.slice(4).text()).toBe(chart);
      expect(mint).toHaveBeenCalledTimes(1);
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.filter(([input]) =>
            String(input instanceof Request ? input.url : input).endsWith(
              "/api/assets/test/chart.html",
            ),
          ),
      ).toHaveLength(1);
    },
  );
});

it("streams the original T3 thread and opens only attachments that belong to this session", async () => {
  const thread = threadWithHistory("original", 1);
  const local = threadWithHistory("other-view", 1);
  const id = "thread:" + "6".repeat(32);
  const fileId = "original-f9716faf-9716-4251-94ae-a7db5d7d29a6-txt";
  const htmlId = "original-9f293217-5eaf-44ab-9c22-bbe878bfd3c0-html";
  const chart = "<!doctype html><button>Monthly report</button>";
  const fileBody = "January 12\nFebruary 34";
  const imageId = "original-da555c7b-24c1-4251-94ae-a7db5d7d29a6-png";
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  const user = thread.items[0]!;
  if (user.type !== "user_message") throw new Error("Missing prompt");
  const reply = thread.items[1]!;
  if (reply.type !== "assistant_message") throw new Error("Missing answer");
  const published = {
    ...thread,
    items: [
      {
        ...user,
        text: "Compare the report [private] 1780000000000",
        attachments: [
          {
            type: "image" as const,
            id: imageId,
            mimeType: "image/png",
            sizeBytes: png.length,
            name: "chart.png",
          },
          {
            type: "file" as const,
            id: fileId,
            mimeType: "text/plain",
            sizeBytes: fileBody.length,
            name: "sales.txt",
          },
        ],
      },
      {
        ...reply,
        id: TurnItemId.make("analysis"),
        ordinal: 1,
        type: "reasoning" as const,
        text: "Comparing the two months.",
      },
      {
        ...reply,
        id: TurnItemId.make("lookup"),
        ordinal: 2,
        type: "dynamic_tool" as const,
        toolName: "titlecat.lookup_report",
        input: { month: "January" },
        outputOmitted: true,
      },
      {
        ...reply,
        id: TurnItemId.make("chart"),
        ordinal: 3,
        type: "dynamic_tool" as const,
        toolName: "html_render",
        input: { title: "Monthly report" },
        output: { htmlRender: { attachmentId: htmlId, title: "Monthly report", height: 275 } },
      },
      { ...reply, ordinal: 4, text: "Revenue **grew** in February." },
    ],
  };
  const child = {
    ...threadWithHistory("settled-review", 1),
    providerSubagentOf: thread.id,
    olderSettled: true as const,
  };
  using _environment = installFakeEnvironment([published, child, local]);
  const mint = vi.fn(({ resource }: { resource: { attachmentId: string } }) =>
    Effect.succeed({
      relativeUrl: "/api/assets/fixture/" + resource.attachmentId,
      expiresAt: Date.now() + 60_000,
    }),
  );
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, mint);
  using _detail = answerRpc(ORCHESTRATION_V2_WS_METHODS.getTurnItem, () =>
    Effect.succeed({
      item: {
        ...published.items[2]!,
        outputOmitted: false,
        output: { text: "Checked 2 records", token: "hidden-credential" },
      },
    }),
  );
  const previous = globalThis.fetch;
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/fixture/" + imageId))
      return new Response(png, { headers: { "content-type": "image/png" } });
    if (url.endsWith("/fixture/" + fileId))
      return new Response(fileBody, { headers: { "content-type": "text/plain" } });
    if (url.endsWith("/fixture/" + htmlId))
      return new Response(chart, { headers: { "content-type": "text/html" } });
    return previous(input, init);
  });
  const requests = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  let ticketId = 0;
  let frames = "";
  let root: ReadableStreamDefaultController<Uint8Array> | undefined;
  onTestFinished(() => {
    vi.mocked(openTitlecatStream).mockResolvedValue(new Response(null, { status: 404 }));
    forgetPublication(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  });
  vi.mocked(openTitlecatStream).mockImplementation(async (path, signal, body) => {
    if (path.endsWith("read-live") && body && !(body instanceof Blob)) {
      const ticket = (++ticketId).toString(16).padStart(32, "0");
      const notice = readLiveEvent({
        event: "change",
        data: JSON.stringify({
          source: body.subagents ? "thread-subagent-read" : "thread-read",
          ticket,
          ...body,
        }),
      });
      if (
        notice?.kind !== "change" ||
        (notice.notice.source !== "thread-read" && notice.notice.source !== "thread-subagent-read")
      )
        throw new Error("Bad notice");
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          requests.set(ticket, controller);
          if (body.op === "stream" && !body.subagents) root = controller;
        },
      });
      const read = notice.notice;
      signal.addEventListener(
        "abort",
        () => {
          requests.delete(ticket);
          hostThreadRead({ ...read, op: "close" });
        },
        { once: true },
      );
      hostThreadRead(read);
      return new Response(stream);
    }
    if (path.includes("answer-live") && body instanceof Blob) {
      const params = new URL(path, "https://test.invalid").searchParams;
      const ticket = params.get("ticket")!;
      const dest = requests.get(ticket);
      if (!dest) return new Response(null, { status: 400 });
      const data = await body.arrayBuffer();
      frames += new TextDecoder().decode(data);
      dest.enqueue(new Uint8Array(data));
      if (params.get("state") !== "more") {
        dest.close();
        requests.delete(ticket);
      }
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  });
  await using _app = await openChat("/" + ENVIRONMENT_ID + "/" + local.id);
  await expect.element(page.getByText("Answer 0 for other-view.")).toBeVisible();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  setPublication({ ref, id, status: "public", version: 1, completed: true });
  await using screen = await render(
    <div className="fixed inset-0 z-[3000] flex h-[860px] flex-col bg-background">
      <ConnectedTeamThread
        session={{
          source: "thread",
          id,
          title: "Shared chat",
          owner: "author@example.test",
          author: "author@example.test",
          mine: false,
          tool: "panther",
          completed: true,
          omitted: 0,
          version: 1,
          following: false,
          canRevoke: false,
          status: "idle",
          indexing: false,
          updatedAt: "2026-01-01T00:00:00Z",
          messageCount: 2,
          offeredTo: null,
        }}
        subagents={[]}
        openSubagent={() => {}}
        onChanged={() => {}}
      >
        Offline fallback
      </ConnectedTeamThread>
    </div>,
  );
  await expect.element(screen.getByText("grew", { exact: true })).toBeVisible();
  expect(screen.getByText("grew", { exact: true }).element().tagName).toBe("STRONG");
  await expect.element(screen.getByText(/Compare the report/)).toBeVisible();
  await vi.waitFor(() =>
    expect(mint).toHaveBeenCalledWith(
      expect.objectContaining({ resource: expect.objectContaining({ attachmentId: htmlId }) }),
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: /Worked for/ }));
  await userEvent.click(screen.getByText("Used 1 tool"));
  await userEvent.click(screen.getByText("Titlecat.lookup_report"));
  await expect
    .element(screen.getByText(/Checked 2 records/).first(), { timeout: 3500 })
    .toBeVisible();
  await vi.waitFor(() => {
    expect(screen.container.querySelector<HTMLIFrameElement>("iframe")?.srcdoc).toContain(
      "Monthly report",
    );
    expect(
      Array.from(screen.container.querySelectorAll("img")).some(
        (img) => img.naturalWidth === 1 && img.src.startsWith("blob:"),
      ),
    ).toBe(true);
  });
  await userEvent.click(screen.getByText("sales.txt").first());
  await expect.element(page.getByText(/January 12/).first()).toBeVisible();
  expect(frames).toContain("Comparing the two months.");
  expect(frames).not.toContain("hidden-credential");
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  const read = ({ subagents, readId }: { subagents: readonly ThreadId[]; readId: string }) =>
    openTitlecatStream("/api/sessions/read-live", lifetime.signal, {
      id,
      readId,
      op: "stream",
      target: "",
      subagents,
    });
  await read({ subagents: [child.id], readId: "a".repeat(32) });
  await expect.poll(() => frames).toContain("Answer 0 for settled-review.");
  await read({ subagents: [local.id], readId: "b".repeat(32) });
  await expect.poll(() => frames).not.toContain("Answer 0 for other-view.");
  expect(root).toBeDefined();
  root!.close();
  await expect.element(screen.getByText(/Offline fallback/)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Compare the report");
  expect(screen.container.querySelector("iframe")).toBeNull();
});

it("leaves restarted threads untouched until the user resumes an interrupted run", async () => {
  const source = threadWithHistory("restart-case", 2);
  const interrupted = { ...source.runs[0]!, status: "interrupted" as const };
  const recovered = { ...source.runs[1]!, restartContinuationOfRunId: interrupted.id };
  const thread = { ...source, runs: [interrupted, recovered] };
  const other = threadWithHistory("interrupted-case", 1);
  const paused = { ...other.runs[0]!, status: "interrupted" as const };
  using _environment = installFakeEnvironment([thread, { ...other, runs: [paused] }], {
    acceptCommands: true,
  });
  const messages = () =>
    dispatchedCommands().filter((command) => command.type === "message.dispatch");
  const notice = page.getByRole("button", { name: "Dismiss recovery notice" });
  const resume = page.getByRole("button", { name: "Resume thread" });
  await using app = await openChat(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 1 for ${thread.id}.`)).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(readComposerDraftPrompt(scopeThreadRef(ENVIRONMENT_ID, thread.id))).toBe("");
  expect(notice.query()).toBeNull();
  await expect.element(resume).not.toBeInTheDocument();
  expect(messages()).toHaveLength(0);

  await app.navigation.navigate({ href: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(resume).toBeVisible();
  expect(readComposerDraftPrompt(scopeThreadRef(ENVIRONMENT_ID, other.id))).toBe("");
  expect(notice.query()).toBeNull();
  expect(messages()).toHaveLength(0);
  await userEvent.click(resume);
  await vi.waitFor(() =>
    expect(messages()).toEqual([expect.objectContaining({ manualContinuationOfRunId: paused.id })]),
  );
});

const linkedThreadEntries = ["Mail list", "Mail reader", "Team sessions"] as const;

async function checkLinkedThreadEntry(entry: (typeof linkedThreadEntries)[number]) {
  const original = { ...threadWithHistory("owned-old-thread", 1), olderSettled: true as const };
  const current = threadWithHistory("current-thread", 1);
  using _environment = installFakeEnvironment([current, original]);
  const id = "thread:" + "91".repeat(16);
  const missingId = "thread:" + "92".repeat(16);
  const teammateId = "thread:" + "93".repeat(16);
  const owner = "employee@example.test";
  const mailId = `county-${entry.toLowerCase().replace(" ", "-")}`;
  const messageId = `${mailId}@example.test`;
  const email = { id: `email:${messageId}`, kind: "email", title: "County inquiry" };
  const linked = {
    owner,
    ownerName: "Employee",
    mine: true,
    private: false,
    status: "idle",
    updatedAt: "2026-03-17T19:12:28Z",
    title: "County investigation",
    publicThreadTitle: "County investigation",
    publicThreadId: id,
    threadId: original.id,
    environmentId: ENVIRONMENT_ID,
    items: [email],
  };
  const sessions = [
    linked,
    {
      ...linked,
      threadId: "removed-thread",
      title: "Removed original",
      publicThreadTitle: "Removed original",
      publicThreadId: missingId,
    },
    {
      ...linked,
      mine: false,
      owner: "ana@example.test",
      ownerName: "Ana",
      publicThreadTitle: "Teammate copy",
      publicThreadId: teammateId,
    },
  ];
  let itemSessions = sessions;
  const published = sessions.map((session) => ({
    id: session.publicThreadId,
    title: session.publicThreadTitle,
    owner: session.owner,
    author: session.owner,
    mine: session.mine,
    ...(session.mine ? { environmentId: session.environmentId, threadId: session.threadId } : {}),
    source: "thread",
    tool: "panther",
    completed: true,
    version: 1,
    omitted: 0,
    following: false,
    canRevoke: false,
    indexing: false,
    messageCount: 0,
    offeredTo: null,
    status: "idle",
    updatedAt: session.updatedAt,
  }));
  const existing = vi.mocked(requestTitlecat).getMockImplementation()!;
  await vi.mocked(requestTitlecat).withImplementation(
    async (path, options) => {
      if (path === "/api/connections") {
        return { employee: owner, google: { connected: true }, slack: { connected: false } };
      }
      if (path === "/api/crm") return { accounts: [], support: null };
      if (path === "/api/workspace") {
        const request = options?.body as { path: string; query?: { q?: string } };
        if (request.path.endsWith("/profile")) return { emailAddress: owner, historyId: "1" };
        if (request.path.endsWith("/labels")) return { labels: [] };
        if (request.path.endsWith("/threads"))
          return { threads: request.query?.q ? [] : [{ id: mailId }] };
        if (request.path.endsWith(`/threads/${mailId}`)) {
          return {
            id: mailId,
            historyId: "1",
            messages: [
              {
                id: "def",
                threadId: mailId,
                internalDate: String(Date.parse("2026-03-17T19:00:00Z")),
                labelIds: ["INBOX"],
                payload: {
                  mimeType: "text/plain",
                  body: { data: btoa("Could you check this county?") },
                  headers: [
                    { name: "Subject", value: email.title },
                    { name: "From", value: "county@example.test" },
                    { name: "To", value: owner },
                    { name: "Message-ID", value: `<${messageId}>` },
                  ],
                },
              },
            ],
          };
        }
      }
      if (path === "/api/item-sessions/query") return { sessions: itemSessions };
      if (path === "/api/sessions/search") {
        const { source } = options!.body as { source: string };
        // Search responses may omit IDs. The authorized read supplies them on click.
        const summaries =
          source === "thread"
            ? published.map(
                ({ environmentId: _environment, threadId: _thread, ...summary }) => summary,
              )
            : [];
        return {
          sessions: summaries,
          nextCursor: null,
          total: summaries.length,
          owners: [],
          viewer: owner,
        };
      }
      if (path === "/api/sessions/read") {
        const { id } = options!.body as { id: string };
        return {
          session: published.find((session) => session.id === id),
          messages: [],
          viewer: owner,
          checkpoint: null,
          nextCursor: null,
        };
      }
      return existing(path, options);
    },
    async () => {
      const initialPath =
        entry === "Team sessions" ? `/sessions?session=${encodeURIComponent(id)}` : "/mail";
      await using app = await openChat(initialPath);
      const ref = scopeThreadRef(ENVIRONMENT_ID, original.id);
      const answer = page.getByText("Answer 0 for owned-old-thread.");
      const investigations = page.getByRole("dialog", { name: "Linked investigations" });
      const openOriginal = page.getByRole("button", { name: "Open original" });
      if (entry === "Mail list") {
        const more = page.getByRole("button", { name: "Show all 3 linked investigations" });
        await expect.element(more).toBeVisible();
        const mail = page.elementLocator(more.element().closest("li")!);
        const time = page.elementLocator(mail.element().querySelector("time")!);
        const add = mail.getByRole("button", { name: "Add conversation to thread" });
        const star = mail.getByRole("button", { name: "Star", exact: true });
        const avatar = page.elementLocator(
          more.element().querySelector(":scope > [aria-hidden=true]")!,
        );
        expect(mail.getByRole("button", { name: /Open thread · You/ }).query()).toBeNull();
        for (const width of [1440, 800]) {
          await page.viewport(width, 900);
          await userEvent.hover(page.elementLocator(document.body));
          await expect.element(time).toBeVisible();
          expect(add.query()).toBeNull();
          const before = avatar.element().getBoundingClientRect();
          const timestamp = time.element().getBoundingClientRect();
          await userEvent.hover(mail.getByRole("button", { name: /County inquiry/ }));
          await expect.element(add).toBeVisible();
          await expect.element(time).not.toBeVisible();
          const after = avatar.element().getBoundingClientRect();
          const addition = add.element().getBoundingClientRect();
          expect(after.toJSON()).toEqual(before.toJSON());
          expect(addition.right).toBe(timestamp.right);
          expect(star.element().getBoundingClientRect().right).toBe(addition.left);
          expect(more.element().getBoundingClientRect().left).toBeGreaterThan(addition.right);
        }
        await page.viewport(1440, 900);
        expect(readThreadShell(ref)).toBeNull();
        await userEvent.click(avatar);
        await expect.element(investigations).toBeVisible();
        expect(app.navigation.state.location.pathname).toBe("/mail");
        await userEvent.click(
          investigations
            .getByRole("listitem")
            .filter({ hasText: "County investigation" })
            .getByRole("button", { name: "Open thread" }),
        );
        await expect.element(answer).toBeVisible();
        expect(app.navigation.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${original.id}`);

        await act(() => app.navigation.navigate({ to: "/mail" }));
        await expect.element(more).toBeVisible();
        itemSessions = [linked];
        await act(refreshPresence);
        const mine = page.getByRole("button", {
          name: /Open thread · You · County investigation/,
        });
        await expect.element(mine).toBeVisible();
        expect(
          page.getByRole("button", { name: "Links for County investigation" }).query(),
        ).toBeNull();
        expect(more.query()).toBeNull();
        await userEvent.click(mine);
        await expect.element(answer).toBeVisible();
        expect(app.navigation.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${original.id}`);
        await act(() => app.navigation.navigate({ to: "/mail" }));
        return;
      }
      if (entry === "Mail reader") {
        const openLinkedInvestigations = async () => {
          await act(() => app.navigation.navigate({ href: `/mail?thread=${mailId}` }));
          const reader = page.getByRole("region", { name: "Reading pane" });
          const heading = reader.getByRole("heading", { name: "County inquiry" });
          await expect.element(heading).toBeVisible();
          const titleBar = page.elementLocator(heading.element().closest("header")!);
          const linked = titleBar.getByRole("button", {
            name: "Show all 3 linked investigations",
          });
          expect(titleBar.getByRole("button", { name: /^Links for / }).query()).toBeNull();
          await userEvent.click(linked.getByText("+2", { exact: true }));
          await expect.element(investigations).toBeVisible();
        };
        await openLinkedInvestigations();
        await userEvent.click(
          investigations
            .getByRole("listitem")
            .filter({ hasText: "Removed original" })
            .getByRole("button", { name: "Open thread" }),
        );
        await expect.element(openOriginal).toBeVisible();
        expect(app.navigation.state.location.search.session).toBe(missingId);
        await userEvent.click(openOriginal);
        const notice = page.getByRole("dialog", { name: "Original thread unavailable" });
        await expect.element(notice).toBeVisible();
        await userEvent.click(notice.getByRole("button", { name: "Dismiss notification" }));
        expect(app.navigation.state.location.search.session).toBe(missingId);

        await openLinkedInvestigations();
        await userEvent.click(
          investigations
            .getByRole("listitem")
            .filter({ hasText: "Teammate copy" })
            .getByRole("link", { name: "View thread" }),
        );
        await expect
          .element(page.getByText("Teammate copy", { exact: true }).first())
          .toBeVisible();
        expect(openOriginal.query()).toBeNull();
        expect(app.navigation.state.location.search.session).toBe(teammateId);

        return;
      }
      await expect.element(openOriginal).toBeVisible();
      expect(readThreadShell(ref)).toBeNull();
      await userEvent.click(openOriginal);
      await expect.element(answer).toBeVisible();
      expect(app.navigation.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${original.id}`);
      await act(() => app.navigation.navigate({ href: "/sessions" }));
      const row = page.getByRole("link", { name: /County investigation/ });
      await expect.element(row).toBeVisible();
      expect(readThreadShell(ref)).toBeNull();
      await userEvent.click(row);
      await expect.element(answer).toBeVisible();
      await act(() => app.navigation.navigate({ href: "/mail" }));
      openCommandPalette({ query: "sessions: County investigation" });
      await userEvent.click(page.getByRole("option", { name: /County investigation/ }));
      await expect.element(answer).toBeVisible();
      await act(() => app.navigation.navigate({ href: teamThreadAppPath(teamThreadLink(id)!)! }));
      await expect.element(answer).toBeVisible();
      expect(app.navigation.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${original.id}`);
      expect(dispatchedCommands().filter((command) => command.type === "thread.unarchive")).toEqual(
        [],
      );
    },
  );
}

it.each(linkedThreadEntries)(
  "opens linked threads from %s when an original is absent from the sidebar",
  checkLinkedThreadEntry,
);

it("opens Chrome item links in the original chat or the full Team Sessions reader", async () => {
  const owned = { ...threadWithHistory("chrome-owned-thread", 1), olderSettled: true as const };
  const { threadId, visibleTurnItems } = makeStreamingTimelineFixture(
    "**Teammate finding**\n\n[Read the source](https://example.test/)",
  );
  const publication = "thread:" + "4".repeat(32);
  const profile = "visibility-test";
  const queueKey = "pantherCapture:1";
  const tabId = 2;
  const ownedCapture = {
    id: "owned",
    tabId,
    profile,
    kind: "open-linked-session",
    newThread: false,
    destination: { environmentId: ENVIRONMENT_ID, threadId: owned.id },
  };
  type Chrome = NonNullable<ReturnType<typeof chromeRuntime.chromeSidePanel>>;
  type ChangeListener = Parameters<Chrome["storage"]["session"]["onChanged"]["addListener"]>[0];
  const changes = new Set<ChangeListener>();
  const committed = Promise.withResolvers<unknown>();
  const send = async (message: unknown) => {
    if (typeof message === "object" && message && "id" in message && message.id === "owned")
      committed.resolve(message);
    return { ok: true };
  };
  using _environment = installFakeEnvironment([owned]);
  using _accounts = vi.spyOn(chromeAccount, "getChromeTitlecatSession").mockResolvedValue({
    id: profile,
    records: true,
    workspace: true,
  });
  using _surface = vi.spyOn(chromeRuntime, "isChromeSidePanel").mockReturnValue(true);
  using _chrome = vi.spyOn(chromeRuntime, "chromeSidePanel").mockReturnValue({
    runtime: { id: "fixture", sendMessage: send },
    windows: { getCurrent: async () => ({ id: 1 }) },
    tabs: {
      query: async () => [{ id: tabId }],
      getCurrent: async () => undefined,
      create: async () => {},
      remove: async () => {},
      onActivated: { addListener: () => {}, removeListener: () => {} },
    },
    storage: {
      session: {
        get: async (key) => (key === queueKey ? { [key]: [ownedCapture] } : {}),
        set: async () => {},
        onChanged: {
          addListener: (listener) => changes.add(listener),
          removeListener: (listener) => changes.delete(listener),
        },
      },
    },
    permissions: { request: async () => true },
  });
  const projection = makeThreadProjectionFixture();
  const asset = `${threadId}-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa-html`;
  const snapshot = encodeSnapshot({
    kind: "snapshot",
    snapshotSequence: 11,
    historyCursor: null,
    hasMoreHistory: false,
    projection: {
      ...projection,
      thread: { ...projection.thread, id: threadId },
      visibleTurnItems: visibleTurnItems.slice(3).map((row) => {
        const { item } = row;
        if (item.type === "assistant_message")
          return { ...row, item: { ...item, streaming: false, status: "completed" } };
        if (item.type === "dynamic_tool")
          return {
            ...row,
            item: {
              ...item,
              toolName: "html_render",
              output: { htmlRender: { attachmentId: asset, title: "Report", height: 150 } },
            },
          };
        return row;
      }),
    },
  });
  const existing = vi.mocked(requestTitlecat).getMockImplementation()!;
  await vi.mocked(requestTitlecat).withImplementation(
    async (path, options) => {
      if (path !== "/api/sessions/read") return existing(path, options);
      return {
        session: {
          id: publication,
          source: "thread",
          title: "Teammate report",
          owner: "teammate@example.test",
          author: "teammate@example.test",
          mine: false,
          tool: "panther",
          completed: true,
          omitted: 0,
          version: 1,
          archiveVersion: 1,
          following: false,
          canRevoke: false,
          status: "idle",
          indexing: false,
          updatedAt: "2026-01-01T00:00:00Z",
          messageCount: 1,
          offeredTo: null,
        },
        messages: [],
        viewer: "employee@example.test",
        checkpoint: null,
        nextCursor: null,
      };
    },
    async () => {
      await vi.mocked(openTitlecatStream).withImplementation(
        async (path, _signal, body) => {
          if (path === "/api/sessions/thread-archive/read" && body && !(body instanceof Blob)) {
            if (body.op === "stream" && body.id === publication)
              return new Response(snapshot + "\n");
            if (body.op === "attachment" && body.target === asset)
              return new Response("<button>Open saved report</button>");
          }
          return new Response(null, { status: 404 });
        },
        async () => {
          await using app = await openChat("/");
          await expect.element(page.getByText(`Answer 0 for ${owned.id}.`)).toBeVisible();
          await expect.element(page.getByTestId("composer-editor")).toBeVisible();
          expect(await committed.promise).toMatchObject({ destination: ownedCapture.destination });
          expect(app.navigation.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${owned.id}`);

          await act(() => {
            for (const listener of changes)
              listener({
                [queueKey]: {
                  newValue: [
                    { ...ownedCapture, id: "teammate", destination: undefined, publication },
                  ],
                },
              });
          });
          const finding = page.getByText("Teammate finding", { exact: true });
          await expect.element(finding).toBeVisible();
          expect(finding.element().tagName).toBe("STRONG");
          await expect.element(page.getByRole("link", { name: /Read the source/ })).toBeVisible();
          const preview = page.getByTitle("Report", { exact: true });
          await expect
            .element(preview)
            .toHaveAttribute("src", `/${chromeRuntime.chromeThreadPreviewHtml}`);
          expect(page.getByTestId("composer-editor").query()).toBeNull();
          expect(page.getByRole("button", { name: "Open original" }).query()).toBeNull();
          expect(app.navigation.state.location.search.session).toBe(publication);
          await userEvent.click(page.getByRole("button", { name: "Back to conversation" }));
          await expect.element(page.getByText(`Answer 0 for ${owned.id}.`)).toBeVisible();
        },
      );
    },
  );
});
