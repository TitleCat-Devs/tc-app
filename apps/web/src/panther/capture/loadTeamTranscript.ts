import {
  executeConnectedEnvironmentHttpRequest,
  withOrchestrationProtocolHeader,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentRequestInvalidError,
  type OrchestrationV2ThreadTranscript,
  type OrchestrationV2TurnItem,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { boundedSnapshotProjection } from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Schema from "effect/Schema";

import { generatedImagePath } from "./threadPresentation";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { readEnvironmentScope } from "../../state/session";

const invalidRequest = Schema.is(EnvironmentRequestInvalidError);

// Neither deferWork nor the conversation-only view preserves all the tool boundaries
// that distinguish a provisional reply from the final answer.
export const threadSnapshot = createEnvironmentCommand(connectionAtomRuntime, {
  label: "panther:team-transcript:snapshot",
  execute: (params: { threadId: ThreadId }) => {
    const endpoint = {
      params,
      query: { compactTurnItems: "1", compactIds: "1", dedupeBodies: "1" },
    };
    return executeConnectedEnvironmentHttpRequest({
      group: "orchestration",
      method: "GET",
      timeoutMs: 60_000,
      url: (urls) => urls.threadBoundedSnapshot(endpoint),
      request: ({ client, headers }) =>
        client.threadBoundedSnapshot({
          ...endpoint,
          headers: withOrchestrationProtocolHeader(headers),
        }),
    });
  },
});

export const threadHistory = createEnvironmentCommand(connectionAtomRuntime, {
  label: "panther:team-transcript:history",
  execute: ({ threadId, cursor }: { threadId: ThreadId; cursor: string }) => {
    const endpoint = { params: { threadId }, query: { cursor, compactIds: "1" } };
    return executeConnectedEnvironmentHttpRequest({
      group: "orchestration",
      method: "GET",
      timeoutMs: 60_000,
      url: (urls) => urls.threadHistoryPage(endpoint),
      request: ({ client, headers }) =>
        client.threadHistoryPage({
          ...endpoint,
          headers: withOrchestrationProtocolHeader(headers),
        }),
    });
  },
});

function compactItem(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem | undefined {
  if (
    item.type === "user_message" ||
    item.type === "assistant_message" ||
    item.type === "proposed_plan"
  )
    return item;
  // Keep only markers. Even a tool's title can contain the command or a file path.
  const marker = {
    id: item.id,
    threadId: item.threadId,
    runId: item.runId,
    nodeId: item.nodeId,
    providerThreadId: item.providerThreadId ?? null,
    providerTurnId: item.providerTurnId,
    nativeItemRef: item.nativeItemRef,
    parentItemId: item.parentItemId,
    ordinal: item.ordinal,
    status: item.status,
    title: null,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
    toolSurface: item.toolSurface,
    toolSource: item.toolSource,
  };
  switch (item.type) {
    case "dynamic_tool": {
      const htmlRender = htmlRenderFromToolItem(item);
      const sentMessage = sentMessageFromToolItem(item);
      const image = generatedImagePath(item);
      const output = htmlRender
        ? { htmlRender }
        : sentMessage
          ? { sentMessage }
          : image
            ? { savedPath: image.path, status: "completed" }
            : null;
      return {
        ...marker,
        type: item.type,
        toolName: output ? item.toolName : null,
        input: null,
        ...(output ? { output } : {}),
      };
    }
    case "command_execution":
      return { ...marker, type: item.type, input: "" };
    case "file_change":
      return { ...marker, type: item.type, fileName: "[omitted]" };
    case "reasoning":
      return { ...marker, type: item.type, text: "", streaming: item.streaming };
    case "file_search":
    case "web_search":
      return { ...marker, type: item.type };
  }
}

function collectOlderRows(
  threadId: ThreadId,
  rows: OrchestrationV2ThreadTranscript["items"],
  items: OrchestrationV2TurnItem[],
) {
  if (!rows.length) throw new Error("Empty transcript window");
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.visibility !== "local") continue;
    if (
      row.sourceThreadId !== threadId ||
      row.item.threadId !== threadId ||
      row.sourceItemId !== row.item.id
    )
      throw new Error("Unexpected transcript source");
    if (row.item.deferredWork) throw new Error("Incomplete transcript work history");
    if (row.item.parentItemId) continue;
    const item = compactItem(row.item);
    if (!item) continue;
    const newer = items.at(-1);
    if (newer && (item.ordinal > newer.ordinal || item.id === newer.id))
      throw new Error("Overlapping transcript history");
    items.push(item);
  }
}

export function transcriptAccess({ environmentId }: ScopedThreadRef, signal: AbortSignal) {
  return () => {
    signal.throwIfAborted();
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationReadScope) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      throw new Error("Missing transcript permission");
  };
}

export async function loadTeamTranscript(
  ref: ScopedThreadRef,
  signal: AbortSignal,
): Promise<OrchestrationV2ThreadTranscript> {
  const { threadId, environmentId } = ref;
  const checkAccess = transcriptAccess(ref, signal);
  const options = { signal, reportFailure: false, reportDefect: false };
  const target = { environmentId, input: { threadId } };
  checkAccess();
  const result = await runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.threadTranscript,
    target,
    options,
  );
  checkAccess();
  if (result._tag === "Success") {
    if (result.value.threadId !== threadId) throw new Error("Unexpected transcript thread");
    return result.value;
  }
  const error = squashAtomCommandFailure(result);
  if (!invalidRequest(error) || error.reason !== "thread_transcript_too_large") throw error;

  const bounded = await runAtomCommand(appAtomRegistry, threadSnapshot, target, options);
  checkAccess();
  if (bounded._tag !== "Success") throw squashAtomCommandFailure(bounded);
  const { thread, updatedAt, visibleTurnItems } = boundedSnapshotProjection(bounded.value);
  if (thread.id !== threadId) throw new Error("Unexpected transcript thread");
  const items: OrchestrationV2TurnItem[] = [];
  collectOlderRows(threadId, visibleTurnItems, items);
  const seen = new Set<string>();
  let { historyCursor: cursor, hasMoreHistory, snapshotSequence } = bounded.value;
  while (hasMoreHistory) {
    if (!cursor || seen.has(cursor)) throw new Error("Invalid transcript cursor");
    seen.add(cursor);
    const older = await runAtomCommand(
      appAtomRegistry,
      threadHistory,
      { environmentId, input: { threadId, cursor } },
      options,
    );
    checkAccess();
    if (older._tag !== "Success") throw squashAtomCommandFailure(older);
    const page = older.value;
    // Each read reports the thread's latest event. A live run can advance it while
    // the cursor still anchors the preceding history by item identity.
    if (
      page.detached ||
      (page.hasEarlierUserMessage && !page.hasMoreHistory) ||
      page.snapshotSequence < snapshotSequence
    )
      throw new Error("Incomplete or stale transcript history");
    collectOlderRows(threadId, page.items, items);
    snapshotSequence = page.snapshotSequence;
    cursor = page.nextCursor;
    hasMoreHistory = page.hasMoreHistory;
  }
  if (cursor !== null) throw new Error("Unexpected transcript continuation");
  return {
    threadId,
    title: thread.title,
    updatedAt,
    items: items.reverse().map((item, position) => ({
      position,
      item,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      visibility: "local",
    })),
  };
}
