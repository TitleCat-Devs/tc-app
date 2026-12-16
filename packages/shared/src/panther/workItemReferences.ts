import {
  type ChatAttachment,
  type ComposerContextRecord,
  granolaReferenceId,
  type MessageId,
  PANTHER_WORK_ITEM_KIND,
  PANTHER_WORK_ITEM_READ_TOOL,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isWorkItem = Schema.is(
  Schema.Struct({
    kind: Schema.String,
    title: Schema.String,
    body: Schema.String,
    archive: Schema.optionalKey(Schema.Literal("[private]")),
    link: Schema.optionalKey(Schema.String),
    completeFile: Schema.optionalKey(Schema.String),
    mailFile: Schema.optionalKey(Schema.Struct({ mimeType: Schema.String })),
    fields: Schema.optionalKey(
      Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
    ),
  }),
);

export function isPantherWorkItemRecord(
  record: ComposerContextRecord,
): record is UnknownContextRecord {
  return record.kind === PANTHER_WORK_ITEM_KIND && "payload" in record;
}

export function titlecatCommitmentLabel(itemId: string | undefined) {
  const id =
    /^titlecat-record:commitment:([1-9]\d{0,17}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.exec(
      itemId ?? "",
    )?.[1];
  if (id) return `Title commitment ${id.includes("-") ? id.toLowerCase() : `#${id}`}`;
  return undefined;
}

export function workItemTitle(record: UnknownContextRecord) {
  const { payload } = record;
  if (!isWorkItem(payload)) return record.label;
  const commitment =
    payload.kind === "titlecat-record" &&
    "id" in payload &&
    typeof payload.id === "string" &&
    titlecatCommitmentLabel(payload.id);
  if (commitment) return commitment;
  const meeting =
    payload.kind === "granola-note" && payload.fields?.find(({ label }) => label === "Meeting");
  const title = meeting ? `${payload.title} · ${meeting.value}` : payload.title;
  return title.trim().slice(0, 512).toWellFormed() || record.label;
}

export function workItemProviderReference(record: UnknownContextRecord, messageId?: MessageId) {
  const title = workItemTitle(record);
  const noteId = granolaReferenceId(record);
  const { payload } = record;
  if (noteId) return { title, reference: { tool: "t3_granola_read", noteId } };
  if (
    isWorkItem(payload) &&
    (payload.kind === "titlecat-record" || payload.kind === "browser-context") &&
    !payload.body &&
    !payload.fields?.length &&
    payload.link
  ) {
    const url = URL.parse(payload.link);
    if (
      url &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    ) {
      return { title, reference: url.href };
    }
  }
  return {
    title,
    reference: { tool: PANTHER_WORK_ITEM_READ_TOOL, messageId, contextId: record.contextId },
  };
}

export function workItemIsPrivate(record: UnknownContextRecord) {
  return isWorkItem(record.payload) && record.payload.archive === "[private]";
}

export function workItemFilename(contextId: string, mailFilename?: string) {
  const extension =
    mailFilename === undefined
      ? "txt"
      : (mailFilename.match(/\.([a-z0-9]{1,12})$/i)?.[1]?.toLowerCase() ?? "bin");
  return `${contextId}.${extension}`;
}

export function workItemAttachmentName(record: ComposerContextRecord) {
  if (!isPantherWorkItemRecord(record) || !isWorkItem(record.payload)) return undefined;
  const { completeFile, mailFile, title } = record.payload;
  const name = workItemFilename(record.contextId, mailFile ? title : undefined);
  return completeFile === name ? name : undefined;
}

export function withoutWorkItemAttachments(
  attachments: ReadonlyArray<ChatAttachment>,
  records: ReadonlyArray<ComposerContextRecord> | undefined,
) {
  if (attachments.length === 0 || !records?.length) return attachments;
  const names = new Set(records.flatMap((record) => workItemAttachmentName(record) ?? []));
  if (names.size === 0) return attachments;
  const explicitFiles = new Set(
    records.flatMap((record) =>
      record.kind === "file" && "attachmentId" in record ? [record.attachmentId] : [],
    ),
  );
  return attachments.filter(
    (attachment) =>
      attachment.type !== "file" || !names.has(attachment.name) || explicitFiles.has(attachment.id),
  );
}
