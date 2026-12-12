import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";

import { containsLikelySecret, isPrivateMarker, isPrivateProjection } from "./capturePrivacy";

const MAX_REPLIES = 6;
const MAX_EXCERPT = 1_600;

function sensitiveText(text: string) {
  return (
    isPrivateMarker(text) ||
    containsLikelySecret(text) ||
    /\b(?:gmail|granola|slack|private (?:mail|message|note)s?)\b/i.test(text)
  );
}

export function checkpointReplies(
  {
    thread,
    runs,
    messages,
    visibleTurnItems,
  }: Pick<ThreadStructure, "thread" | "runs" | "messages" | "visibleTurnItems">,
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  maxLength: number,
) {
  const limit = Math.min(MAX_EXCERPT, maxLength);
  if (
    limit < 1 ||
    thread.forkedFrom ||
    thread.lineage.parentThreadId ||
    thread.linkOrigin ||
    thread.delegatedFrom ||
    thread.historyOrigin === "v1_import" ||
    isPrivateMarker(thread.title) ||
    isPrivateProjection({ messages, visibleTurnItems })
  )
    return [];

  const completed = new Map(
    runs
      .filter((run) => run.threadId === thread.id && run.status === "completed")
      .map((run) => [run.id, run.userMessageId]),
  );
  const answers = new Map<string, { id: string; text: string; truncated: boolean }>();
  const authors = new Set<string>();
  for (const { item, visibility, sourceThreadId } of rows) {
    if (
      visibility !== "local" ||
      sourceThreadId !== thread.id ||
      item.threadId !== thread.id ||
      item.type === "secret_request" ||
      item.type === "dynamic_tool" ||
      item.type === "handoff" ||
      item.toolSource ||
      item.toolSurface ||
      item.deferredWork
    )
      return [];

    if (item.type === "user_message") {
      if (
        item.createdBy !== "user" ||
        item.senderThreadId ||
        item.linkedSender ||
        item.textOmitted ||
        item.attachments.length ||
        item.context?.guest ||
        item.context?.records.length ||
        sensitiveText(item.text)
      )
        return [];
      authors.add(item.messageId);
    }
    if (item.type !== "assistant_message" || !item.runId) continue;
    const userMessage = completed.get(item.runId);
    if (!userMessage || !authors.has(userMessage)) continue;
    if (
      item.status !== "completed" ||
      item.parentItemId ||
      item.streaming ||
      item.delivery ||
      item.textOmitted ||
      item.attachments?.length ||
      (item.phase && item.phase !== "final_answer")
    )
      continue;
    const answer = item.text.trim();
    if (!answer || sensitiveText(answer)) continue;
    const text = answer
      .slice(0, limit)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    if (text)
      answers.set(item.runId, { id: item.id, text, truncated: answer.length > text.length });
  }
  return [...answers.values()].reverse().slice(0, MAX_REPLIES);
}
