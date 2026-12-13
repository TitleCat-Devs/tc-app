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
  applyCommandOutputFrame,
  EMPTY_COMMAND_OUTPUT,
} from "@t3tools/client-runtime/state/command-output";
import {
  AuthOrchestrationOperateScope,
  ChatAttachmentId,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2GetTurnItemResult,
  type OrchestrationV2TurnItem,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadTranscript,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { boundedSnapshotProjection } from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { orchestrationEnvironment } from "../../state/orchestration";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { workObjectRecord } from "../objects/workObject";
import { collectThreadArchive } from "./archiveThreadPackets";
import { liveThreadScope } from "./liveThreadScope";
import { loadTeamTranscript } from "./loadTeamTranscript";
import { projectPublicTranscript } from "./publicTranscript";

const { request, grants } = vi.hoisted(() => ({
  request: vi.fn<typeof fetch>(),
  grants: vi.fn((_environmentId: string, _scope: string) => true),
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: grants,
  environmentSession: {
    initialConfigValueAtom: () =>
      Atom.make({ environment: { capabilities: { commandOutputStreaming: true } } }),
  },
}));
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
const decodeStream = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2ThreadStreamItem),
);
const decodePage = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2ThreadHistoryPage),
);
const decodeDetail = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2GetTurnItemResult)),
);
const decodeCommand = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2CommandOutputFrame),
);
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

function localRow(item: OrchestrationV2TurnItem) {
  return { ...rows[0]!, item, sourceItemId: item.id, position: item.ordinal };
}

async function archive() {
  const packets = new Map<string, string>();
  const result = await collectThreadArchive(
    ref,
    new AbortController().signal,
    async (op, target, packet) => {
      const key = op + "/" + target;
      if (packets.has(key)) throw new Error("Repeated archive target");
      packets.set(key, packet);
    },
  );
  const snapshot = decodeStream(packets.get("stream/"));
  if (snapshot.kind !== "snapshot") throw new Error("Missing archive snapshot");
  const history: OrchestrationV2ThreadHistoryPage[] = [];
  let cursor = snapshot.historyCursor;
  while (cursor) {
    if (history.length > packets.size) throw new Error("Cyclic archive");
    const page = decodePage(packets.get("history/" + cursor));
    history.unshift(page);
    cursor = page.nextCursor;
  }
  return { ...result, packets, snapshot, history };
}

