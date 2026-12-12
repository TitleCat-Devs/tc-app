import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { workObjectRecord } from "../objects/workObject";
import { containsLikelySecret, hasShareablePrompt, isPrivateProjection } from "./capturePrivacy";
import { checkpointReplies } from "./checkpointReplies";
import { createSessionCapture, HEARTBEAT_MS } from "./sessionCapture";

const shared = {
  id: "shared",
  environmentId: EnvironmentId.make("office"),
  threadId: ThreadId.make("one"),
  version: 3,
  status: "idle",
} as const;

describe("Panther status capture", () => {
  it("only sends approved fields, skips unobservable threads and heartbeats active ones", async () => {
    let now = Date.parse("2026-03-04T12:34:56Z");
    let status: "working" | "idle" = "working";
    const posted: unknown[] = [];
    const capture = createSessionCapture({
      now: () => now,
      load: async () => [
        { ...shared, title: "never upload", prompt: "private" },
        { ...shared, id: "unobservable", environmentId: EnvironmentId.make("other") },
      ],
      observe: (ref) => (ref.environmentId === shared.environmentId ? status : undefined),
      post: async (sessions) => {
        posted.push(...sessions);
        return [shared.id];
      },
    });
    await capture.sync();
    await capture.sync();
    expect(posted).toEqual([{ ...shared, status, updatedAt: new Date(now).toISOString() }]);
    now += HEARTBEAT_MS;
    await capture.sync();
    expect(posted[1]).toEqual({ ...shared, status, updatedAt: new Date(now).toISOString() });
    status = "idle";
    await capture.sync();
    now += HEARTBEAT_MS;
    await capture.sync();
    expect(posted).toHaveLength(3);
    expect(posted[2]).toMatchObject({ status: "idle" });
  });

  it("coalesces overlapping writes and discards grants invalidated by transfer", async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let sharedHere = true;
    let status: "working" | "idle" | "needs-you" = "working";
    const writes: string[] = [];
    const capture = createSessionCapture({
      now: () => 1,
      load: async () => (sharedHere ? [shared] : []),
      observe: () => status,
      post: async (sessions) => {
        writes.push(sessions[0]!.status);
        if (writes.length === 1) {
          started.resolve();
          await gate.promise;
          return [shared.id];
        }
        sharedHere = false;
        return [];
      },
    });
    const first = capture.sync();
    await started.promise;
    status = "idle";
    await capture.sync();
    status = "needs-you";
    await capture.sync();
    gate.resolve();
    await first;
    status = "working";
    await capture.sync();
    expect(writes).toEqual(["working", "needs-you"]);
  });

  it("does not post in-flight grants after logout, even if a transport misses the abort", async () => {
    const pending = Promise.withResolvers<void>();
    const writes: string[] = [];
    const capture = createSessionCapture({
      now: () => 1,
      load: async () => {
        await pending.promise;
        return [shared];
      },
      observe: () => "working",
      post: async (sessions) => {
        writes.push(...sessions.map((session) => session.id));
        return [];
      },
    });
    const old = capture.sync();
    capture.stop();
    pending.resolve();
    await old;
    expect(writes).toEqual([]);
  });

  it("respects the write limit and checks eligibility again after an offline failure", async () => {
    let now = 1;
    let online = false;
    const sizes: number[] = [];
    const capture = createSessionCapture({
      now: () => now,
      load: async () => {
        const count = online ? 102 : 199;
        return Array.from({ length: count }, (_, n) => ({
          ...shared,
          id: String(n),
          threadId: ThreadId.make(String(n)),
        }));
      },
      observe: () => "working",
      post: async (sessions) => {
        sizes.push(sessions.length);
        if (!online) throw new Error("offline");
        return sessions.map((session) => session.id);
      },
    });
    await capture.sync();
    online = true;
    await capture.sync();
    now += HEARTBEAT_MS;
    await capture.sync();
    expect(sizes).toEqual([100, 100, 2]);
  });
});

const timeline = makeStreamingTimelineFixture("Still writing");
const { thread, updatedAt } = makeThreadProjectionFixture();
const rows = timeline.visibleTurnItems.filter(({ item }) => item.type !== "dynamic_tool");
const projection = {
  thread: { ...thread, id: timeline.threadId },
  visibleTurnItems: rows,
  messages: [],
  runs: [
    {
      id: timeline.historyRunId,
      threadId: timeline.threadId,
      ordinal: 1,
      modelSelection: thread.modelSelection,
      providerInstanceId: thread.providerInstanceId,
      providerThreadId: null,
      activeAttemptId: null,
      rootNodeId: null,
      userMessageId: MessageId.make("history-user"),
      status: "completed" as const,
      requestedAt: updatedAt,
      startedAt: updatedAt,
      completedAt: updatedAt,
      checkpointId: null,
      contextHandoffId: null,
    },
  ],
};

