import { expect, it } from "@effect/vitest";
import {
  MessageId,
  OrchestrationMessageContext,
  type OrchestrationV2ConversationMessage,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { attachedMeeting } from "./GranolaAgentMcp.ts";

const decode = Schema.decodeSync(OrchestrationMessageContext);

it("grants a meeting only through an exact chip sent by the user in this turn", () => {
  const shell = liveThreadShell(ThreadId.make("desktop-thread"));
  const runId = RunId.make("user-turn");
  const noteId = "not_1234567890ABCD";
  const other = "not_1234567890DCBA";
  const context = decode({
    version: 1,
    records: [noteId, other].map((id, index) => ({
      version: 1,
      kind: "panther-item",
      contextId: `ctx_${index}`,
      label: "Review",
      payload: {
        kind: "granola-note",
        title: "Review",
        id: `granola:${id}`,
        url: `/granola?note=${id}`,
        body: "",
        archive: "[private]",
      },
    })),
  });
  const text = formatComposerContextReference(context.records[0]!);
  const message: OrchestrationV2ConversationMessage = {
    createdBy: "user",
    creationSource: "web",
    threadId: shell.id,
    id: MessageId.make("message"),
    runId,
    nodeId: null,
    role: "user",
    text,
    context,
    attachments: [],
    streaming: false,
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
  };
  const lookup = (change: Partial<OrchestrationV2ConversationMessage>, id = noteId) =>
    attachedMeeting([{ ...message, ...change }], shell.id, runId, id);
  expect(lookup({})).toBe(context.records[0]);
  expect(lookup({}, other)).toBeNull();
  expect(lookup({ text: "/granola?note=" + noteId })).toBeNull();
  expect(lookup({ text: "`" + text + "`" })).toBe(context.records[0]);
  expect(lookup({ text: "```\n" + text + "\n```" })).toBeNull();
  expect(
    lookup({ context: { ...context, records: [context.records[0]!, context.records[0]!] } }),
  ).toBeNull();
  expect(lookup({ role: "assistant" })).toBeNull();
  expect(lookup({ runId: RunId.make("prior-turn") })).toBeNull();
  expect(lookup({ senderThreadId: ThreadId.make("forwarded") })).toBeNull();
});
