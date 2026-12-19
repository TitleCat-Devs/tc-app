import {
  type AtomCommandResult,
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  type AssetResource,
  OrchestrationV2CommandOutputFrame,
  type OrchestrationV2ConversationMessage,
  OrchestrationV2GetTurnItemResult,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Subagent,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { boundedSnapshotProjection } from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import { restoreHistoryPageBodies } from "@t3tools/shared/orchestrationV2DedupedBodies";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentSession } from "../../state/session";
import { encodeTeamPacket, liveThreadScope } from "./liveThreadScope";
import { threadHistory, threadSnapshot, transcriptAccess } from "./loadTeamTranscript";
import { isSharedSubagentId } from "../team-sessions/threadReadNotice";

const encodeSnapshot = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));
const encodeHistory = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const encodeDetail = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));
const encodeOutput = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2CommandOutputFrame));
type Write = (
  op: "stream" | "history" | "item" | "command",
  target: string,
  encoded: string,
) => Promise<void>;

const firstPage = "earlier";

// Native cursors and page boundaries move with each snapshot. Give older items
// stable pages across appends, retaining at most one unfinished page between reads.
function historyWriter(write: Write) {
  let target = firstPage;
  let size = 0;
  let items: OrchestrationV2ProjectedTurnItem[] = [];
  let messages: OrchestrationV2ConversationMessage[] = [];
  let subagents: OrchestrationV2Subagent[] = [];

  async function flush(nextCursor: string | null) {
    const page = encodeHistory({
      // The reader restores the sequence of the committed snapshot before reducing.
      snapshotSequence: 0,
      items: items.reverse().map((row, position) => ({ ...row, position })),
      ...(messages.length && { messages: messages.reverse() }),
      ...(subagents.length && { subagents: subagents.reverse() }),
      nextCursor,
      hasMoreHistory: nextCursor !== null,
    });
    await write("history", target, encodeTeamPacket(page));
    if (nextCursor) target = nextCursor;
    items = [];
    subagents = [];
    messages = [];
    size = 0;
  }

  return async (page: OrchestrationV2ThreadHistoryPage) => {
    const byMessage = new Map(page.messages?.map((message) => [message.id, message]));
    const byAgent = new Map(page.subagents?.map((agent) => [agent.id, agent]));
    for (let index = page.items.length - 1; index >= 0; index--) {
      const row = page.items[index]!;
      const { item } = row;
      const message =
        item.type === "user_message" || item.type === "assistant_message"
          ? byMessage.get(item.messageId)
          : undefined;
      const agent = item.type === "subagent" ? byAgent.get(item.subagentId) : undefined;
      const weight = JSON.stringify([item, message, agent]).length;
      const newest = items[0];
      if (
        newest &&
        (Math.floor(item.ordinal / 128) !== Math.floor(newest.item.ordinal / 128) ||
          items.length >= 128 ||
          size + weight > 1024 * 1024)
      )
        await flush("through-" + row.sourceItemId);
      items.push(row);
      if (message) messages.push(message);
      if (agent) subagents.push(agent);
      size += weight;
    }
    if (!page.hasMoreHistory) await flush(null);
  };
}

