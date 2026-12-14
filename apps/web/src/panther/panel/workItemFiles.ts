import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ChatAttachment,
  type ChatFileAttachment,
  type ComposerContextRecord,
  type EnvironmentId,
  type OrchestrationMessageContext,
} from "@t3tools/contracts";
import { titleMessages } from "@t3tools/shared/panther/contextText";
import * as Option from "effect/Option";

import type { ComposerFileAttachment } from "../../composerDraftStore";
import { readPreparedConnection } from "../../state/session";
import {
  environmentFileAttachmentBytes,
  fileAttachmentCapabilityBlockReason,
} from "../../components/chat/composerAttachmentFiles";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { base64UrlToBytes } from "../mail/mime";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  readWorkObject,
  RECORD_MAX_CHARS,
  WORK_OBJECT_KIND,
  type WorkObject,
} from "../objects/workObject";

import { isRecoveredPantherFile, markPantherFileContent } from "./pantherSendReceipts";

// Keep room for T3's context envelope, other attachment references and the user's prompt.
const INLINE_BUDGET = Math.floor(PROVIDER_SEND_TURN_MAX_INPUT_CHARS * 0.75);

function nameFor(id: string, item?: WorkObject) {
  const extension = item?.mailFile
    ? (item.title.match(/\.([a-z0-9]{1,12})$/i)?.[1]?.toLowerCase() ?? "bin")
    : "txt";
  return id + "." + extension;
}

export function workItemText(item: WorkObject) {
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

export function fileFor(record: ComposerContextRecord) {
  if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) return null;
  const payload = record.payload;
  return payload &&
    typeof payload === "object" &&
    "completeFile" in payload &&
    payload.completeFile ===
      nameFor(record.contextId, Option.getOrUndefined(readWorkObject(payload)))
    ? payload.completeFile
    : null;
}

/** The file is owned by the chip, including when a queued message is edited. */
export function workItemFileNames(records: ReadonlyArray<ComposerContextRecord>) {
  return new Set(records.flatMap((record) => fileFor(record) ?? []));
}

function userFile(records: ReadonlyArray<ComposerContextRecord>, id: string) {
  return records.some(
    (item) => item.kind === "file" && "attachmentId" in item && item.attachmentId === id,
  );
}

export function queuedItemFile(
  record: ComposerContextRecord,
  records: ReadonlyArray<ComposerContextRecord>,
  attachments: ReadonlyArray<ChatAttachment>,
) {
  const name = fileFor(record);
  if (!name) return;
  const matches = attachments.filter(
    (item): item is ChatFileAttachment =>
      item.type === "file" && item.name === name && !userFile(records, item.id),
  );
  return matches.length === 1 ? matches[0] : undefined;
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
      (attachment) =>
        attachment.type !== "file" ||
        !hidden.has(attachment.name) ||
        userFile(records, attachment.id),
    ),
  };
}

