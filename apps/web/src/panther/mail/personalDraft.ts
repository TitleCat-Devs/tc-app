import { randomUUID } from "../../lib/utils";
import {
  titlecatErrorCode,
  titlecatErrorStatus,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
import { buildMimeMessage, type ComposeSeed, encodeRawMessage } from "./compose";
import {
  createDraft,
  type GmailDraft,
  getAttachment,
  listDraftIdsByMessage,
  updateDraft,
} from "./gmailApi";
import { mailboxSignal } from "./mailSync";
import { base64UrlToBytes, parseAddressList } from "./mime";

export interface ComposeAttachment {
  readonly key: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly file?: File;
  readonly source?: {
    readonly messageId: string;
    readonly attachmentId?: string;
    readonly data?: string;
  };
}

export interface ComposeRequest {
  readonly key: string;
  readonly title: string;
  readonly placement: "inline" | "standalone";
  readonly seed: ComposeSeed;
  readonly attachments: readonly ComposeAttachment[];
  readonly replySource?: string;
  readonly replyQuote?: string;
  readonly draftMessageId?: string;
  readonly openInGmail?: string;
}

export interface PersonalFields {
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
  readonly subject: string;
  readonly text: string;
  readonly attachments: readonly ComposeAttachment[];
}

// The email host caps the JSON request at 24 MiB. Attachments are base64 encoded twice.
const MAX_RAW_BYTES = 24 * 1024 * 1024 - 4096;
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

const changed = "This draft changed in Gmail. Copy your edits and reopen it from Drafts.";
const unknown =
  "Gmail couldn’t confirm the save. Copy your edits and check Drafts before continuing.";

export function createPersonalDraft(request: ComposeRequest) {
  const login = titlecatSessionId();
  const signal = mailboxSignal();
  const current = () => login !== null && login === titlecatSessionId() && !signal.aborted;
  const check = () => {
    if (!current())
      throw new Error("The mailbox changed. Reopen this draft in the original account.");
  };
  let saved: { fields: PersonalFields; draft: GmailDraft } | undefined;
  let previous: Promise<unknown> = Promise.resolve();
  let blocked: Error | undefined;
  const block = (message: string) => {
    blocked = new Error(message);
    return blocked;
  };
  // Replacing a Gmail draft retires its previous message and attachment IDs.
  const resolved = new WeakMap<ComposeAttachment, Uint8Array>();

  const resolveAttachment = async (attachment: ComposeAttachment) => {
    check();
    const { file, source, filename, mimeType } = attachment;
    let bytes = resolved.get(attachment);
    if (!bytes) {
      if (file) bytes = new Uint8Array(await file.arrayBuffer());
      else if (source?.data !== undefined) bytes = base64UrlToBytes(source.data);
      else if (source?.attachmentId) {
        bytes = base64UrlToBytes(
          await getAttachment(source.messageId, source.attachmentId, signal),
        );
      } else throw new Error(`Open this draft in Gmail to keep ${filename}.`);
      check();
      if (attachment.size && !bytes.length)
        throw new Error(`Could not load ${filename}. Try again.`);
      resolved.set(attachment, bytes);
    }
    return { filename, mimeType, bytes };
  };

  const persist = async (fields: PersonalFields) => {
    check();
    if (blocked) throw blocked;
    if (request.openInGmail) throw new Error("Open this draft in Gmail to edit it.");
    if (saved?.fields === fields) return saved.draft;
    const { to, cc, bcc, subject, text, attachments } = fields;
    if (attachments.reduce((total, item) => total + item.size, 0) > MAX_ATTACHMENT_BYTES)
      throw new Error("Attachments must total 12 MB or less.");
    const files = await Promise.all(attachments.map(resolveAttachment));
    check();
    const raw = encodeRawMessage(
      buildMimeMessage(
        {
          to: parseAddressList(to),
          cc: parseAddressList(cc),
          bcc: parseAddressList(bcc),
          subject,
          text,
          inReplyTo: request.seed.inReplyTo,
          references: request.seed.references,
          attachments: files,
        },
        `panther-${randomUUID()}`,
      ),
    );
    if (raw.length > MAX_RAW_BYTES)
      throw new Error("This message is too large to save. Shorten it or remove an attachment.");

    const threadId = saved?.draft.message?.threadId ?? request.seed.threadId;
    const revision = saved?.draft.message?.id ?? request.draftMessageId;
    let draft: GmailDraft;
    if (revision) {
      const id = saved?.draft.id ?? (await listDraftIdsByMessage(signal)).get(revision);
      check();
      if (!id) throw block(changed);
      draft = await updateDraft(id, revision, raw, threadId, signal).catch((cause: unknown) => {
        if (titlecatErrorCode(cause) === "draft_changed") throw block(changed);
        throw cause;
      });
      if (draft.id !== id) throw block(unknown);
    } else {
      draft = await createDraft(raw, threadId, signal).catch((cause: unknown) => {
        const status = titlecatErrorStatus(cause);
        // A second POST after a lost response could create another copy of this draft.
        if (status === null || status === 408 || status >= 500) throw block(unknown);
        throw cause;
      });
    }
    check();
    if (!draft.id || !draft.message?.id) throw block(unknown);
    saved = { fields, draft };
    return draft;
  };

  return {
    current,
    signal,
    isBlocked: () => blocked !== undefined,
    save: (fields: PersonalFields) => {
      const write = previous.then(() => persist(fields));
      previous = write.catch(() => undefined);
      return write;
    },
  };
}
