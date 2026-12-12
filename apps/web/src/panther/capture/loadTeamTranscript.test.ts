import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionCatalogEntry,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type NetworkStatus,
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { layerRemoteHttpClient, type RpcSession } from "@t3tools/client-runtime/rpc";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadTranscript,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { workObjectRecord } from "../objects/workObject";
import { loadTeamTranscript } from "./loadTeamTranscript";
import { projectPublicTranscript } from "./publicTranscript";

const { request, grants } = vi.hoisted(() => ({
  request: vi.fn<typeof fetch>(),
  grants: vi.fn((_environmentId: string, _scope: string) => true),
}));
vi.mock("../../state/session", () => ({ readEnvironmentScope: grants }));
vi.mock("../../state/shell", () => ({ environmentShell: {} }));
vi.mock("../../connection/runtime", () => {
  const registry = Layer.unwrap(
    Effect.gen(function* () {
      const target = new PrimaryConnectionTarget({
        environmentId: ref.environmentId,
        label: "Test",
        httpBaseUrl: "https://team.example.test",
        wsBaseUrl: "wss://team.example.test",
      });
      const supervisor = Layer.mock(EnvironmentSupervisor.EnvironmentSupervisor)({
        target,
        session: yield* SubscriptionRef.make<Option.Option<RpcSession>>(Option.none()),
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
          Option.some({
            target,
            environmentId: target.environmentId,
            label: target.label,
            httpBaseUrl: target.httpBaseUrl,
            socketUrl: target.wsBaseUrl + "/ws",
            httpAuthorization: { _tag: "Bearer", token: "test-token" },
          }),
        ),
      });
      return Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
        entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
          new Map(),
        ),
        networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
        run: (environmentId, effect) =>
          environmentId === target.environmentId
            ? Effect.provide(effect, supervisor)
            : Effect.die("Wrong environment"),
      });
    }),
  );
  return {
    connectionAtomRuntime: Atom.runtime(Layer.merge(registry, layerRemoteHttpClient(request))),
  };
});

const {
  threadId,
  runId,
  historyRunId,
  base,
  visibleTurnItems: rows,
} = makeStreamingTimelineFixture("Final answer");
const ref = { threadId, environmentId: EnvironmentId.make("office") };
const projection = makeThreadProjectionFixture();
const prompt = rows[0]!.item;
const reply = rows[5]!.item;
if (prompt.type !== "user_message" || reply.type !== "assistant_message")
  throw new Error("Missing transcript fixture");
const record = workObjectRecord({ kind: "email", source: "Mail", title: "Test", body: "Local" });
const transcript = {
  threadId,
  title: "Investigation",
  updatedAt: reply.updatedAt,
  items: [
    { ...rows[0]!, item: { ...prompt, context: { version: 1, records: [record] } } },
    ...rows.slice(1, 5),
    {
      ...rows[5]!,
      item: { ...reply, phase: "final_answer", status: "completed", streaming: false },
    },
  ],
} satisfies OrchestrationV2ThreadTranscript;
const bounded = {
  snapshotSequence: 11,
  historyCursor: "first",
  hasMoreHistory: true,
  latestLocalTurnOrdinal: reply.ordinal,
  turnItemsOmitLocalVisible: true,
  projection: {
    ...projection,
    thread: { ...projection.thread, id: threadId, title: transcript.title },
    updatedAt: transcript.updatedAt,
    visibleTurnItems: [
      {
        ...rows[5]!,
        item: {
          ...reply,
          phase: "final_answer",
          status: "completed",
          streaming: false,
          text: "",
          textOmitted: true,
        },
      },
    ],
    messages: [
      {
        id: reply.messageId,
        threadId,
        runId,
        nodeId: null,
        createdBy: "agent",
        creationSource: "provider",
        role: "assistant",
        text: reply.text,
        attachments: [],
        streaming: false,
        createdAt: reply.updatedAt,
        updatedAt: reply.updatedAt,
      },
    ],
  },
} satisfies OrchestrationV2ThreadBoundedSnapshot;
const page = {
  snapshotSequence: bounded.snapshotSequence + 1,
  items: transcript.items.slice(1, 5),
  nextCursor: "second",
  hasMoreHistory: true,
} satisfies OrchestrationV2ThreadHistoryPage;

