import type {
  ComposerContextId,
  ComposerContextRecord,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";

import type { recallComposerMessage } from "../../components/chat/composerPromptHistory";
import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import type { ChatAttachment, ChatMessage } from "../../types";
import { readWorkObject, workObjectRecord, WORK_OBJECT_KIND } from "../objects/workObject";
import {
  hasPantherDraftContext,
  readPantherDraftContextRecords,
  registerRestoredPantherContexts,
} from "./pantherComposerContextStore";
import {
  hasPantherReceipt,
  isRecoveredPantherFile,
  markRecoveredPantherFile,
  recoverPantherReceipts,
} from "./pantherSendReceipts";
import { bytesToBase64Url } from "../mail/mime";
import { fileFor, workItemFileNames, workItemText } from "./workItemFiles";

type Message = Pick<ChatMessage, "text" | "context" | "attachments">;

function isUserFile(message: Message, id: string) {
  return message.context?.records.some(
    (record) => record.kind === "file" && "attachmentId" in record && record.attachmentId === id,
  );
}

// A generated file can outlive a missing context record. User uploads have their own file record.
function orphanCandidate(message: Message, file: ChatAttachment) {
  return (
    file.type === "file" &&
    /^panther-item_\d+_\d+_\d+_\d+\.[a-z0-9]{1,12}$/i.test(file.name) &&
    !isUserFile(message, file.id)
  );
}

export function hasPantherEvidence(message: Message) {
  return (
    message.context?.records.some((record) => record.kind === WORK_OBJECT_KIND) ||
    hasPantherDraftContext(message.text) ||
    message.attachments?.some((file) => orphanCandidate(message, file))
  );
}

function reattach(): never {
  throw new Error(
    "Panther can’t verify this message’s attachments. Start a new message and reattach the items from your current account.",
  );
}

function sameItem(existing: ComposerContextRecord, restored: ComposerContextRecord) {
  if (!("payload" in existing && "payload" in restored)) return false;
  if (Equal.equals(existing.payload, restored.payload)) return true;
  if (!isRecoveredPantherFile(restored)) return false;
  const item = Option.getOrUndefined(readWorkObject(existing.payload));
  const file = Option.getOrUndefined(readWorkObject(restored.payload));
  return (
    item?.complete &&
    file &&
    item.kind === file.kind &&
    (isRecoveredPantherFile(existing) ? item.body : workItemText(item)) === file.body
  );
}

export async function preparePantherRewind(
  input: {
    readonly message: ChatMessage;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly routeThreadRef: ScopedThreadRef;
    readonly draftTarget: ComposerThreadTarget;
  },
  recall: typeof recallComposerMessage,
) {
  const { message, environmentId, threadId, routeThreadRef, draftTarget } = input;
  if (!hasPantherEvidence(message)) return;
  if (
    typeof draftTarget === "string" ||
    draftTarget.environmentId !== environmentId ||
    draftTarget.threadId !== threadId ||
    routeThreadRef.environmentId !== environmentId ||
    routeThreadRef.threadId !== threadId
  )
    reattach();

  const records = (message.context?.records ?? []).filter(({ kind }) => kind === WORK_OBJECT_KIND);
  const chips = new Map(
    records.map((record) => [record.contextId, formatComposerContextReference(record)]),
  );
  const referenced = (text: string) =>
    collectComposerContextReferences(text).flatMap(({ kind, contextId }) =>
      kind === WORK_OBJECT_KIND ? [contextId] : [],
    );
  const original = referenced(message.text);
  const editable = referenced(recall(message, chips).prompt);
  if (
    !records.length ||
    chips.size !== records.length ||
    new Set(original).size !== chips.size ||
    original.some((id) => !chips.has(id)) ||
    !Equal.equals(original, editable)
  )
    reattach();

  const isCurrent = () => records.every((record) => hasPantherReceipt(routeThreadRef, record));
  if (!isCurrent()) await recoverPantherReceipts(routeThreadRef, records);
  if (!isCurrent()) reattach();

  const names = workItemFileNames(records);
  const generated = new Map<string, number>();
  for (const [index, attachment] of (message.attachments ?? []).entries()) {
    if (attachment.type !== "file") continue;
    if (!names.has(attachment.name)) {
      if (orphanCandidate(message, attachment)) reattach();
      continue;
    }
    if (isUserFile(message, attachment.id)) continue;
    if (generated.has(attachment.name)) reattach();
    generated.set(attachment.name, index);
  }
  if (generated.size !== names.size) reattach();

  const restored = new Map<ComposerContextId, ComposerContextRecord>();
  return {
    check() {
      if (restored.size !== records.length || !isCurrent()) reattach();
    },
    generated: new Set(generated.values()),
    async recover(files: ReadonlyArray<File>) {
      for (const record of records) {
        if (!("payload" in record)) reattach();
        const item = Option.getOrUndefined(readWorkObject(record.payload));
        if (!item) reattach();
        const index = generated.get(fileFor(record) ?? "");
        if (index === undefined) {
          if (
            record.payload &&
            typeof record.payload === "object" &&
            "completeFile" in record.payload
          )
            reattach();
          restored.set(record.contextId, {
            ...record,
            contextId: workObjectRecord(item).contextId,
          });
          continue;
        }
        // The server can reclaim the file when the turn is removed. Restore the verified bytes before rewinding.
        const file = files[index];
        if (!file) reattach();
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!hasPantherReceipt(routeThreadRef, record, bytes)) reattach();
        if (item.mailFile) {
          restored.set(
            record.contextId,
            workObjectRecord({
              ...item,
              complete: true,
              body: "",
              mailFile: { mimeType: item.mailFile.mimeType, data: bytesToBase64Url(bytes) },
            }),
          );
          continue;
        }
        const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
        const fresh = workObjectRecord({ ...item, complete: true, body: text });
        markRecoveredPantherFile(fresh);
        restored.set(record.contextId, fresh);
      }
    },
    restore() {
      if (!isCurrent()) {
        throw new Error(
          "The thread was rewound, but your account changed. Reattach the items from your current account.",
        );
      }
      const current = useComposerDraftStore.getState().getComposerDraft(draftTarget);
      const existing =
        readPantherDraftContextRecords(draftTarget, current?.prompt ?? "", environmentId) ?? [];
      const additions: ComposerContextRecord[] = [];
      const replacements = new Map<ComposerContextId, string>();
      for (const [id, record] of restored) {
        const match =
          existing.find((candidate) => sameItem(candidate, record)) ??
          additions.find((candidate) => sameItem(candidate, record));
        if (!match) additions.push(record);
        replacements.set(id, formatComposerContextReference(match ?? record));
      }
      registerRestoredPantherContexts(draftTarget, environmentId, additions);
      return replacements;
    },
  };
}
