import {
  ComposerContextId,
  EnvironmentId,
  GuestMessageId,
  MessageId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadTranscript,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { workObjectRecord } from "../objects/workObject";
import { containsLikelySecret, hasShareablePrompt, isPrivateProjection } from "./capturePrivacy";
import { checkpointReplies } from "./checkpointReplies";
import { projectPublicTranscript } from "./publicTranscript";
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
    const reply = { ...queued, role: "assistant" as const, streaming: true };
    expect(isPrivateProjection({ messages: [reply], visibleTurnItems: [] })).toBe(true);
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

  it("honors explicit privacy and private handovers without treating the legacy archive marker as user text", () => {
    const markedItem = workObjectRecord({
      kind: "team-session",
      title: "Customer",
      source: "Session",
      body: "Reviewed handover",
    });
    const olderNote = { kind: "granola-note", title: "Customer", source: "Meeting", body: "Notes" };
    const unmarkedItem = { ...workObjectRecord(olderNote), payload: olderNote };
    expect(
      isPrivateProjection({
        messages: [],
        visibleTurnItems: rows.map((row) =>
          row.item.type === "user_message"
            ? {
                ...row,
                item: { ...row.item, context: { version: 1 as const, records: [unmarkedItem] } },
              }
            : row,
        ),
      }),
    ).toBe(false);
    for (const prompt of [
      { text: "Keep it [PrIvAtE]" },
      { text: "Help", context: { version: 1 as const, records: [markedItem] } },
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

const transcript = OrchestrationV2ThreadTranscript.make({
  threadId: timeline.threadId,
  title: "Test results",
  updatedAt,
  items: timeline.visibleTurnItems,
});

function row(item: OrchestrationV2TurnItem): OrchestrationV2ProjectedTurnItem {
  return {
    item,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    visibility: "local",
    position: item.ordinal,
  };
}

describe("Public Panther transcripts", () => {
  const prompt = timeline.visibleTurnItems[0]!.item;
  const answer = timeline.visibleTurnItems[2]!.item;
  if (prompt.type !== "user_message" || answer.type !== "assistant_message")
    throw new Error("Missing conversation fixture");

  it("exports the conversation in order, stripping bound chips, work, drafts and intermediate replies", () => {
    const record = workObjectRecord({
      kind: "crm-company",
      title: "Do not copy the title",
      source: "CRM",
      body: "Do not copy the record",
    });
    const items = [
      row({
        ...prompt,
        text: `Inspect ${formatComposerContextReference(record)}`,
        context: { version: 1, records: [record] },
        attachments: [
          { type: "file", name: "notes.txt", id: "file", mimeType: "text/plain", sizeBytes: 1 },
        ],
      }),
      transcript.items[1]!,
      row({ ...answer, text: "Progress", phase: "commentary" }),
      row({ ...answer, text: "Working", type: "reasoning" }),
      row({ ...answer, text: "Nested", parentItemId: prompt.id }),
      row({ ...answer, text: "Async", delivery: "async" }),
      row(answer),
      transcript.items[3]!,
      row({ ...answer, runId: timeline.runId, text: "About to read a file" }),
      transcript.items[4]!,
    ];
    expect(projectPublicTranscript({ ...transcript, items })).toEqual({
      kind: "public",
      title: transcript.title,
      omitted: 0,
      messages: [
        { role: "user", text: "Inspect", timestamp: timeline.time(0), truncated: false },
        { role: "assistant", text: "Done", timestamp: timeline.time(3), truncated: false },
        { role: "user", text: "Continue", timestamp: timeline.time(5), truncated: false },
      ],
    });
    const finished = projectPublicTranscript({
      ...transcript,
      items: [
        ...transcript.items,
        row({ ...answer, runId: timeline.runId, phase: "partial_answer", text: "Draft" }),
        row({ ...answer, runId: timeline.runId, phase: "final_answer", text: "Finished" }),
      ],
    });
    expect.assert(finished.kind === "public");
    expect(finished.messages.map((message) => message.text)).toEqual([
      "Inspect",
      "Done",
      "Continue",
      "Finished",
    ]);
    expect(projectPublicTranscript({ ...transcript, items: [] })).toEqual({ kind: "skip" });
  });

  it("recognizes complete CRM UUIDs without exempting nearby numbers, credentials or arbitrary paths", () => {
    const id = "00000000-0000-4000-8000-000000000101";
    const path = "/crm/companies/" + id;
    expect(containsLikelySecret(path)).toBe(false);
    expect(containsLikelySecret("https://app.titlecat.com/internal/crm?company=" + id)).toBe(false);
    for (const unsafe of [
      id,
      "/unknown/" + id,
      path.slice(0, -1),
      path + " 4111 1111 1111 1111",
      path + "?token=private",
    ]) {
      expect(containsLikelySecret(unsafe)).toBe(true);
    }
  });

  it("checks hidden, streaming and clipped text before deciding whether to publish anything", () => {
    const long = "safe ".repeat(13_000);
    const hidden = row({ ...answer, phase: "commentary", text: long + "[PrIvAtE]" });
    expect(isPrivateProjection({ messages: [], visibleTurnItems: [hidden] })).toBe(true);
    const uncertain = [
      row({ ...answer, streaming: true, text: long + "password=synthetic" }),
      row({ ...answer, text: '<t3_context version="1">hidden' }),
      row({ ...answer, text: "[Response: label; ref=response_abc]" }),
      row({ ...prompt, text: "See [note](t3-context://v1/panther-item/missing)" }),
      row({ ...prompt, text: "<system-reminder>internal instructions</system-reminder>" }),
      row({ ...prompt, text: long + "sk-proj-abcdefghijklmnopqrst" }),
    ];
    for (const extra of uncertain) {
      expect(
        projectPublicTranscript({ ...transcript, items: [...transcript.items, extra] }),
      ).toEqual({ kind: "skip" });
    }
    for (const extra of [
      hidden,
      row({
        ...answer,
        attachments: [
          {
            type: "image",
            name: "file[PRIVATE].png",
            id: "image",
            mimeType: "image/png",
            sizeBytes: 50,
          },
        ],
      }),
    ]) {
      expect(
        projectPublicTranscript({
          ...transcript,
          items: [...transcript.items, ...uncertain, extra],
        }),
      ).toEqual({ kind: "private" });
    }
    expect(projectPublicTranscript({ ...transcript, title: long + "[private]" })).toEqual({
      kind: "private",
    });
  });

  it("does not interpret code, commands or withheld tool output as conversational privacy", () => {
    const work = [
      row({
        ...timeline.base("test", timeline.historyRunId, 1),
        type: "command_execution",
        input: "rg '[private]'",
        outputOmitted: true,
      }),
      row({
        ...timeline.base("edit", timeline.historyRunId, 2),
        type: "file_change",
        fileName: "capturePrivacy.ts",
        diffStr: '+const token = "[private]";'.repeat(10_000),
      }),
      row({
        ...timeline.base("read", timeline.historyRunId, 3),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "capturePrivacy.ts", query: "[private]" },
        output: { token: "hidden" },
      }),
    ];
    const result = projectPublicTranscript({
      ...transcript,
      items: [row({ ...prompt, creationSource: "mobile" }), ...work, row(answer)],
    });
    expect.assert(result.kind === "public");
    expect(result.messages.map((message) => message.text)).toEqual(["Inspect", "Done"]);
  });

  it("keeps answers across normal integration calls without including their inputs or results", () => {
    for (const toolName of [
      "titlecat.ask_kit",
      "mcp__titlecat__ask_kit",
      "mcp__gmail__read",
      "github.ci_logs",
    ]) {
      const work = row({
        ...timeline.base("integration", timeline.historyRunId, 2),
        type: "dynamic_tool",
        toolName,
        toolSource: { key: "integration.titlecat", kind: "integration", name: "Company tools" },
        input: { query: "internal search text" },
        output: { body: "internal result" },
      });
      const result = projectPublicTranscript({
        ...transcript,
        items: [row(prompt), work, row(answer)],
      });
      expect.assert(result.kind === "public");
      expect(result.messages.map((item) => item.text)).toEqual(["Inspect", "Done"]);
      expect(JSON.stringify(result)).not.toMatch(/internal|Company tools/);
    }
    const base = timeline.base("more", timeline.historyRunId, 3);
    for (const item of [
      row({ ...base, type: "file_change", fileName: "test.ts" }),
      row({ ...base, type: "file_search" }),
      row({ ...base, type: "web_search" }),
    ]) {
      const result = projectPublicTranscript({
        ...transcript,
        items: [row(prompt), row({ ...answer, phase: undefined }), item],
      });
      expect(result).toMatchObject({ kind: "public", messages: [{ text: "Inspect" }] });
    }
  });

  it("uses only the selected turn’s published prompts and matching completed reply to resolve items", () => {
    const work = row({
      ...timeline.base("integration", timeline.historyRunId, 2),
      type: "dynamic_tool",
      toolName: "titlecat.read_ticket",
      input: { issue: "TIT-999" },
      output: { body: "internal result" },
    });
    const first = row({ ...prompt, text: "TIT-123" });
    const done = row({ ...answer, text: "TIT-456", phase: "final_answer" });
    const later = row({ ...prompt, runId: timeline.runId, text: "Next" });
    const items = [first, work, done, later];
    const current = projectPublicTranscript({ ...transcript, items }, timeline.runId);
    expect(current).toMatchObject({
      turn: { prompts: [{ text: "Next" }], answered: false, usedIntegration: false },
    });
    const result = projectPublicTranscript(
      { ...transcript, items: items.slice(0, 3) },
      timeline.historyRunId,
    );
    expect(result).toMatchObject({
      turn: { prompts: [{ text: "TIT-123" }], answered: true, usedIntegration: true },
    });
    expect(JSON.stringify(result)).not.toMatch(/TIT-999|internal result/);
    const interim = projectPublicTranscript(
      { ...transcript, items: [first, work, row({ ...answer, phase: "commentary" })] },
      timeline.historyRunId,
    );
    expect(interim).toMatchObject({ turn: { answered: false } });
  });

  it("includes file-only turns but never the local path, file labels or attachment identifiers", () => {
    const id = "726f7198-0309-44f7-878a-617fbed484e2-e0667465-0121-4656-8978-915186887901-csv";
    const path = "/Users/example/.panther/userdata/attachments/" + id + ".csv";
    const name = "report-1780000000000.csv";
    const file = { type: "file", name, id, mimeType: "text/csv", sizeBytes: 200 } as const;
    const image = { ...file, type: "image", name: "scan.png", mimeType: "image/png" } as const;
    const record = {
      version: 1,
      kind: "file",
      label: name,
      name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      attachmentId: id,
      contextId: ComposerContextId.make("file-1"),
    } as const;
    for (const sent of [
      row({
        ...prompt,
        text: formatComposerContextReference(record),
        context: { version: 1, records: [record] },
        attachments: [file],
      }),
      row({ ...prompt, text: "", attachments: [file] }),
      row({ ...prompt, text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT, attachments: [image] }),
    ]) {
      const result = projectPublicTranscript({
        ...transcript,
        items: [
          sent,
          row({ ...answer, phase: "commentary", text: "Reading " + path + "." }),
          row({ ...answer, phase: "final_answer", text: "See [local file](" + path + ":1)." }),
        ],
      });
      expect.assert(result.kind === "public");
      expect(result.messages.map((item) => item.text)).toEqual([
        "Shared an attachment with the agent.",
        "See [attachment].",
      ]);
      for (const text of [path.replace("726f", "1111"), path + " password=synthetic"]) {
        expect(
          projectPublicTranscript({ ...transcript, items: [sent, row({ ...answer, text })] }),
        ).toEqual({ kind: "skip" });
      }
    }
  });

  it("distinguishes protected records from unverified imports, guests and tool context", () => {
    const protectedItem = workObjectRecord({
      kind: "email",
      title: "Customer",
      source: "Mail",
      body: "Details",
    });
    const guest = { name: "Guest", guestMessageId: GuestMessageId.make("guest"), text: "Question" };
    const projected = projectPublicTranscript({
      ...transcript,
      items: [
        row({
          ...prompt,
          text: formatComposerContextReference(protectedItem) + " Can you see this?",
          context: { version: 1, records: [protectedItem] },
        }),
        row(answer),
      ],
    });
    expect(projected).toMatchObject({
      kind: "public",
      messages: [{ text: "Can you see this?" }, { text: "Done" }],
    });
    expect(JSON.stringify(projected)).not.toContain("Details");
    for (const extra of [
      row({ ...prompt, context: { version: 1, guest, records: [] } }),
      row({
        ...timeline.base("login", timeline.runId, 8),
        type: "secret_request",
        label: "Login",
        reason: "Needed",
        secretStatus: "saved",
      }),
      { ...row(prompt), visibility: "inherited" as const },
      { ...row(answer), sourceThreadId: shared.threadId },
      row({ ...prompt, createdBy: "agent", creationSource: "mcp" }),
      row({ ...prompt, runId: null, creationSource: "server" }),
      row({
        ...prompt,
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "response",
              contextId: ComposerContextId.make("other"),
              label: "Reply",
              itemId: answer.id,
              citation: {
                version: 1,
                environmentId: shared.environmentId,
                threadId: shared.threadId,
                messageId: answer.messageId,
                text: "Elsewhere",
                prefix: "",
                suffix: "",
                start: 0,
                end: 9,
              },
            },
          ],
        },
      }),
      row({
        ...answer,
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "/repo/.env.local" },
      }),
      row({ ...answer, type: "dynamic_tool", toolName: "mcp__vault__get_secret", input: {} }),
      row({ ...answer, type: "dynamic_tool", toolName: "request_secret", input: {} }),
      row({ ...answer, type: "dynamic_tool", toolName: "open", toolSurface: "browser", input: {} }),
    ]) {
      expect(
        projectPublicTranscript({ ...transcript, items: [...transcript.items, extra] }),
      ).toEqual({ kind: "skip" });
    }
  });

  it("keeps the most recent 5,000 messages but checks even those omitted for privacy", () => {
    const items = Array.from({ length: 5_002 }, (_, index) =>
      row({
        ...prompt,
        ...timeline.base(String(index), timeline.runId, index),
        text: String(index),
      }),
    );
    const result = projectPublicTranscript({ ...transcript, items });
    expect.assert(result.kind === "public");
    expect(result.omitted).toBe(2);
    expect(result.messages).toHaveLength(5_000);
    expect(result.messages[0]?.text).toBe("2");
    expect(result.messages.at(-1)?.text).toBe("5001");
    items[0] = row({ ...prompt, text: "[private]" });
    expect(projectPublicTranscript({ ...transcript, items })).toEqual({ kind: "private" });
  });

  it("budgets escaped UTF-8 JSON and never clips a surrogate pair in a message or title", () => {
    const title = "界".repeat(159) + "🌱";
    const text = '界"\n'.repeat(21_333) + "🌱more";
    const items = Array.from({ length: 40 }, (_, index) =>
      row({ ...prompt, ...timeline.base(String(index), timeline.runId, index), text }),
    );
    const result = projectPublicTranscript({ ...transcript, title, items });
    expect.assert(result.kind === "public");
    expect(result.title).toBe(title.slice(0, 159));
    expect(result.messages[0]?.text).toBe(text.slice(0, 63_999));
    expect(result.messages[0]?.truncated).toBe(true);
    expect(result.messages[0]?.timestamp).toBe(timeline.time(result.omitted));
    expect(result.messages.length + result.omitted).toBe(40);
    const bytes = new TextEncoder().encode(JSON.stringify(result)).byteLength;
    expect(bytes).toBeLessThanOrEqual(3.8 * 1024 * 1024);
    expect(
      bytes + new TextEncoder().encode(JSON.stringify(result.messages[0])).byteLength,
    ).toBeGreaterThan(3.8 * 1024 * 1024);
  });
});