const encodeTranscript = Schema.encodeSync(OrchestrationV2ThreadTranscript);
const encodeBounded = Schema.encodeSync(OrchestrationV2ThreadBoundedSnapshot);
const encodePage = Schema.encodeSync(OrchestrationV2ThreadHistoryPage);
const load = (signal = new AbortController().signal) => loadTeamTranscript(ref, signal);

function invalid(reason = "thread_transcript_too_large") {
  return Response.json(
    {
      _tag: "EnvironmentRequestInvalidError",
      code: "invalid_request",
      reason,
      traceId: "test",
    },
    { status: 400 },
  );
}

function denied() {
  return Response.json(
    {
      _tag: "EnvironmentScopeRequiredError",
      code: "insufficient_scope",
      requiredScope: "orchestration:read",
      traceId: "test",
    },
    { status: 403 },
  );
}

beforeEach(() => {
  grants.mockReset();
  request.mockReset();
});

it("recovers the same conversation across windows, including context and tool boundaries", async () => {
  request.mockResolvedValueOnce(Response.json(encodeTranscript(transcript)));
  const normal = await load();
  expect(normal).toEqual(transcript);
  expect(request).toHaveBeenCalledTimes(1);
  request
    .mockResolvedValueOnce(invalid())
    .mockResolvedValueOnce(Response.json(encodeBounded(bounded)))
    .mockResolvedValueOnce(Response.json(encodePage(page)))
    .mockResolvedValueOnce(
      Response.json(
        encodePage({
          ...page,
          items: transcript.items.slice(0, 1),
          nextCursor: null,
          hasMoreHistory: false,
        }),
      ),
    );
  const loaded = await load();
  expect(loaded).toMatchObject({
    title: transcript.title,
    updatedAt: transcript.updatedAt,
    threadId,
  });
  expect(loaded.items[0]!.item).toMatchObject({ context: { records: [record] } });
  expect(JSON.stringify(loaded)).not.toMatch(/vp test|Test failed|index\.ts|Contents|read_file/);
  expect(projectPublicTranscript(loaded, runId)).toEqual(projectPublicTranscript(normal, runId));
  expect(projectPublicTranscript(loaded, runId)).toMatchObject({
    messages: [
      { text: "Inspect" },
      { text: "Done" },
      { text: "Continue" },
      { text: "Final answer" },
    ],
    turn: { answered: true, usedIntegration: true },
  });
  expect(
    request.mock.calls.slice(2).map(([url, init]) => {
      const address = new URL(String(url));
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer test-token");
      expect(headers.get(ORCHESTRATION_PROTOCOL_HEADER)).toBe(ORCHESTRATION_PROTOCOL_VERSION_TEXT);
      expect(address.searchParams.has("deferWork")).toBe(false);
      expect(address.searchParams.has("view")).toBe(false);
      return [address.pathname.split("/").at(-1), address.searchParams.get("cursor")];
    }),
  ).toEqual([
    ["bounded", null],
    ["history", "first"],
    ["history", "second"],
  ]);
});

it("keeps work markers across page boundaries without retaining diffs or inherited messages", async () => {
  const file = {
    ...base("edit", historyRunId, 4),
    type: "file_change" as const,
    title: "Edited private.txt",
    fileName: "private.txt",
    diffStr: "private diff",
  };
  const newest = {
    ...bounded,
    projection: {
      ...bounded.projection,
      visibleTurnItems: [
        { ...rows[1]!, item: file, sourceItemId: file.id },
        ...transcript.items.slice(3),
      ],
    },
  };
  const inherited = {
    ...rows[0]!,
    visibility: "inherited" as const,
    sourceThreadId: ThreadId.make("parent"),
  };
  const oldest = {
    ...page,
    items: [inherited, ...transcript.items.slice(0, 3)],
    nextCursor: null,
    hasMoreHistory: false,
  };
  request
    .mockResolvedValueOnce(invalid())
    .mockResolvedValueOnce(Response.json(encodeBounded(newest)))
    .mockResolvedValueOnce(Response.json(encodePage(oldest)));
  const recovered = await load();
  expect(JSON.stringify(recovered)).not.toMatch(/private\.txt|private diff|"parent"/);
  expect(projectPublicTranscript(recovered)).toMatchObject({
    messages: [{ text: "Inspect" }, { text: "Continue" }, { text: "Final answer" }],
  });
});

