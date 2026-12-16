import { expect, it } from "@effect/vitest";
import { MessageId, type OrchestrationV2ConversationMessage, ThreadId } from "@t3tools/contracts";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { attachedWorkItem } from "./WorkItemMcp.ts";

it("grants the exact work item referenced by the user in the calling thread", () => {
  const shell = liveThreadShell(ThreadId.make("sender"));
  const messageId = MessageId.make("attached-message");
  const contextId = toKindScopedComposerContextId("panther-item", "selection");
  const record = {
    kind: "panther-item",
    version: 1,
    label: "Chrome context",
    contextId,
    payload: {
      kind: "browser-context",
      title: "Work page",
      body: "The selected text",
      archive: "[private]",
    },
  } as const;
  const unreferenced = {
    ...record,
    contextId: toKindScopedComposerContextId("panther-item", "unreferenced"),
  };
  const text = formatComposerContextReference(record);
  const message: OrchestrationV2ConversationMessage = {
    id: messageId,
    threadId: shell.id,
    role: "user",
    runId: shell.activeRunId,
    nodeId: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
    streaming: false,
    text,
    context: { version: 1, records: [record, unreferenced] },
    attachments: [],
  };
  const ref = { contextId, messageId };
  expect(attachedWorkItem(message, shell.id, ref)).toBe(record);
  expect(attachedWorkItem(message, ThreadId.make("other"), ref)).toBeUndefined();
  expect(
    attachedWorkItem(message, shell.id, { ...ref, contextId: unreferenced.contextId }),
  ).toBeUndefined();
  expect(attachedWorkItem({ ...message, createdBy: "agent" }, shell.id, ref)).toBeUndefined();
  expect(
    attachedWorkItem({ ...message, text: `\`\`\`\n${text}\n\`\`\`` }, shell.id, ref),
  ).toBeUndefined();
  expect(
    attachedWorkItem(
      { ...message, context: { version: 1, records: [record, record] } },
      shell.id,
      ref,
    ),
  ).toBeUndefined();
});