describe("Reviewed checkpoint excerpts", () => {
  it("withholds progress between a shell change and its detail, including queued private prompts", () => {
    const user: OrchestrationV2ConversationMessage = {
      id: MessageId.make("history-user"),
      threadId: timeline.threadId,
      runId: timeline.historyRunId,
      nodeId: null,
      role: "user",
      createdBy: "user",
      creationSource: "web",
      text: "Inspect",
      streaming: false,
      attachments: [],
      createdAt: updatedAt,
      updatedAt,
    };
    const promptAt = DateTime.formatIso(updatedAt);
    const detail = { ...projection, messages: [user] };
    expect(hasShareablePrompt(detail, promptAt)).toBe(true);
    expect(hasShareablePrompt(detail, "2026-03-04T00:00:00.000Z")).toBe(false);
    const queued = { ...user, id: MessageId.make("queued"), text: "[private] Customer record" };
    expect(hasShareablePrompt({ ...detail, messages: [user, queued] }, promptAt)).toBe(false);
  });

  it("includes only a finished local answer, never the prompt, logs, attachments or live draft", () => {
    expect(checkpointReplies(projection, rows, 100)).toEqual([
      { id: "history-assistant-item", text: "Done", truncated: false },
    ]);
    expect(checkpointReplies(projection, timeline.visibleTurnItems, 100)).toEqual([]);
    const inherited = rows.map((row) => ({ ...row, visibility: "inherited" as const }));
    expect(checkpointReplies(projection, inherited, 100)).toEqual([]);
    const attachment = {
      type: "image" as const,
      id: "image",
      name: "private.png",
      mimeType: "image/png",
      sizeBytes: 500,
    };
    const attached = rows.map((row) =>
      row.item.type === "user_message"
        ? { ...row, item: { ...row.item, attachments: [attachment] } }
        : row,
    );
    expect(checkpointReplies(projection, attached, 100)).toEqual([]);
  });

  it("detects explicit privacy in either a user prompt or a hidden Panther context", () => {
    const markedItem = workObjectRecord({
      kind: "crm-issue",
      title: "Customer",
      source: "CRM",
      body: "[private] Message",
    });
    const olderNote = { kind: "granola-note", title: "Customer", source: "Meeting", body: "Notes" };
    const unmarkedItem = { ...workObjectRecord(olderNote), payload: olderNote };
    for (const prompt of [
      { text: "Keep it [PrIvAtE]" },
      { text: "Help", context: { version: 1 as const, records: [markedItem] } },
      { text: "Help", context: { version: 1 as const, records: [unmarkedItem] } },
    ]) {
      const visibleTurnItems = rows.map((row) =>
        row.item.type === "user_message" ? { ...row, item: { ...row.item, ...prompt } } : row,
      );
      const marked = { ...projection, visibleTurnItems };
      expect(isPrivateProjection(marked)).toBe(true);
      expect(checkpointReplies(marked, visibleTurnItems, 100)).toEqual([]);
    }
  });

  it("checks the entire reply before truncation and never splits a surrogate pair", () => {
    const replaceAnswer = (text: string): OrchestrationV2ProjectedTurnItem[] =>
      rows.map((row) =>
        row.item.type === "assistant_message" ? { ...row, item: { ...row.item, text } } : row,
      );
    for (const secret of [
      "sk-proj-abcdefghijklmnopqrst",
      "grn_" + "synthetic-".repeat(4),
      "API key: grn_sample",
      "AIza" + "x".repeat(35),
      "Cookie: session=synthetic; account=example",
      "Bearer abcdefghijk",
      "password=sensitive",
      "postgres://name:sensitive@example.invalid",
      "-----BEGIN PRIVATE KEY-----",
    ]) {
      expect(containsLikelySecret(secret)).toBe(true);
      expect(checkpointReplies(projection, replaceAnswer("Done. " + secret), 4)).toEqual([]);
    }
    expect(checkpointReplies(projection, replaceAnswer("Done🌱"), 5)).toEqual([
      { id: "history-assistant-item", text: "Done", truncated: true },
    ]);
  });
});