it("keeps unavailable text marked for the projector without losing the other exchanges", async () => {
  const missing = { ...bounded, projection: { ...bounded.projection, messages: [] } };
  const partial = {
    ...transcript,
    items: [...transcript.items.slice(0, 5), ...missing.projection.visibleTurnItems],
  };
  request
    .mockResolvedValueOnce(Response.json(encodeTranscript(partial)))
    .mockResolvedValueOnce(invalid())
    .mockResolvedValueOnce(Response.json(encodeBounded(missing)))
    .mockResolvedValueOnce(
      Response.json(
        encodePage({
          ...page,
          items: transcript.items.slice(0, 5),
          hasMoreHistory: false,
          nextCursor: null,
        }),
      ),
    );
  expect(await load()).toEqual(partial);
  const recovered = await load();
  expect(recovered.items.at(-1)?.item).toMatchObject({ textOmitted: true });
  expect(projectPublicTranscript(recovered)).toMatchObject({
    incomplete: true,
    messages: [{ text: "Inspect" }, { text: "Done" }, { text: "Continue" }],
  });
});

it("does not use history to recover other errors or a mismatched transcript", async () => {
  request.mockResolvedValueOnce(denied());
  await expect(load()).rejects.toMatchObject({ _tag: "EnvironmentScopeRequiredError" });
  request.mockResolvedValueOnce(invalid("invalid_history_cursor"));
  await expect(load()).rejects.toMatchObject({ reason: "invalid_history_cursor" });
  request.mockResolvedValueOnce(
    Response.json(encodeTranscript({ ...transcript, threadId: ThreadId.make("other") })),
  );
  await expect(load()).rejects.toThrow("Unexpected transcript thread");
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([
  { ...page, nextCursor: null },
  { ...page, nextCursor: "first" },
  { ...page, detached: true as const },
  { ...page, snapshotSequence: bounded.snapshotSequence - 1 },
  { ...page, items: transcript.items.slice(-1) },
  { ...page, items: [{ ...rows[1]!, sourceThreadId: ThreadId.make("other") }] },
])("rejects a partial or inconsistent history page %#", async (partial) => {
  request
    .mockResolvedValueOnce(invalid())
    .mockResolvedValueOnce(Response.json(encodeBounded(bounded)))
    .mockResolvedValueOnce(Response.json(encodePage(partial)));
  await expect(load()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(3);
});

it("discards partial history if the server or the local session revokes access", async () => {
  request
    .mockResolvedValueOnce(invalid())
    .mockResolvedValueOnce(Response.json(encodeBounded(bounded)))
    .mockResolvedValueOnce(denied());
  await expect(load()).rejects.toMatchObject({ _tag: "EnvironmentScopeRequiredError" });
  request.mockResolvedValueOnce(invalid()).mockImplementationOnce(async () => {
    grants.mockImplementation((_, scope) => scope !== AuthOrchestrationOperateScope);
    return Response.json(encodeBounded(bounded));
  });
  await expect(load()).rejects.toThrow("Missing transcript permission");
  expect(request).toHaveBeenCalledTimes(5);
});

it("interrupts a pending history read and never starts another request after cancellation", async () => {
  const controller = new AbortController();
  const pending = Promise.withResolvers<AbortSignal>();
  request
    .mockResolvedValueOnce(invalid())
    .mockResolvedValueOnce(Response.json(encodeBounded(bounded)))
    .mockImplementationOnce((_, init) => {
      pending.resolve(init!.signal!);
      return new Promise(() => {});
    });
  const loading = load(controller.signal);
  const inFlight = await pending.promise;
  controller.abort();
  await expect(loading).rejects.toBe(controller.signal.reason);
  expect(inFlight.aborted).toBe(true);
  await expect(load(controller.signal)).rejects.toBe(controller.signal.reason);
  expect(request).toHaveBeenCalledTimes(3);
});