export async function collectThreadArchive(
  ref: ScopedThreadRef,
  signal: AbortSignal,
  write: Write,
): Promise<{
  sequence: number;
  assets: ReadonlyMap<string, AssetResource>;
  attachmentSizes: ReadonlyMap<string, number>;
  children: ReadonlySet<ThreadId>;
}> {
  const { threadId, environmentId } = ref;
  const scope = liveThreadScope(ref);
  const checkAccess = transcriptAccess(ref, signal);
  const options = {
    signal,
    label: "Panther thread archive",
    reportFailure: false,
    reportDefect: false,
  };
  function checked<A>(result: AtomCommandResult<A, unknown>) {
    checkAccess();
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    return result.value;
  }
  const store: Write = async (op, target, encoded) => {
    checkAccess();
    await write(op, target, encoded);
    checkAccess();
  };

  async function detail(item: OrchestrationV2TurnItem) {
    checkAccess();
    const itemId = scope.item(item.id, item.type === "command_execution");
    if (!itemId) throw new Error("Unlisted thread item");
    const input = { threadId, itemId };
    if (
      item.type === "command_execution" &&
      appAtomRegistry.get(environmentSession.initialConfigValueAtom(environmentId))?.environment
        .capabilities.commandOutputStreaming
    ) {
      // The first value is the current terminal tail. Do not keep a running command open.
      const source = orchestrationEnvironment.v2.commandOutput({ environmentId, input });
      const { output, running } = checked(
        await executeAtomQuery(appAtomRegistry, source, {
          ...options,
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        }),
      );
      const frame = {
        kind: "replace",
        text: output.text,
        truncated: output.truncated,
        running,
      } as const;
      return store("command", itemId, encodeTeamPacket(encodeOutput(frame)) + "\n");
    }
    let full = item;
    if (turnItemNeedsDetailFetch(item)) {
      full = await scope.detail(item, signal);
      if (full.type !== "command_execution")
        return store("item", itemId, encodeTeamPacket(encodeDetail({ item: full })));
    }
    if (full.type === "command_execution") {
      const frame = {
        kind: "replace",
        text: commandItemOutput(full) ?? "",
        truncated: false,
        running: turnItemDetailRevision(full) === "live",
      } as const;
      await store("command", itemId, encodeTeamPacket(encodeOutput(frame)) + "\n");
    }
  }

  const children = new Set<ThreadId>();
  let oldest = Infinity;
  async function collect(rows: readonly OrchestrationV2ProjectedTurnItem[]) {
    for (let index = rows.length - 1; index >= 0; index--) {
      const { item } = rows[index]!;
      if (
        item.deferredWork ||
        ((item.type === "user_message" || item.type === "assistant_message") && item.textOmitted)
      )
        throw new Error("Incomplete thread history");
      // A page can prepend the matching interrupt request outside its ordinal range.
      if (item.type !== "run_interrupt_request") {
        if (item.ordinal > oldest) throw new Error("Overlapping thread history");
        oldest = item.ordinal;
      }
      if (item.type === "subagent" && isSharedSubagentId(item.childThreadId))
        children.add(item.childThreadId);
      if (item.type === "command_execution" || turnItemNeedsDetailFetch(item)) await detail(item);
    }
  }

  checkAccess();
  const bounded = checked(
    await runAtomCommand(
      appAtomRegistry,
      threadSnapshot,
      { environmentId, input: { threadId } },
      options,
    ),
  );
  if (bounded.hasMoreHistory !== !!bounded.historyCursor) throw new Error("Invalid history cursor");
  const snapshot = await scope.packet({ ...bounded, kind: "snapshot" }, signal);
  if (snapshot.kind !== "snapshot") throw new Error("Missing thread snapshot");
  await store(
    "stream",
    "",
    encodeTeamPacket(
      encodeSnapshot({
        ...snapshot,
        historyCursor: bounded.hasMoreHistory ? firstPage : null,
      }),
    ) + "\n",
  );
  await collect(boundedSnapshotProjection(snapshot).visibleTurnItems);

  const saveHistory = historyWriter(store);
  const seen = new Set<string>();
  let cursor = bounded.historyCursor;
  let sequence = bounded.snapshotSequence;
  while (cursor) {
    if (!scope.hasCursor(cursor) || seen.has(cursor)) throw new Error("Invalid history cursor");
    seen.add(cursor);
    const page = checked(
      await runAtomCommand(
        appAtomRegistry,
        threadHistory,
        { environmentId, input: { threadId, cursor } },
        options,
      ),
    );
    if (
      page.detached ||
      !page.items.length ||
      page.snapshotSequence < sequence ||
      page.hasMoreHistory !== !!page.nextCursor ||
      (page.hasEarlierUserMessage && !page.hasMoreHistory)
    )
      throw new Error("Incomplete or stale thread history");
    const items = page.items.filter((row) => {
      if (row.visibility !== "local" || !scope.item(row.item.id, false)) return true;
      if (row.item.type !== "run_interrupt_request") throw new Error("Overlapping thread history");
      return false;
    });
    const local = restoreHistoryPageBodies(await scope.history({ ...page, items }, signal));
    await collect(local.items);
    await saveHistory(local);
    cursor = page.nextCursor;
    sequence = page.snapshotSequence;
  }
  return {
    sequence: bounded.snapshotSequence,
    assets: scope.assets,
    attachmentSizes: scope.attachmentSizes,
    children,
  };
}
