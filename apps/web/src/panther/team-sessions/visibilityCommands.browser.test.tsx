import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { OrchestrationV2ThreadTranscript, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "../../AppRoot";
import "../../components/ChatView";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { attachWorkObjectsToComposer } from "../panel/pantherComposerContextStore";
import { requestTitlecat } from "../titlecat/titlecatAdmin";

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
  isTitlecatSignedIn: () => true,
  titlecatSessionId: () => null,
  requestTitlecat: vi.fn().mockImplementation(async (path: string) => {
    if (path === "/api/item-sessions") return { ok: true, delta: true, private: true, items: [] };
    if (path === "/api/sessions/thread-index")
      return { threads: [], privateVersion: "a".repeat(64) };
    if (path === "/api/sessions/sync-thread") return { ok: true, id: "thread:" + "b".repeat(32) };
    throw new Error("Offline test");
  }),
}));

const visibility = (label: string) =>
  page.getByRole("button", { name: "Thread visibility, " + label });
const encodeTranscript = Schema.encodeSync(OrchestrationV2ThreadTranscript);

async function openChat(path: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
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
  await userEvent.click(page.getByRole("menuitemradio", { name: /Private/ }));
  await expect.element(visibility("Private")).toBeVisible();
  expect(store.getComposerDraft(target)?.prompt).toBe(text);
  expect(
    dispatchedCommands().filter((command) => command.type === "message.dispatch"),
  ).toHaveLength(0);
});

function serveTranscript(thread: ReturnType<typeof threadWithHistory>, text: string) {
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
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) =>
      String(input instanceof Request ? input.url : input).endsWith(`/${thread.id}/transcript`)
        ? Response.json(transcript)
        : fetch(input, init),
    );
}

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
      projectionVersion: 2,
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
