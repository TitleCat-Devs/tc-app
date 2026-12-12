import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ChatAttachment,
  type ComposerContextRecord,
  type EnvironmentId,
  type OrchestrationMessageContext,
} from "@t3tools/contracts";
import * as Option from "effect/Option";

import type { ComposerFileAttachment } from "../../composerDraftStore";
import { fileAttachmentCapabilityBlockReason } from "../../components/chat/composerAttachmentFiles";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  readWorkObject,
  RECORD_MAX_CHARS,
  WORK_OBJECT_KIND,
  type WorkObject,
} from "../objects/workObject";

// Keep room for T3's context envelope, other attachment references and the user's prompt.
const INLINE_BUDGET = Math.floor(PROVIDER_SEND_TURN_MAX_INPUT_CHARS * 0.75);

function nameFor(id: string) {
  return `${id}.txt`;
}

function asText(item: WorkObject) {
  const entry = (message: {
    readonly author?: string | undefined;
    readonly at?: string | undefined;
    readonly body: string;
  }) =>
    [[message.at, message.author].filter(Boolean).join(" · "), message.body]
      .filter(Boolean)
      .join("\n");
  const header = [
    item.title,
    item.source,
    item.link || item.url,
    ...(item.fields ?? []).map(({ label, value }) => `${label}: ${value}`),
  ]
    .filter(Boolean)
    .join("\n");
  return [header, ...(item.thread ?? []).map(entry), entry(item)].join("\n\n");
}

function fileFor(record: ComposerContextRecord) {
  if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) return null;
  const payload = record.payload;
  return payload &&
    typeof payload === "object" &&
    "completeFile" in payload &&
    payload.completeFile === nameFor(record.contextId)
    ? payload.completeFile
    : null;
}

/** The file is owned by the chip, including when a queued message is edited. */
export function workItemFileNames(records: ReadonlyArray<ComposerContextRecord>) {
  return new Set(records.flatMap((record) => fileFor(record) ?? []));
}

// T3 edits ordinary attachments. Panther rebuilds work items from the prompt, carrying
// their generated files along only when the corresponding chips survive the edit.
export function queuedEditContent(
  edit: {
    readonly context?: OrchestrationMessageContext | undefined;
    readonly existingAttachments: ReadonlyArray<ChatAttachment>;
  },
  retained: ReadonlyArray<ComposerContextRecord> = [],
) {
  const records = edit.context?.records ?? [];
  const attachments = edit.existingAttachments;
  if (!records.some((record) => record.kind === WORK_OBJECT_KIND)) return { records, attachments };
  const hidden = workItemFileNames(records);
  for (const name of workItemFileNames(retained)) hidden.delete(name);
  return {
    records: records.filter((record) => record.kind !== WORK_OBJECT_KIND),
    attachments: attachments.filter(
      (attachment) => attachment.type !== "file" || !hidden.has(attachment.name),
    ),
  };
}

export function planWorkItemFiles(records: ReadonlyArray<ComposerContextRecord>, text: string) {
  if (!records.length) return { records, files: [] };
  const files = new Map<number, ComposerFileAttachment>();
  const wire = [...records];
  const sizes = records.map((record) =>
    "payload" in record ? JSON.stringify(record.payload).length : 0,
  );
  const budget = Math.min(INLINE_BUDGET, PROVIDER_SEND_TURN_MAX_INPUT_CHARS - text.length - 2_000);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  const order = sizes.map((size, index) => ({ size, index })).sort((a, b) => b.size - a.size);
  // Spill the largest sources first. Smaller ones can still fit whole alongside the files.
  for (const { size, index } of order) {
    if (size <= RECORD_MAX_CHARS && total <= budget) break;
    const record = records[index]!;
    if (!("payload" in record) || fileFor(record)) continue;
    const item = Option.getOrUndefined(readWorkObject(record.payload));
    if (!item) return null;
    const name = nameFor(record.contextId);
    const payload = {
      kind: item.kind,
      title: item.title.slice(0, 160),
      source: item.source.slice(0, 100),
      body: `The ${item.complete ? "full" : "selected"} text is in the attached UTF-8 file ${name}.`,
      completeFile: name,
      archive: "[private]",
    };
    const newSize = JSON.stringify(payload).length;
    if (newSize >= size) continue;
    const file = new File([asText(item)], name, { type: "text/plain" });
    files.set(index, {
      type: "file",
      id: ChatAttachmentId.make(randomUUID()),
      name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    });
    wire[index] = { ...record, payload };
    total += newSize - size;
  }
  return total <= budget
    ? { records: wire, files: records.flatMap((_, index) => files.get(index) ?? []) }
    : null;
}

/** Generated files never enter the draft or its persisted upload state. T3 owns a copy after ack. */
export function workItemUploads(
  files: ReadonlyArray<ComposerFileAttachment>,
  environmentId: EnvironmentId,
  isCurrent: () => boolean,
  subscribe: (listener: () => void) => () => void,
) {
  let stopWatching: (() => void) | undefined;
  const dispose = () => {
    if (!stopWatching) return;
    stopWatching();
    stopWatching = undefined;
    releaseDraftAttachments(files);
  };
  return {
    [Symbol.dispose]: dispose,
    async withFiles<T>(attachments: T[]): Promise<(T | ChatAttachment)[]> {
      if (!files.length) return attachments;
      if (!isCurrent()) throw new Error("The draft changed. Review it before sending again.");
      if (files.length + attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS)
        throw new Error("Too many attachments. Send these items in smaller groups.");
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
      const reason = fileAttachmentCapabilityBlockReason({
        files,
        attachmentUploadsCapabilityKnown: !!config,
        supportsAttachmentUploads: !!config,
        maxFileAttachmentBytes:
          config?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null,
      });
      if (reason) throw new Error(reason);
      stopWatching = subscribe(() => {
        if (!isCurrent()) dispose();
      });
      for (const image of files) startAttachmentUpload({ environmentId, image });
      await awaitAttachmentUploads(files.map((file) => file.id));
      const uploaded = getUploadedAttachments({ environmentId, images: files });
      if (!isCurrent() || !uploaded)
        throw new Error(
          "The complete text could not be uploaded. Review the attachments and try again.",
        );
      return [...attachments, ...uploaded];
    },
  };
}
