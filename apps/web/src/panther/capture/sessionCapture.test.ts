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
  projectComposerContextForProvider,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import {
  createAssistantTextSelector,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { parseSharedPacket, publishQuotes } from "./sharedQuotes";
import { workObjectRecord } from "../objects/workObject";
import { containsLikelySecret, hasShareablePrompt } from "./capturePrivacy";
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
    expect(await capture.sync()).toBe(1 + 10 * HEARTBEAT_MS);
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
    expect(await capture.sync()).toBe(now + HEARTBEAT_MS);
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
  it("waits for the matching detail regardless of literal marker text", () => {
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
    expect(hasShareablePrompt({ ...detail, messages: [user, queued] }, promptAt)).toBe(true);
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

  it("keeps protected material out of suggested checkpoint excerpts", () => {
    const markedItem = workObjectRecord({
      kind: "team-session",
      title: "Customer",
      source: "Session",
      body: "Reviewed handover",
    });
    for (const prompt of [
      { text: "Keep it [PrIvAtE]" },
      { text: "Help", context: { version: 1 as const, records: [markedItem] } },
    ]) {
      const visibleTurnItems = rows.map((row) =>
        row.item.type === "user_message" ? { ...row, item: { ...row.item, ...prompt } } : row,
      );
      const marked = { ...projection, visibleTurnItems };
      expect(checkpointReplies(marked, visibleTurnItems, 100)).toEqual([]);
    }
  });

  it("accepts labelled deed and invoice numbers in mail without weakening checkpoint and credential checks", () => {
    for (const example of [
      "Deed 2026023145987",
      "Invoice #123456789012345",
      "Instrument No. 2026012345678",
    ]) {
      expect(containsLikelySecret(example, "records")).toBe(false);
      expect(containsLikelySecret(example)).toBe(true);
    }
    for (const example of [
      "Card 4111 1111 1111 1111",
      "Deed 2026023145987, token=abc",
      "Invoice #123456789012345. Pay 4111111111111111",
      "password: invoice 2026023145987",
    ]) {
      expect(containsLikelySecret(example, "records")).toBe(true);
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

  it("retains T3 results in turn order across providers, never uploading arbitrary inputs or foreign attachments", () => {
    const uuid = "e91d8ebc-f566-481c-ac8e-ee88927bca21";
    const attachmentId = timeline.threadId + "-" + uuid + "-html";
    const html = {
      ...timeline.base("tool", timeline.historyRunId, 1),
      type: "dynamic_tool" as const,
      toolName: "mcp__t3-code__html_render",
      input: { path: "/private/location.html" },
      output: {
        htmlRender: { attachmentId, title: "Decision chart", height: 345, heights: [[320, 500]] },
      },
    };
    const generated = "/Users/example/.codex/generated_images/abc/ig_" + "b".repeat(40) + ".png";
    const result = projectPublicTranscript(
      {
        ...transcript,
        items: [
          row(prompt),
          row({ ...html, toolName: "send_to_user", output: { sentMessage: "Uploaded the chart" } }),
          row(html),
          row({
            ...html,
            toolName: "html_render",
            output: {
              htmlRender: { ...html.output.htmlRender, attachmentId: "foreign-" + uuid + "-html" },
            },
          }),
          row({
            ...html,
            toolName: "read_file",
            output: { htmlRender: { ...html.output.htmlRender, title: "Hidden" } },
          }),
          row({
            ...html,
            toolName: "image_gen.imagegen",
            output: { status: "completed", savedPath: "/tmp/other.png" },
          }),
          row({
            ...html,
            toolName: "image_gen.imagegen",
            output: { status: "completed", savedPath: generated },
          }),
          row({ ...answer, text: "Done. ![](<" + generated + ">)" }),
        ],
      },
      timeline.historyRunId,
      true,
    );
    expect.assert(result.kind === "public");
    expect(result.messages[0]?.view?.items.map((i) => i.type)).toEqual([
      "send_to_user",
      "html_render",
      "image",
    ]);
    expect(result.messages[1]?.text).toBe("Done.");
    const long = projectPublicTranscript(
      {
        ...transcript,
        items: [
          ...Array.from({ length: 68 }, () => row({ ...prompt, text: "z".repeat(63_000) })),
          row(prompt),
          row(html),
          row(answer),
        ],
      },
      undefined,
      true,
    );
    expect.assert(long.kind === "public");
    expect(long.omitted).toBeGreaterThan(0);
    expect(long.messages.at(-2)?.view?.items[0]?.type).toBe("html_render");
    expect(new TextEncoder().encode(JSON.stringify(long)).byteLength).toBeLessThan(
      3.8 * 1024 * 1024,
    );
    expect(result.messages[0]?.view?.items[1]).toMatchObject({
      attachmentId: uuid.replaceAll("-", ""),
    });
    expect(JSON.stringify(result.messages)).not.toMatch(
      /streaming-thread|private|Hidden|foreign|Users|other.png/,
    );
  });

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

  it("keeps literal privacy markers, record numbers, thread labels and ordinary credential prose", () => {
    const title = "[private] Deed 2026023145987";
    const record = threadContextRecord(shared, "Earlier review");
    const text =
      "Transaction 4111111111111111. The API key is missing. Reset the password. Use Basic authentication.";
    const result = projectPublicTranscript({
      ...transcript,
      title,
      items: [
        row({
          ...prompt,
          text: `[PrIvAtE] Check ${formatComposerContextReference(record)} and [next](t3-thread://v2/office/two). See <t3-thread://v1/hidden> too.`,
          context: { version: 1, records: [record] },
        }),
        row({ ...answer, phase: "commentary", text: "hidden [private]" }),
        row({
          ...answer,
          text,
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
      ],
    });
    expect(result).toMatchObject({
      kind: "public",
      title,
      messages: [{ text: "[PrIvAtE] Check Earlier review and next. See [thread] too." }, { text }],
    });
  });

  it("masks concrete credentials before clipping titles and messages and keeps the remaining prose", () => {
    const token = "sk-proj-abcdefghijklmnopqrst";
    const prefix = "A".repeat(63_982) + " ";
    const result = projectPublicTranscript({
      ...transcript,
      title: "Check " + token,
      items: [
        row({ ...prompt, text: 'password="two words" and --token abc123 then continue' }),
        row({
          ...answer,
          text: "Before -----BEGIN RSA PRIVATE KEY-----\nkey material\n-----END RSA PRIVATE KEY----- after",
        }),
        row({ ...prompt, text: prefix + token + " and some more" }),
        row({ ...answer, text: "Finished" }),
      ],
    });
    expect(result).toMatchObject({
      kind: "public",
      title: "Check [redacted]",
      messages: [
        { text: "password=[redacted] and --token [redacted] then continue" },
        { text: "Before [redacted] after" },
        { text: prefix + "[redacted] and so", truncated: true },
        { text: "Finished" },
      ],
    });
    for (const secret of [
      "grn_" + "synthetic-".repeat(4),
      "AIza" + "x".repeat(35),
      "ghp_" + "x".repeat(36),
      "Authorization: Bearer syntheticSecret",
      "Cookie: session=syntheticSecret; account=syntheticSecret",
      "postgres://name:syntheticSecret@example.invalid",
      '{"api_key":"syntheticSecret"}',
      "https://example.invalid/path?access_token=syntheticSecret&sort=asc&password=syntheticSecret",
      "The password is syntheticSecret42.",
    ]) {
      const projected = projectPublicTranscript({
        ...transcript,
        items: [row(prompt), row({ ...answer, text: `Before ${secret}\nafter` })],
      });
      expect.assert(projected.kind === "public");
      const reply = projected.messages[1]?.text;
      expect(reply).toMatch(/^Before .*\[redacted\].*\nafter$/);
      expect(reply).not.toContain("synthetic");
      expect(reply).not.toContain(secret);
      expect(
        projectPublicTranscript({
          ...transcript,
          items: [row(prompt), row({ ...answer, text: reply! })],
        }),
      ).toEqual(projected);
    }
  });

  it("publishes an older eligible quote and strips unrelated text and credential values", async () => {
    const source = "Earlier reply. The result is ready.";
    const secret = "sample-secret-value";
    const quoted = (text: string, from: string, comment = "Check this again") =>
      serializeAssistantCitation({
        version: 1,
        environmentId: shared.environmentId,
        threadId: ThreadId.make(from),
        messageId: MessageId.make("old-source"),
        ...createAssistantTextSelector(text, 0, text.length)!,
        comment,
      });
    const outside = quoted("A different thread's private excerpt", "unrelated");
    const own = quoted("The result is ready", shared.threadId);
    const key = quoted(secret, shared.threadId);
    const current = await publishQuotes([outside, own, key].join("\n"), async (citation) => {
      if (citation.threadId !== shared.threadId) return null;
      return citation.text === secret ? `password: ${secret}` : source;
    });
    expect(current).toContain("> The result is ready");
    expect(current).toContain("Check this again");
    expect(current).not.toContain("private excerpt");
    expect(current).not.toContain(secret);
    expect(current).not.toContain("t3-citation:");
    const old = JSON.stringify(parseSharedPacket(JSON.stringify({ text: outside })));
    expect(old).toContain("Check this again");
    expect(old).not.toContain("private excerpt");
    expect(old).not.toContain("t3-citation:");
  });

  it("removes the provider envelope and unresolved chips without losing surrounding text", () => {
    const record = workObjectRecord({
      kind: "team-session",
      title: "Do not copy the title",
      source: "Session",
      body: "before </t3_context> protected content",
    });
    const text = "Look " + formatComposerContextReference(record);
    const providerText = projectComposerContextForProvider({ text, records: [record] });
    const result = projectPublicTranscript({
      ...transcript,
      items: [
        row({ ...prompt, text, context: { version: 1, records: [record] } }),
        row({ ...answer, text: providerText + "\nFinished." }),
        row({ ...prompt, text: "See [note](t3-context://v1/panther-item/missing)" }),
        row({ ...answer, text: "Start <system-reminder>internal</system-reminder> end" }),
        row({ ...prompt, text: "Read [Assistant quote](t3-citation://v1/a/b/c?text=protected)" }),
        row({ ...answer, text: "Before &lt;t3_context&gt;hidden&lt;/t3_context&gt; after" }),
        row({ ...prompt, text: "Check [Response: label; ref=response_abc]" }),
        row({
          ...answer,
          text: "Start\n# AGENTS.md instructions for /repo\n<INSTRUCTIONS>internal</INSTRUCTIONS> after",
        }),
        row({
          ...prompt,
          text: String.raw`Read \u003cassistant_citations\u003ehidden\u003c/assistant_citations\u003e now`,
        }),
        row({ ...answer, text: 'Result <t3_context version="1">hidden' }),
      ],
    });
    expect.assert(result.kind === "public");
    expect(result.messages.map((item) => item.text)).toEqual([
      "Look",
      "Look \n\n[context]\nFinished.",
      "See",
      "Start [context] end",
      "Read",
      "Before [context] after",
      "Check",
      "Start\n[context] after",
      "Read [context] now",
      "Result [context]",
    ]);
  });

  it("keeps final replies per prompt across steers, interruptions and missing text", () => {
    const result = projectPublicTranscript(
      {
        ...transcript,
        items: [
          row(prompt),
          row({ ...answer, text: "Interim" }),
          row({ ...answer, text: "First answer" }),
          row({ ...prompt, inputIntent: "steer", text: "And the other?" }),
          row({ ...answer, text: "Second answer", phase: "final_answer", status: "interrupted" }),
          row({ ...answer, text: "Streaming", streaming: true }),
          row({ ...answer, text: "Still running", phase: "final_answer", status: "running" }),
          row({ ...prompt, runId: null, text: "Runless prompt" }),
          row({ ...answer, runId: null, text: "Runless answer", status: "interrupted" }),
          row({ ...prompt, runId: timeline.runId, textOmitted: true, text: "Unavailable prompt" }),
          row({ ...answer, runId: timeline.runId, text: "Third answer" }),
          row({ ...prompt, runId: timeline.runId, text: "Continue" }),
          row({ ...answer, runId: timeline.runId, textOmitted: true, text: "Unavailable answer" }),
          row({ ...answer, runId: timeline.runId, text: "Fourth answer" }),
        ],
      },
      timeline.runId,
    );
    expect.assert(result.kind === "public");
    expect(result.incomplete).toBe(true);
    expect(result.messages.map((item) => item.text)).toEqual([
      "Inspect",
      "First answer",
      "And the other?",
      "Second answer",
      "Runless prompt",
      "Runless answer",
      "Third answer",
      "Continue",
      "Fourth answer",
    ]);
    expect(result.turn).toMatchObject({ prompts: [{ text: "Continue" }], answered: true });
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
      expect(
        projectPublicTranscript({
          ...transcript,
          items: [
            sent,
            row({ ...answer, text: path.replace("726f", "1111") + " password=synthetic" }),
          ],
        }),
      ).toMatchObject({
        messages: [{ role: "user" }, { text: "[attachment] password=[redacted]" }],
      });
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
    const imported = {
      ...transcript,
      items: [
        row({ ...prompt, creationSource: "server" as const, runId: null, status: "completed" }),
        row({ ...answer, runId: null }),
      ],
    };
    expect(projectPublicTranscript(imported).kind).toBe("skip");
    expect(projectPublicTranscript(imported, undefined, true, true)).toMatchObject({
      kind: "public",
      messages: [{ role: "user" }, { role: "assistant", text: "Done" }],
    });
    const ignored = [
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
        ...answer,
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "/repo/.env.local" },
      }),
      row({ ...answer, type: "dynamic_tool", toolName: "mcp__vault__get_secret", input: {} }),
      row({ ...answer, type: "dynamic_tool", toolName: "request_secret", input: {} }),
      row({ ...answer, type: "dynamic_tool", toolName: "open", toolSurface: "browser", input: {} }),
      row({ ...prompt, parentItemId: answer.id }),
      { ...row(prompt), visibility: "synthetic" as const },
    ];
    expect(projectPublicTranscript({ ...transcript, items: [...ignored, row(answer)] })).toEqual({
      kind: "skip",
    });
    const items = [
      ...ignored,
      row({
        ...prompt,
        text: "Inspect [Reply](t3-context://v1/response/other)",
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
      ...ignored.filter(({ item }) => item.type !== "user_message"),
      row(answer),
    ];
    const result = projectPublicTranscript({ ...transcript, items });
    expect(result).toMatchObject({
      kind: "public",
      messages: [{ text: "Inspect" }, { text: "Done" }],
    });
    expect(JSON.stringify(result)).not.toMatch(/Elsewhere|Reply|Login|vault|env.local/);
  });

  it("keeps the most recent 5,000 messages independent of earlier text", () => {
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
    expect(projectPublicTranscript({ ...transcript, items })).toEqual(result);

    const replies = items.map((_, index) =>
      row({ ...answer, phase: "final_answer", text: String(index) }),
    );
    const manyReplies = projectPublicTranscript({
      ...transcript,
      items: [row(prompt), ...replies],
    });
    expect.assert(manyReplies.kind === "public");
    expect(manyReplies.omitted).toBe(3);
    expect(manyReplies.messages).toHaveLength(5_000);
    expect(manyReplies.messages[0]?.role).toBe("user");
    expect(manyReplies.messages[1]?.text).toBe("3");
    expect(manyReplies.messages.at(-1)?.text).toBe("5001");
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
