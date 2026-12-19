import * as Schema from "effect/Schema";

import { randomUUID } from "../../lib/utils";
import { mapLimit } from "../mapLimit";
import {
  titlecatErrorCode,
  titlecatErrorStatus,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
import {
  buildMimeMessage,
  type ComposeSeed,
  deriveReply,
  draftSeed,
  encodeRawMessage,
} from "./compose";
import {
  createDraft,
  discardDraft,
  type DraftChanges,
  findDraftByMessage,
  getAttachment,
  getDraft,
  type SavedDraft,
  sendDraft,
  updateDraft,
} from "./gmailApi";
import { inlinePhotoIds, splitDraftQuote } from "./mailBody";
import { removeDraftFromCache } from "./mailStore";
import { mailboxSignal } from "./mailSync";
import { validateGmailSender } from "./mailWritingApi";
import {
  base64UrlToBytes,
  extractMessageContent,
  formatAddress,
  type ParsedMessage,
  parseAddressList,
  parseMessage,
} from "./mime";
import { recipientError } from "./recipients";

export interface ComposeAttachment {
  readonly key: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly contentId?: string | undefined;
  readonly file?: File;
  readonly source?: {
    readonly messageId: string;
    readonly attachmentId?: string;
    /** A file part can carry a Content-ID while retaining its attachment disposition. */
    readonly contentId?: string;
    readonly data?: string;
  };
}

export interface ComposeRequest {
  readonly key: string;
  readonly title: string;
  readonly myEmail?: string;
  readonly placement: "inline" | "standalone";
  readonly seed: ComposeSeed;
  readonly attachments: readonly ComposeAttachment[];
  readonly autoOpenedInline?: boolean;
  readonly helpWrite?: boolean;
  readonly replyQuote?: string;
  readonly gmailDraftId?: string;
  readonly draftMessageId?: string;
  readonly pendingBody?: {
    readonly message: ParsedMessage;
    readonly quote?: string;
    readonly url: string;
  };
}

export interface PersonalFields {
  readonly from?: string | undefined;
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string | undefined;
  readonly attachments: readonly ComposeAttachment[];
}

// The email host caps the JSON request at 24 MiB. Attachments are base64 encoded twice.
const MAX_RAW_BYTES = 24 * 1024 * 1024 - 4096;
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

export function remoteAttachments(
  message: ParsedMessage,
  includeInline = false,
): ComposeAttachment[] {
  return message.content.attachments
    .filter((attachment) => includeInline || !attachment.inline)
    .map((attachment, index) => ({
      key: `${message.id}:${attachment.partId}:${index}`,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      size: attachment.size,
      ...(attachment.inline ? { contentId: attachment.contentId } : {}),
      source: {
        messageId: message.id,
        ...(attachment.attachmentId ? { attachmentId: attachment.attachmentId } : {}),
        ...(attachment.contentId && !attachment.inline ? { contentId: attachment.contentId } : {}),
        ...(attachment.data !== undefined ? { data: attachment.data } : {}),
      },
    }));
}

export function draftFiles({ attachments, html }: Pick<PersonalFields, "attachments" | "html">) {
  const files = attachments.filter((file) => !file.contentId);
  if (!files.some((file) => file.source?.contentId)) return files;
  const quote = splitDraftQuote(html);
  if (!quote) return files;
  const quoted = inlinePhotoIds(quote.quoted);
  const authored = inlinePhotoIds(quote.body);
  return files.filter(({ source }) => {
    const id = source?.contentId;
    return !id || !quoted.has(id) || authored.has(id);
  });
}

function openDraft(
  draft: ParsedMessage,
  email: string,
  threaded: boolean,
  quote?: string,
): ComposeRequest {
  const seed = draftSeed(draft);
  // A reopened draft can include arbitrary text. Only recognize an exact quote of its parent.
  const normalized = quote ? seed.text.replace(/\r\n/g, "\n") : seed.text;
  const replyQuote =
    quote && (normalized.endsWith(quote) || normalized.trim() === quote.trim()) ? quote : undefined;
  return {
    key: `draft:${draft.id}`,
    title: threaded ? "Draft reply" : "Draft",
    myEmail: email,
    placement: threaded ? "inline" : "standalone",
    seed: replyQuote ? { ...seed, text: normalized } : seed,
    ...(replyQuote ? { replyQuote } : {}),
    attachments: remoteAttachments(draft, true),
    draftMessageId: draft.id,
    ...(draft.content.pendingBodies.length
      ? {
          pendingBody: {
            message: draft,
            ...(quote && { quote }),
            url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${encodeURIComponent(draft.threadId)}`,
          },
        }
      : {}),
  };
}

export function draftRequest(
  draft: ParsedMessage,
  messages: readonly ParsedMessage[],
  email: string,
) {
  const sent = messages.filter((message) => !message.labelIds.includes("DRAFT"));
  const parent = draft.inReplyTo && sent.find((message) => message.messageId === draft.inReplyTo);
  return openDraft(
    draft,
    email,
    sent.length > 0,
    parent ? deriveReply(parent, "reply", [email]).text : undefined,
  );
}

function fieldsFor({ seed, attachments }: ComposeRequest): PersonalFields {
  return {
    from: seed.from,
    to: seed.to.map(formatAddress).join(", "),
    cc: seed.cc.map(formatAddress).join(", "),
    bcc: (seed.bcc ?? []).map(formatAddress).join(", "),
    subject: seed.subject,
    text: seed.text,
    html: seed.html,
    attachments,
  };
}

function draftChanges(previous: PersonalFields, next: PersonalFields): DraftChanges {
  const occurrence = new Map<string, number>();
  const remove = previous.attachments.flatMap((file) => {
    const name = file.filename;
    const cid = file.contentId ?? "";
    const key = JSON.stringify([name, cid]);
    const index = occurrence.get(key) ?? 0;
    occurrence.set(key, index + 1);
    return next.attachments.includes(file) ? [] : [{ name, cid, index }];
  });
  return {
    body: previous.text !== next.text || previous.html !== next.html,
    headers: (["from", "to", "cc", "bcc", "subject"] as const).filter(
      (key) => previous[key] !== next[key],
    ),
    remove,
  };
}

interface RemoteDraft {
  readonly draft: SavedDraft;
  readonly request: ComposeRequest;
}

const conflictMessage = {
  changed: "This draft changed in Gmail. Review both versions before continuing.",
  missing: "This version is no longer in Gmail. It may have been discarded, sent or replaced.",
  unavailable: "Gmail couldn’t confirm the latest version of this draft.",
  unconfirmed: "Gmail didn’t confirm the save. Check Drafts before saving another copy.",
};

export class DraftConflict extends Schema.TaggedError<DraftConflict>()("DraftConflict", {
  reason: Schema.Literals(["changed", "missing", "unavailable", "unconfirmed"]),
}) {
  readonly remote?: RemoteDraft;

  static changed(remote: RemoteDraft) {
    return Object.assign(new DraftConflict({ reason: "changed" }), { remote });
  }

  override get message() {
    return conflictMessage[this.reason];
  }
}

export const isDraftConflict = Schema.is(DraftConflict);

export function createPersonalDraft(request: ComposeRequest) {
  const login = titlecatSessionId();
  const signal = mailboxSignal();
  const current = () => login !== null && login === titlecatSessionId() && !signal.aborted;
  const check = () => {
    if (!current())
      throw new Error("The mailbox changed. Reopen this draft in the original account.");
  };
  const initial = fieldsFor(request);
  let source = request;
  let saved: { fields: PersonalFields; draft: SavedDraft } | undefined;
  let previous: Promise<unknown> = Promise.resolve();
  let blocked: DraftConflict | undefined;
  let discarded = false;

  // Gmail retires attachment IDs as soon as another editor replaces the underlying message.
  const resolved = new WeakMap<ComposeAttachment, Promise<Uint8Array>>();
  const loadAttachment = async (item: ComposeAttachment) => {
    check();
    const { file, filename, size } = item;
    let { source } = item;
    if (
      source?.attachmentId &&
      !source.data &&
      saved &&
      source.messageId !== saved.draft.message.id &&
      saved.fields.attachments.includes(item)
    ) {
      // Gmail replaces the attachment handles along with the draft revision.
      const { draft, fields } = saved;
      const refreshed = await getDraft(draft.id, "full", signal);
      check();
      if (!refreshed || refreshed.message.id !== draft.message.id) throw await changed();
      const matches = (entry: ComposeAttachment) =>
        entry.filename === filename && entry.contentId === item.contentId && entry.size === size;
      const occurrence = fields.attachments.filter(matches).indexOf(item);
      source = remoteAttachments(parseMessage(refreshed.message), true).filter(matches)[occurrence]
        ?.source;
    }
    let bytes: Uint8Array;
    if (file) bytes = new Uint8Array(await file.arrayBuffer());
    else if (source?.data !== undefined) bytes = base64UrlToBytes(source.data);
    else if (source?.attachmentId) {
      bytes = base64UrlToBytes(await getAttachment(source.messageId, source.attachmentId, signal));
    } else throw new Error(`Could not load ${filename}. Remove or reattach it to continue.`);
    check();
    if (size && bytes.length !== size) throw new Error(`Could not load ${filename}. Try again.`);
    return bytes;
  };
  const readAttachment = (attachment: ComposeAttachment) => {
    const existing = resolved.get(attachment);
    if (existing) return existing;
    const pending = loadAttachment(attachment).catch((cause: unknown) => {
      resolved.delete(attachment);
      throw cause;
    });
    resolved.set(attachment, pending);
    return pending;
  };

  const identify = async () => {
    if (saved || !source.draftMessageId) return;
    const draft = source.gmailDraftId
      ? await getDraft(source.gmailDraftId, "minimal", signal)
      : await findDraftByMessage(source.draftMessageId, signal);
    check();
    if (!draft || (source.seed.threadId && draft.message.threadId !== source.seed.threadId))
      throw new DraftConflict({ reason: "missing" });
    if (draft.message.id !== source.draftMessageId) throw await changed(draft.id);
    saved = { fields: initial, draft };
  };

  const forget = () => {
    if (!current() || !source.myEmail || !saved) return;
    const revision = saved.draft.message.id;
    removeDraftFromCache(source.myEmail, revision);
    if (source.draftMessageId && source.draftMessageId !== revision)
      removeDraftFromCache(source.myEmail, source.draftMessageId);
  };

  const loadBody = async (message: ParsedMessage) => {
    if (!message.content.pendingBodies.length) return message;
    const { pendingBodies, pendingPayload } = message.content;
    if (!pendingPayload) throw new Error("Gmail couldn’t load the whole draft.");
    const bodies = await mapLimit(pendingBodies, 2, async (part) => {
      check();
      const data = await getAttachment(message.id, part.attachmentId, signal);
      if (
        (!data && part.size !== 0) ||
        (part.size !== undefined && base64UrlToBytes(data).length !== part.size)
      )
        throw new Error("Gmail returned an incomplete draft.");
      return [part.attachmentId, data] as const;
    });
    check();
    const content = extractMessageContent(pendingPayload, new Map(bodies));
    if (content.pendingBodies.length) throw new Error("Gmail couldn’t load the whole draft.");
    return { ...message, content };
  };

  const changed = async (id = saved?.draft.id ?? source.gmailDraftId) => {
    if (!id) return new DraftConflict({ reason: "missing" });
    try {
      const draft = await getDraft(id, "full", signal);
      if (!draft) return new DraftConflict({ reason: "missing" });
      const next = openDraft(
        await loadBody(parseMessage(draft.message)),
        request.myEmail ?? "",
        source.placement === "inline",
        source.replyQuote,
      );
      return DraftConflict.changed({ draft, request: next });
    } catch {
      return new DraftConflict({ reason: "unavailable" });
    }
  };

  // Include discard in the same queue as autosaves, including a create whose ID is still unknown.
  const enqueue = <T>(run: () => Promise<T>) => {
    const result = previous.then(async () => {
      check();
      if (discarded) throw new Error("This draft has been discarded.");
      if (blocked) throw blocked;
      try {
        return await run();
      } catch (cause) {
        check();
        if (isDraftConflict(cause)) blocked = cause;
        if (titlecatErrorCode(cause) === "draft_changed") blocked = await changed();
        throw blocked ?? cause;
      }
    });
    previous = result.catch(() => undefined);
    return result;
  };

  const persist = async (fields: PersonalFields) => {
    await identify();
    if (source.pendingBody) throw new Error("Wait for the entire draft to load before sending.");
    if (saved?.fields === fields) return saved.draft;
    const problem = recipientError(fields, { allowEmpty: true });
    if (problem) throw new Error(problem);
    const { from, to, cc, bcc, subject, text, html, attachments } = fields;
    const base = source.draftMessageId ? saved?.fields : undefined;
    // Edits are applied to the reviewed raw MIME. Only new files cross the wire.
    const added = base
      ? attachments.filter((item) => !base.attachments.includes(item))
      : attachments;
    if (added.reduce((total, item) => total + item.size, 0) > MAX_ATTACHMENT_BYTES)
      throw new Error("Attachments must total 12 MB or less.");
    const files = await mapLimit(added, 3, async (attachment) => ({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      contentId: attachment.contentId,
      bytes: await readAttachment(attachment),
    }));
    check();
    const raw = encodeRawMessage(
      buildMimeMessage(
        {
          from,
          to: parseAddressList(to),
          cc: parseAddressList(cc),
          bcc: parseAddressList(bcc),
          subject,
          text,
          html,
          inReplyTo: source.seed.inReplyTo,
          references: source.seed.references,
          attachments: files,
        },
        `panther-${randomUUID()}`,
      ),
    );
    if (raw.length > MAX_RAW_BYTES)
      throw new Error("This message is too large to save. Shorten it or remove an attachment.");

    const prior = saved?.draft;
    const threadId = prior?.message.threadId ?? source.seed.threadId;
    const write = prior
      ? updateDraft(
          prior.id,
          prior.message.id,
          raw,
          threadId,
          signal,
          base ? draftChanges(base, fields) : undefined,
        )
      : createDraft(raw, threadId, signal);
    const draft = await write.catch((cause: unknown) => {
      const status = titlecatErrorStatus(cause);
      // A missing response can mean Gmail already replaced or created this draft.
      if (status === null || status === 408 || status >= 500)
        throw new DraftConflict({ reason: "unconfirmed" });
      throw cause;
    });
    check();
    if (
      !draft.id ||
      !draft.message?.id ||
      !draft.message.threadId ||
      (prior && draft.id !== prior.id)
    )
      throw new DraftConflict({ reason: "unconfirmed" });
    saved = { fields, draft: { id: draft.id, message: draft.message } };
    return saved.draft;
  };

  return {
    current,
    signal,
    initial,
    readAttachment,
    isClean: (fields: PersonalFields) => fields === (saved?.fields ?? initial),
    refresh: () =>
      enqueue(async () => {
        if (!saved) await identify();
        else {
          const latest = await getDraft(saved.draft.id, "minimal", signal);
          if (!latest) throw new DraftConflict({ reason: "missing" });
          if (latest.message.id !== saved.draft.message.id) throw await changed();
        }
        if (!source.pendingBody || !saved) return;
        const { message, quote } = source.pendingBody;
        const loaded = await loadBody(message);
        return {
          draft: saved.draft,
          request: openDraft(loaded, source.myEmail ?? "", source.placement === "inline", quote),
        };
      }),
    adopt: (remote: RemoteDraft) => {
      check();
      source = remote.request;
      saved = { fields: fieldsFor(source), draft: remote.draft };
      blocked = undefined;
      return saved.fields;
    },
    retryRead: async () => {
      check();
      blocked = await changed();
      return blocked;
    },
    save: (fields: PersonalFields) => enqueue(() => persist(fields)),
    saveCopy: (fields: PersonalFields) => {
      check();
      blocked = undefined;
      saved = undefined;
      const { draftMessageId: _, gmailDraftId: _id, ...copy } = source;
      // A discarded standalone draft can also have lost its entire Gmail thread.
      const { threadId: _previousThread, ...standalone } = source.seed;
      source = source.placement === "inline" ? copy : { ...copy, seed: standalone };
      return enqueue(() => persist(fields));
    },
    send: (draft: SavedDraft, fields: PersonalFields, beforeSend: () => boolean) =>
      enqueue(async () => {
        const { from, to, cc, bcc } = fields;
        if (from && from.toLowerCase() !== request.myEmail?.toLowerCase()) {
          await validateGmailSender(from, signal);
          check();
          const stored = await getDraft(draft.id, "metadata", signal);
          if (!stored || stored.message.id !== draft.message.id) throw await changed();
          if (parseMessage(stored.message).from?.email.toLowerCase() !== from.toLowerCase())
            throw new Error("Gmail saved a different sending address. Choose the sender again.");
        }
        check();
        if (beforeSend()) {
          await sendDraft(draft.id, draft.message, { to, cc, bcc }, signal);
          forget();
        }
      }),
    discard: () =>
      enqueue(async () => {
        await identify();
        check();
        if (saved) {
          try {
            await discardDraft(saved.draft, signal);
          } catch (cause) {
            check();
            if (titlecatErrorCode(cause) === "draft_changed") throw cause;
            // A lost response can mean Gmail already discarded the draft. Never repeat the write.
            const latest = await getDraft(saved.draft.id, "minimal", signal).catch(() => {
              throw new DraftConflict({ reason: "unavailable" });
            });
            if (latest) {
              if (latest.message.id !== saved.draft.message.id) throw await changed();
              throw cause;
            }
          }
        }
        discarded = true;
        forget();
      }),
  };
}
