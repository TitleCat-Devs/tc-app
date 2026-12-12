import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  NodeId,
  type OrchestrationV2ProviderThread,
  ProviderDriverKind,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadStateAtom } from "../../state/threads";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { isPrivateWithdrawalPending, readMySessions } from "../links/itemSessionsStore";
import { requestTitlecat, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { createPrivateArchiveCopies } from "./usePrivateArchiveCopies";

vi.mock("../../state/primaryEnvironment", () => ({ localEnvironmentIdAtom: Atom.make("local") }));
vi.mock("../../state/shell", () => ({
  liveShellEnvironmentIdsAtom: Atom.make(new Set(["local"])),
}));
vi.mock("../../state/threads", () => ({ environmentThreadStateAtom: vi.fn() }));
vi.mock("../links/itemSessionsStore", () => ({
  readMySessions: vi.fn(),
  isPrivateWithdrawalPending: vi.fn(),
}));
vi.mock("../titlecat/titlecatAdmin", () => ({
  requestTitlecat: vi.fn(),
  titlecatSessionId: vi.fn(),
}));

const base = makeThreadProjectionFixture();
const threadId = base.thread.id;
const environmentId = EnvironmentId.make("local");
const ref = { threadId, environmentId };

function provider(kind: string, nativeId: string): OrchestrationV2ProviderThread {
  const driver = ProviderDriverKind.make(kind);
  return {
    id: ProviderThreadId.make("provider-" + nativeId),
    appThreadId: threadId,
    driver,
    providerInstanceId: base.thread.providerInstanceId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId, strength: "strong" },
    providerSessionId: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    createdAt: base.updatedAt,
    updatedAt: base.updatedAt,
  };
}

function setup() {
  vi.useFakeTimers();
  vi.mocked(titlecatSessionId).mockReturnValue("first");
  vi.mocked(readMySessions).mockReturnValue(
    new Map([
      [
        scopedThreadKey(ref),
        {
          ...ref,
          private: true,
          items: [],
          title: "never send",
          status: "idle",
        },
      ],
    ]),
  );
  vi.mocked(isPrivateWithdrawalPending).mockReturnValue(false);
  const post = vi.mocked(requestTitlecat).mockResolvedValue({ ok: true });
  const state = Atom.make(
    AsyncResult.success<EnvironmentThreadState>(EMPTY_ENVIRONMENT_THREAD_STATE),
  );
  vi.mocked(environmentThreadStateAtom).mockReturnValue(state);
  const copies = createPrivateArchiveCopies("first", environmentId);
  const unwatch = copies.watch(threadId);
  return {
    copies,
    post,
    update(
      providerThreads: OrchestrationV2ProviderThread[],
      status: EnvironmentThreadState["status"] = "live",
      id = threadId,
    ) {
      appAtomRegistry.set(
        state,
        AsyncResult.success<EnvironmentThreadState>({
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status,
          data: Option.some({ ...base, thread: { ...base.thread, id }, providerThreads }),
        }),
      );
    },
    [Symbol.dispose]() {
      unwatch();
      copies.stop();
    },
  };
}

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

it("withdraws only the marked thread's strong native IDs, including providers replaced before confirmation", async () => {
  using test = setup();
  vi.mocked(isPrivateWithdrawalPending).mockReturnValue(true);
  const codex = provider("codex", "earlier");
  const other = ThreadId.make("other");
  test.update([provider("codex", "cached")], "synchronizing");
  test.update([provider("codex", "wrong-projection")], "live", other);
  test.update([
    codex,
    {
      ...codex,
      appThreadId: other,
      nativeThreadRef: provider("codex", "inherited").nativeThreadRef,
    },
    { ...provider("codex", "child"), ownerNodeId: NodeId.make("child") },
    { ...codex, nativeThreadRef: { driver: codex.driver, nativeId: "weak", strength: "weak" } },
    { ...codex, nativeThreadRef: provider("cursor", "mismatched").nativeThreadRef },
    provider("acpRegistry", "unsupported"),
    provider("codex", "invalid:id"),
  ]);
  const later = [provider("claudeAgent", "second"), provider("cursor", "third")];
  test.update(later);
  await vi.runAllTimersAsync();
  expect(test.post).not.toHaveBeenCalled();
  vi.mocked(isPrivateWithdrawalPending).mockReturnValue(false);
  test.copies.sync();
  test.update([...later]);
  await vi.runAllTimersAsync();
  test.update([codex]);
  test.copies.sync();
  await vi.runAllTimersAsync();
  expect(test.post.mock.calls).toEqual([
    [
      "/api/sessions/private-copies",
      {
        method: "POST",
        signal: expect.any(AbortSignal),
        body: {
          ...ref,
          copies: [
            { tool: "codex", sessionId: "earlier" },
            { tool: "claude", sessionId: "second" },
            { tool: "cursor", sessionId: "third" },
          ],
        },
      },
    ],
  ]);
});

it("retries unacknowledged batches, drains additions, and discards queued work on login change", async () => {
  using test = setup();
  const gate = Promise.withResolvers<unknown>();
  test.post
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ok: false })
    .mockReturnValueOnce(gate.promise);
  test.update(Array.from({ length: 33 }, (_, i) => provider("codex", "session-" + i)));
  await vi.runAllTimersAsync();
  test.update([provider("codex", "new")]);
  await vi.runAllTimersAsync();
  expect(test.post).toHaveBeenCalledTimes(3);
  gate.resolve({ ok: true });
  await vi.runAllTimersAsync();
  expect(test.post.mock.calls.map(([, options]) => options?.body)).toEqual([
    ...Array.from({ length: 3 }, () => ({
      ...ref,
      copies: Array.from({ length: 32 }, (_, i) => ({ tool: "codex", sessionId: "session-" + i })),
    })),
    {
      ...ref,
      copies: [
        { tool: "codex", sessionId: "session-32" },
        { tool: "codex", sessionId: "new" },
      ],
    },
  ]);
  test.update([provider("codex", "late")]);
  vi.mocked(titlecatSessionId).mockReturnValue("second");
  await vi.runAllTimersAsync();
  expect(test.post).toHaveBeenCalledTimes(4);
});

it("ignores ambiguous IDs, bounds failed writes and resumes only unacknowledged IDs on reconnect", async () => {
  using test = setup();
  const marked = readMySessions();
  vi.mocked(readMySessions).mockReturnValue(new Map());
  const shared = provider("codex", "shared");
  const unique = provider("codex", "unique");
  test.update([shared, unique]);
  await vi.runAllTimersAsync();
  expect(test.post).not.toHaveBeenCalled();

  const other = ThreadId.make("other");
  const unwatch = test.copies.watch(other);
  test.update([{ ...shared, appThreadId: other }], "live", other);
  unwatch();
  vi.mocked(readMySessions).mockReturnValue(marked);
  test.post.mockRejectedValue(new Error("offline"));
  test.copies.sync();
  await vi.runAllTimersAsync();
  test.update([shared, unique]);
  test.copies.sync();
  await vi.runAllTimersAsync();
  expect(test.post).toHaveBeenCalledTimes(4);

  test.post.mockResolvedValue({ ok: true });
  test.copies.sync(marked, true);
  await vi.runAllTimersAsync();
  test.copies.sync(marked, true);
  await vi.runAllTimersAsync();
  expect(test.post).toHaveBeenCalledTimes(5);
  expect(test.post.mock.lastCall?.[1]?.body).toEqual({
    ...ref,
    copies: [{ tool: "codex", sessionId: "unique" }],
  });
});