export function planWorkItemFiles(records: ReadonlyArray<ComposerContextRecord>, text: string) {
  if (!records.length) return { records, files: [] };
  const files = new Map<number, ComposerFileAttachment>();
  const wire = [...records];
  // Binary parts always travel as files, even when their base64 would fit in a prompt.
  for (const [index, record] of records.entries()) {
    if (!("payload" in record) || fileFor(record)) continue;
    const item = Option.getOrUndefined(readWorkObject(record.payload));
    if (!item?.mailFile) continue;
    if (item.kind !== "email" || !item.mailFile.data) return null;
    const name = nameFor(record.contextId, item);
    const { mimeType, data } = item.mailFile;
    const bytes = base64UrlToBytes(data);
    const payload = {
      ...item,
      mailFile: { mimeType },
      body: "Only the selected email attachment is included. See " + name + ".",
      completeFile: name,
      archive: "[private]",
    };
    const wireRecord = { ...record, payload };
    wire[index] = wireRecord;
    markPantherFileContent(wireRecord, bytes);
    const file = new File([bytes.slice().buffer], name, { type: mimeType });
    files.set(index, {
      type: "file",
      id: ChatAttachmentId.make(randomUUID()),
      name,
      mimeType,
      sizeBytes: file.size,
      file,
    });
  }
  const sizes = wire.map((record) =>
    "payload" in record ? JSON.stringify(record.payload).length : 0,
  );
  const budget = Math.min(INLINE_BUDGET, PROVIDER_SEND_TURN_MAX_INPUT_CHARS - text.length - 2_000);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  const order = sizes.map((size, index) => ({ size, index })).sort((a, b) => b.size - a.size);
  // Spill the largest sources first. Smaller ones can still fit whole alongside the files.
  for (const { size, index } of order) {
    if (size <= RECORD_MAX_CHARS && total <= budget) break;
    const record = wire[index]!;
    if (!("payload" in record) || fileFor(record)) continue;
    const item = Option.getOrUndefined(readWorkObject(record.payload));
    if (!item) return null;
    const name = nameFor(record.contextId);
    const mail = item.kind === "email" || item.kind === "shared-mail";
    const stub = {
      kind: item.kind,
      title: item.title.slice(0, 160),
      source: item.source.slice(0, 100),
      body: `The ${item.complete ? "full" : "selected"} text is in the attached UTF-8 file ${name}.`,
      ...(item.id ? { id: item.id } : {}),
      ...(item.staffWide ? { staffWide: true } : {}),
      ...(mail && item.url ? { url: item.url } : {}),
      ...(mail && item.emailIds ? { emailIds: item.emailIds } : {}),
      completeFile: name,
      archive: "[private]",
    };
    // The title generator sees file names only. A preview must never force another upload.
    let payload: typeof stub & { titlePreview?: string } = stub;
    if (mail && !isRecoveredPantherFile(record)) {
      const { earlier, latest } = titleMessages(item);
      const titlePreview = [...(earlier ?? []), latest].filter(Boolean).join("\n");
      const preview = { ...stub, titlePreview };
      if (titlePreview && total - size + JSON.stringify(preview).length <= budget)
        payload = preview;
    }
    const newSize = JSON.stringify(payload).length;
    if (newSize >= size) continue;
    const text = isRecoveredPantherFile(record) ? item.body : workItemText(item);
    const wireRecord = { ...record, payload };
    wire[index] = wireRecord;
    markPantherFileContent(wireRecord, text);
    const file = new File([text], name, { type: "text/plain" });
    files.set(index, {
      type: "file",
      id: ChatAttachmentId.make(randomUUID()),
      name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    });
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
  recovered: ReadonlyArray<ChatFileAttachment> = [],
) {
  const count = files.length + recovered.length;
  let stopWatching: (() => void) | undefined;
  let upload: Promise<ReadonlyArray<ChatAttachment>> | undefined;
  const dispose = () => {
    if (!stopWatching) return;
    stopWatching();
    stopWatching = undefined;
    releaseDraftAttachments(files);
  };
  const uploadFiles = async () => {
    if (!files.length) return recovered;
    stopWatching = subscribe(() => {
      if (!isCurrent()) dispose();
    });
    for (const image of files) startAttachmentUpload({ environmentId, image });
    await awaitAttachmentUploads(files.map((file) => file.id));
    const uploaded = getUploadedAttachments({ environmentId, images: files });
    if (!isCurrent() || !uploaded)
      throw new Error(
        "The attachment could not be uploaded. Review the attachments and try again.",
      );
    return [...recovered, ...uploaded];
  };
  const prepare = (otherCount: number) => {
    if (!isCurrent()) throw new Error("The draft changed. Review it before sending again.");
    if (count + otherCount > PROVIDER_SEND_TURN_MAX_ATTACHMENTS)
      throw new Error("Too many attachments. Send these items in smaller groups.");
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    const reason = fileAttachmentCapabilityBlockReason({
      environmentId,
      files: [...files, ...recovered],
      attachmentUploadsCapabilityKnown: !!config,
      supportsAttachmentUploads: !!config,
      maxFileAttachmentBytes: environmentFileAttachmentBytes(
        config ?? null,
        readPreparedConnection(environmentId),
      ),
    });
    if (reason) throw new Error(reason);
    return (upload ??= uploadFiles());
  };
  return {
    [Symbol.dispose]: dispose,
    hasFiles: count > 0,
    async preflight(otherCount: number) {
      try {
        if (count) await prepare(otherCount);
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : "Couldn’t prepare the attachment.";
      }
    },
    async withFiles<T>(attachments: T[]): Promise<(T | ChatAttachment)[]> {
      if (!count) return attachments;
      return [...attachments, ...(await prepare(attachments.length))];
    },
  };
}
