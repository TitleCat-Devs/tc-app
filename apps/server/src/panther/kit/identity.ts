import { CommandId, type MessageId, type ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { CommandReceiptStoreV2 } from "../../orchestration-v2/CommandReceiptStore.ts";
import type { ProjectionRuntimeRecoveryState } from "../../orchestration-v2/ProjectionStore.ts";

export const kitOrigin = { createdBy: "system", creationSource: "server" } as const;
export const kitCreationId = (id: ThreadId) => CommandId.make(`panther:kit:${id}`);

export function kitRequestId(threadId: ThreadId, messageId: MessageId) {
  const prefix = `${kitCreationId(threadId)}:`;
  const id = messageId.slice(prefix.length);
  return messageId.startsWith(prefix) && /^[0-9a-f]{32}$/u.test(id) ? id : null;
}

export const kitMessageReceipt = Effect.fnUntraced(function* (threadId: ThreadId, id: MessageId) {
  const receipts = yield* CommandReceiptStoreV2;
  const receipt = yield* receipts.getByCommandId(CommandId.make(id));
  if (Option.isNone(receipt)) return "absent" as const;
  return receipt.value.threadId === threadId &&
    receipt.value.commandType === "message.dispatch" &&
    receipt.value.status === "accepted"
    ? ("accepted" as const)
    : ("denied" as const);
});

export const isAcceptedKitPrompt = Effect.fnUntraced(function* (
  thread: ProjectionRuntimeRecoveryState["thread"],
  messageId: MessageId,
) {
  const env = yield* HostProcess.Environment;
  if (
    !env.PANTHER_KIT_SOCKET ||
    thread.projectId !== env.PANTHER_KIT_PROJECT_ID?.trim() ||
    !/^kit-[0-9a-f]{32}$/u.test(thread.id) ||
    thread.createdBy !== kitOrigin.createdBy ||
    thread.creationSource !== kitOrigin.creationSource ||
    kitRequestId(thread.id, messageId) === null
  )
    return false;

  const receipts = yield* CommandReceiptStoreV2;
  const receipt = yield* receipts.getByCommandId(kitCreationId(thread.id));
  return (
    Option.isSome(receipt) &&
    receipt.value.threadId === thread.id &&
    receipt.value.commandType === "thread.create" &&
    receipt.value.status === "accepted" &&
    (yield* kitMessageReceipt(thread.id, messageId)) === "accepted"
  );
});
