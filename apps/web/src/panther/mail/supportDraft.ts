import { bytesToBase64 } from "./mime";
import { recipientError } from "./recipients";
import type { SupportReply } from "./sharedMail";
import type {
  SupportAttempt,
  SupportDraft,
  SupportFields,
  SupportReceipt,
  SupportSave,
} from "./sharedMailApi";

export const EMPTY_SUPPORT_DRAFT: SupportFields = {
  to: "",
  cc: "",
  bcc: "",
  subject: "",
  body: "",
};

export function draftFields({ to, cc, bcc, subject, body }: SupportDraft): SupportFields {
  return { to, cc, bcc, subject, body };
}

export function sameDraft(fields: SupportFields, saved: SupportFields) {
  return (
    fields.to === saved.to &&
    fields.cc === saved.cc &&
    fields.bcc === saved.bcc &&
    fields.subject === saved.subject &&
    fields.body === saved.body
  );
}

export function reviewError(fields: SupportFields) {
  const problem = recipientError(fields);
  if (problem) return problem;
  if (!fields.subject.trim()) return "Add a subject.";
  if (!fields.body.trim()) return "Write a message before sending.";
  return null;
}

export function attachmentError(
  files: readonly File[],
  retained: SupportDraft["attachments"],
  savedCount = 0,
) {
  const uploaded = files.reduce((total, file) => total + file.size, 0);
  if (files.length > 12 || uploaded > 8 * 1024 * 1024) {
    return "Add up to 12 files totalling 8 MB per save.";
  }
  const existing = retained?.reduce((total, file) => total + (file.size ?? 0), 0) ?? 0;
  if (
    files.length + (retained?.length ?? savedCount) > 20 ||
    uploaded + existing > 18 * 1024 * 1024
  ) {
    return "Keep the message to 20 attachments totalling at most 18 MB.";
  }
  if (files.some((file) => !file.size)) return "Empty files can’t be attached.";
  if (files.some((file) => file.name.length > 200))
    return "Use file names of 200 characters or fewer.";
  return null;
}

function escapedHtml(text: string) {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r?\n/g, "<br>");
  return escaped ? `<div>${escaped}</div>` : "";
}

export async function supportSave(
  fields: SupportFields,
  saved: SupportDraft | null,
  reply: SupportReply | null,
  files: readonly File[],
  requestId: string,
  retained: SupportDraft["attachments"] = saved?.attachments,
): Promise<SupportSave> {
  const error = attachmentError(files, retained, saved?.files.length);
  if (error) throw new Error(error);
  if (saved && (!saved.editable || saved.pending_attempt || !saved.attachments))
    throw new Error("This draft can no longer be changed.");
  const { to, cc, bcc, subject, body } = fields;
  const attachments = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      data: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
    })),
  );
  const base = {
    requestId,
    to,
    cc,
    bcc,
    subject,
    ...(attachments.length ? { files: attachments } : {}),
  };
  // On existing drafts the server replaces only the editable text, preserving signatures and quotes.
  if (saved) {
    return {
      ...base,
      version: Number(saved.revision),
      bodyText: body,
      ...(retained && saved.attachments && retained.length !== saved.attachments.length
        ? { retainedAttachmentIds: retained.map((file) => file.id) }
        : {}),
    };
  }
  return {
    ...base,
    body: escapedHtml(body),
    ...(reply ? { sourceActivityId: reply.message.id, contextActivityId: reply.latestId } : {}),
  };
}

export function supportAttempt(draft: SupportDraft): SupportAttempt | null {
  return draft.pending_attempt
    ? { version: Number(draft.revision), attemptId: draft.pending_attempt }
    : null;
}

// A timeout or contradictory receipt can only be checked against the existing attempt.
export function supportDelivery(receipt: SupportReceipt | null, attempt: SupportAttempt) {
  if (receipt?.state === "sent" && receipt.sent) return { state: "sent" } as const;
  if (receipt?.state === "rejected" && !receipt.sent && !receipt.pending_attempt) {
    return {
      state: "rejected",
      changed: !!receipt.thread_changed,
      message:
        receipt.message || "Support couldn’t send this message. Review the draft and try again.",
    } as const;
  }
  return {
    state: "pending",
    attempt: { ...attempt, attemptId: receipt?.pending_attempt || attempt.attemptId },
    message:
      receipt?.message ||
      "Delivery isn’t confirmed yet. Check the original send before taking further action.",
  } as const;
}