it("saves native history, full tool details and thread-owned results without private source data", async () => {
  const file = {
    type: "file" as const,
    id: ChatAttachmentId.make(threadId + "-ab123456-f566-481c-ac8e-ee88927bca21-pdf"),
    name: "report.pdf",
    sizeBytes: 120,
    mimeType: "application/pdf",
  };
  const hidden = {
    ...file,
    id: ChatAttachmentId.make(threadId + "-bc123456-f566-481c-ac8e-ee88927bca21-txt"),
    name: record.contextId + ".txt",
  };
  const answer = {
    ...file,
    id: ChatAttachmentId.make(threadId + "-ef123456-f566-481c-ac8e-ee88927bca21-pdf"),
  };
  const htmlId = threadId + "-cd123456-f566-481c-ac8e-ee88927bca21-html";
  const imageId = "e".repeat(32);
  const tool = {
    ...base("report", historyRunId, 3),
    type: "dynamic_tool" as const,
    toolName: "report",
    input: { sessionToken: "secret-session", count: 2 },
  };
  const thought = {
    ...base("thinking", historyRunId, 1),
    type: "reasoning" as const,
    text: "Visible reasoning",
    streaming: false,
  };
  const photo = {
    ...tool,
    ...base("photo", historyRunId, 5),
    toolName: "image_gen.imagegen",
  };
  const saved = {
    status: "completed",
    savedPath: "/tmp/generated_images/example/ig_" + imageId + ".png",
  };
  const items = [
    {
      ...rows[0]!,
      visibility: "inherited" as const,
      sourceThreadId: ThreadId.make("foreign"),
      item: { ...prompt, text: "inherited prompt" },
    },
    localRow({
      ...prompt,
      context: {
        version: 1,
        records: [
          {
            ...record,
            payload: {
              kind: "email",
              source: "Email",
              title: "Status report",
              body: "hidden body",
              completeFile: hidden.name,
            },
          },
        ],
      },
      attachments: [
        file,
        hidden,
        { ...file, id: ChatAttachmentId.make("foreign-ab123456-f566-481c-ac8e-ee88927bca21-pdf") },
      ],
    }),
    localRow({ ...thought, text: "Visible…", textOmitted: true }),
    localRow({
      ...base("test", historyRunId, 2),
      type: "command_execution",
      input: "vp test",
      outputOmitted: true,
    }),
    localRow({ ...tool, outputOmitted: true }),
    localRow({
      ...tool,
      ...base("chart", historyRunId, 4),
      toolName: "html_render",
      output: { htmlRender: { attachmentId: htmlId, title: "Results", height: 300 } },
    }),
    localRow({ ...photo, outputOmitted: true }),
    localRow({
      ...base("question", historyRunId, 6),
      type: "user_input_request",
      requestId: RuntimeRequestId.make("question"),
      questions: [],
      questionAnswer: {
        requestId: "question",
        answers: {},
        attachmentsByQuestionId: { reply: [answer] },
      },
    }),
  ];
  const output = [
    { type: "text", text: "Tool result /api/assets/secret-signed/file" },
    { type: "image", mimeType: "image/png" },
  ];
  using _details = vi.spyOn(orchestrationEnvironment, "turnItem").mockImplementation(({ input }) =>
    Atom.make(
      AsyncResult.success({
        item:
          input.itemId === tool.id
            ? { ...tool, output }
            : input.itemId === photo.id
              ? { ...photo, output: saved }
              : thought,
      }),
    ),
  );
  using _command = vi.spyOn(orchestrationEnvironment.v2, "commandOutput").mockReturnValue(
    Atom.make(
      AsyncResult.success(
        applyCommandOutputFrame(EMPTY_COMMAND_OUTPUT, {
          kind: "replace",
          text: "Passed\nBearer secret-command",
          truncated: false,
          running: false,
        }),
      ),
    ),
  );
  request
    .mockResolvedValueOnce(Response.json(encodeBounded(bounded)))
    .mockResolvedValueOnce(Response.json(encodePage({ ...page, items: items.slice(3) })))
    .mockResolvedValueOnce(
      Response.json(
        encodePage({ ...page, items: items.slice(0, 3), nextCursor: null, hasMoreHistory: false }),
      ),
    );
  const { sequence, packets, assets, snapshot, history } = await archive();
  expect(sequence).toBe(bounded.snapshotSequence);
  expect(boundedSnapshotProjection(snapshot).visibleTurnItems.at(-1)?.item).toMatchObject({
    text: "Final answer",
  });
  expect(history.flatMap((entry) => entry.items.map((row) => row.sourceItemId))).toEqual(
    items.slice(1).map((row) => row.sourceItemId),
  );
  expect(assets.get(file.id)).toMatchObject({ _tag: "attachment", attachmentId: file.id });
  expect(assets.get(htmlId)).toMatchObject({ _tag: "attachment", disposition: "inline" });
  expect(assets.get(imageId)).toMatchObject({ _tag: "media-file", threadId });
  expect(history.at(-1)?.items.find(({ item }) => item.id === photo.id)?.item).toMatchObject({
    output: saved,
  });
  expect(assets.get(answer.id)).toMatchObject({ _tag: "attachment", attachmentId: answer.id });
  expect(assets.get(JSON.stringify([tool.id, 0]))).toEqual({
    _tag: "tool-output-image",
    threadId,
    itemId: tool.id,
    index: 0,
  });
  expect(assets.size).toBe(5);
  expect(decodeDetail(packets.get("item/thinking")).item).toEqual(thought);
  expect(decodeDetail(packets.get("item/report")).item).toMatchObject({
    input: { count: 2 },
    output: [{ type: "text", text: "Tool result /api/assets/[redacted]/file" }, { type: "image" }],
  });
  expect(decodeCommand(packets.get("command/test"))).toMatchObject({
    text: "Passed\n[redacted]",
    running: false,
  });
  const serialized = Array.from(packets.values()).join("");
  expect(serialized).toContain("Status report");
  expect(serialized).not.toMatch(/hidden body|secret-|test-token|inherited prompt|foreign-/);
  expect(serialized).not.toContain(hidden.id);
});

it("ignores an image result that arrives after its thread snapshot was replaced", async () => {
  const scope = liveThreadScope(ref);
  const signal = new AbortController().signal;
  const reading = Promise.withResolvers<void>();
  const result = Promise.withResolvers<OrchestrationV2GetTurnItemResult>();
  using _detail = vi.spyOn(orchestrationEnvironment, "turnItem").mockReturnValue(
    Atom.make(
      Effect.promise(() => {
        reading.resolve();
        return result.promise;
      }),
    ),
  );
  const image = {
    ...base("replaced", historyRunId, 1),
    type: "dynamic_tool" as const,
    toolName: "image_gen.imagegen",
    input: null,
  };
  await scope.packet({ ...bounded, kind: "snapshot" }, signal);
  const pending = scope.history(
    { ...page, items: [localRow({ ...image, outputOmitted: true })] },
    signal,
  );
  await reading.promise;
  await scope.packet(
    { ...bounded, kind: "snapshot", historyCursor: null, hasMoreHistory: false },
    signal,
  );
  const key = "a".repeat(32);
  result.resolve({
    item: {
      ...image,
      output: {
        status: "completed",
        savedPath: "/tmp/generated_images/example/ig_" + key + ".png",
      },
    },
  });
  await expect(pending).rejects.toThrow();
  expect(scope.asset(key)).toBeUndefined();
  expect(scope.item(image.id, false)).toBeUndefined();
});

it("keeps unchanged history byte-identical across shifted T3 pages and a new snapshot sequence", async () => {
  const capture = async (count: number, step: number) => {
    const items = Array.from({ length: count }, (_, index) =>
      localRow({
        ...base("work-" + index, historyRunId, index),
        type: "reasoning",
        text: "Step " + index,
        streaming: false,
      }),
    );
    const cursor = (index: number) => count + "-" + index;
    request.mockResolvedValueOnce(
      Response.json(
        encodeBounded({
          ...bounded,
          historyCursor: cursor(count - 1),
          snapshotSequence: count,
          projection: { ...bounded.projection, visibleTurnItems: items.slice(-1) },
        }),
      ),
    );
    for (let end = count - 1; end > 0; end -= step) {
      const start = Math.max(end - step, 0);
      request.mockResolvedValueOnce(
        Response.json(
          encodePage({
            items: items.slice(start, end).map((row, position) => ({ ...row, position })),
            snapshotSequence: count,
            nextCursor: start ? cursor(start) : null,
            hasMoreHistory: !!start,
          }),
        ),
      );
    }
    const result = await archive();
    expect(result.history.flatMap((page) => page.items.map((row) => row.item))).toEqual(
      items.slice(0, -1).map((row) => row.item),
    );
    return result;
  };
  const first = await capture(376, 82);
  const second = await capture(382, 111);
  const unchanged = [...first.packets].filter(([key]) => key.startsWith("history/through-"));
  expect(unchanged.length).toBeGreaterThan(0);
  for (const [key, bytes] of unchanged) expect(second.packets.get(key)).toBe(bytes);
});

it("refuses a stale page, mismatched tool result or revoked write before advancing the archive", async () => {
  const read = () => Response.json(encodeBounded(bounded));
  request
    .mockResolvedValueOnce(read())
    .mockResolvedValueOnce(Response.json(encodePage({ ...page, snapshotSequence: 1 })));
  await expect(archive()).rejects.toThrow("stale");
  const tool = rows[4]!.item;
  if (tool.type !== "dynamic_tool") throw new Error("Missing tool fixture");
  using _detail = vi
    .spyOn(orchestrationEnvironment, "turnItem")
    .mockReturnValue(
      Atom.make(AsyncResult.success({ item: { ...tool, threadId: ThreadId.make("foreign") } })),
    );
  request.mockResolvedValueOnce(read()).mockResolvedValueOnce(
    Response.json(
      encodePage({
        ...page,
        items: [localRow({ ...tool, outputOmitted: true })],
      }),
    ),
  );
  await expect(archive()).rejects.toThrow("Wrong thread item");
  request.mockResolvedValueOnce(read());
  const controller = new AbortController();
  const reason = new Error("Session ended");
  await expect(
    collectThreadArchive(ref, controller.signal, async () => {
      controller.abort(reason);
    }),
  ).rejects.toBe(reason);
  expect(request).toHaveBeenCalledTimes(5);
});
