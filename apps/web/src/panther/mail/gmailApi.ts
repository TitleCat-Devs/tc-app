import * as Schema from "effect/Schema";

import { mapLimit } from "../mapLimit";
import {
  decodeTitlecatResponse,
  requestTitlecat,
  titlecatErrorCode,
  titlecatProviderStatus,
} from "../titlecat/titlecatAdmin";
import { workspaceRequest } from "../titlecat/workspaceApi";
import type { UnreadCount } from "./mailModel";
import { measureMailAttempt } from "./mailUsage";

const optionalString = Schema.optionalKey(Schema.String);

const GmailHeader = Schema.Struct({ name: Schema.String, value: Schema.String });

export interface GmailMessagePart {
  readonly partId?: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: ReadonlyArray<typeof GmailHeader.Type>;
  readonly body?: {
    readonly attachmentId?: string;
    readonly size?: number;
    readonly data?: string;
  };
  readonly parts?: ReadonlyArray<GmailMessagePart>;
}

const GmailMessagePart: Schema.Codec<GmailMessagePart> = Schema.Struct({
  partId: optionalString,
  mimeType: optionalString,
  filename: optionalString,
  headers: Schema.optionalKey(Schema.Array(GmailHeader)),
  body: Schema.optionalKey(
    Schema.Struct({
      attachmentId: optionalString,
      size: Schema.optionalKey(Schema.Number),
      data: optionalString,
    }),
  ),
  parts: Schema.optionalKey(Schema.Array(Schema.suspend(() => GmailMessagePart))),
});

const GmailMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  snippet: optionalString,
  historyId: optionalString,
  internalDate: optionalString,
  payload: Schema.optionalKey(GmailMessagePart),
});
export type GmailMessage = typeof GmailMessage.Type;

const GmailThread = Schema.Struct({
  id: Schema.String,
  historyId: optionalString,
  snippet: optionalString,
  messages: Schema.optionalKey(Schema.Array(GmailMessage)),
});
export type GmailThread = typeof GmailThread.Type;

const GmailLabel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.optionalKey(Schema.Literals(["system", "user"])),
  labelListVisibility: Schema.optionalKey(
    Schema.Literals(["labelShow", "labelShowIfUnread", "labelHide"]),
  ),
});
export type GmailLabel = typeof GmailLabel.Type;

const GmailDraft = Schema.Struct({ id: Schema.String, message: Schema.optionalKey(GmailMessage) });
export type GmailDraft = typeof GmailDraft.Type;
export type SavedDraft = { readonly id: string; readonly message: GmailMessage };

const ThreadPage = Schema.Struct({
  threads: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, historyId: optionalString })),
  ),
  nextPageToken: optionalString,
});

const ME = "/gmail/v1/users/me";

function gmail<A>(
  path: string,
  schema: Schema.Codec<A>,
  options: {
    readonly method?: "GET" | "POST" | "PUT";
    readonly query?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
    readonly body?: unknown;
    readonly signal?: AbortSignal | undefined;
    readonly priority?: "background" | "interactive";
  } = {},
) {
  const { signal, ...rest } = options;
  return workspaceRequest(
    {
      service: "gmail",
      path: `${ME}${path}`,
      ...rest,
      ...(signal === undefined ? {} : { signal }),
    },
    schema,
  );
}

const id = encodeURIComponent;

const Profile = Schema.Struct({ emailAddress: Schema.String, historyId: Schema.String });

const MailCacheProfile = Schema.Struct({
  emailAddress: Schema.String,
  grantId: Schema.String,
  cacheKey: Schema.String,
});
export type MailCacheProfile = typeof MailCacheProfile.Type;
const MailChanges = Schema.Struct({
  emailAddress: Schema.String,
  grantId: Schema.String,
  cursor: Schema.String,
  more: Schema.Boolean,
  reset: Schema.Boolean,
  threads: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      historyId: Schema.String,
      messages: Schema.Array(GmailMessage),
      complete: Schema.Boolean,
    }),
  ),
  removed: Schema.Array(Schema.String),
});
export type MailChanges = typeof MailChanges.Type;

export async function mailCacheProfile(signal: AbortSignal) {
  const page = await requestTitlecat("/api/mail/sync", {
    query: { profile: "1" },
    signal,
    priority: "interactive",
  });
  return decodeTitlecatResponse(MailCacheProfile, page, "Gmail cache access");
}

export async function mailChanges(cursor: string | undefined, signal: AbortSignal) {
  const page = await requestTitlecat("/api/mail/sync", {
    query: cursor ? { cursor } : {},
    signal,
    measure: (queueWaitMs) => measureMailAttempt("sync.page", queueWaitMs),
  });
  const result = decodeTitlecatResponse(MailChanges, page, "Gmail changes");
  if (!result.cursor || (result.more && result.cursor === cursor)) throw incompleteThread();
  for (const thread of result.threads) {
    if (threadMessages(thread, thread.id).some((message) => message.labelIds?.includes("DRAFT")))
      throw incompleteThread();
  }
  return result;
}

export function getProfile(signal?: AbortSignal, priority?: "background" | "interactive") {
  return gmail("/profile", Profile, { signal, ...(priority ? { priority } : {}) });
}

const LabelList = Schema.Struct({ labels: Schema.optionalKey(Schema.Array(GmailLabel)) });

export async function listLabels(signal?: AbortSignal, priority?: "background" | "interactive") {
  const result = await gmail("/labels", LabelList, { signal, ...(priority ? { priority } : {}) });
  return result.labels ?? [];
}

const LabelCount = Schema.Struct({ id: Schema.String, threadsUnread: Schema.Number });

export async function countUnreadThreads(
  labelId: string,
  signal?: AbortSignal,
  priority?: "background" | "interactive",
): Promise<UnreadCount> {
  const result = await gmail(`/labels/${id(labelId)}`, LabelCount, {
    signal,
    ...(priority ? { priority } : {}),
    query: { fields: "id,threadsUnread" },
  });
  if (
    result.id !== labelId ||
    !Number.isSafeInteger(result.threadsUnread) ||
    result.threadsUnread < 0
  )
    throw incompleteThread();
  return { count: result.threadsUnread, more: false };
}

const HistoryMessage = Schema.Struct({ id: Schema.String, threadId: Schema.String });
const Membership = Schema.optionalKey(Schema.Array(Schema.Struct({ message: HistoryMessage })));
const LabelsChanged = Schema.optionalKey(
  Schema.Array(
    Schema.Struct({
      message: HistoryMessage,
      labelIds: Schema.Array(Schema.String),
    }),
  ),
);
const HistoryPage = Schema.Struct({
  historyId: Schema.String,
  nextPageToken: optionalString,
  history: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        messagesAdded: Membership,
        messagesDeleted: Membership,
        labelsAdded: LabelsChanged,
        labelsRemoved: LabelsChanged,
      }),
    ),
  ),
});

export function getMailHistory(
  startHistoryId: string,
  pageToken: string | undefined,
  signal: AbortSignal,
  priority?: "background" | "interactive",
) {
  return gmail("/history", HistoryPage, {
    signal,
    ...(priority ? { priority } : {}),
    query: {
      startHistoryId,
      maxResults: 500,
      fields:
        "historyId,nextPageToken,history(id,messagesAdded(message(id,threadId)),messagesDeleted(message(id,threadId)),labelsAdded(message(id,threadId),labelIds),labelsRemoved(message(id,threadId),labelIds))",
      ...(pageToken ? { pageToken } : {}),
    },
  });
}

interface ThreadListQuery {
  readonly maxResults?: number;
  readonly labelIds?: readonly string[];
  readonly q?: string;
  readonly pageToken?: string;
  readonly includeSpamTrash?: boolean;
}

export function listThreads(
  query: ThreadListQuery,
  signal?: AbortSignal,
  priority?: "background" | "interactive",
) {
  return gmail("/threads", ThreadPage, {
    signal,
    ...(priority ? { priority } : {}),
    query: {
      maxResults: query.maxResults ?? 25,
      fields: "threads(id,historyId),nextPageToken",
      ...(query.labelIds && query.labelIds.length > 0 ? { labelIds: query.labelIds } : {}),
      ...(query.q ? { q: query.q } : {}),
      ...(query.pageToken ? { pageToken: query.pageToken } : {}),
      ...(query.includeSpamTrash ? { includeSpamTrash: true } : {}),
    },
  });
}

export function getThreadMetadata(
  threadId: string,
  signal?: AbortSignal,
  priority?: "background" | "interactive",
) {
  return gmail(`/threads/${id(threadId)}`, GmailThread, {
    signal,
    ...(priority ? { priority } : {}),
    query: {
      format: "metadata",
      metadataHeaders: ["From", "To", "Subject", "Date", "Message-ID", "References"],
      fields:
        "id,historyId,messages(id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers))",
    },
  });
}

export type ThreadProgress = (loaded: number, total: number) => void;

// Match the workspace proxy's six request slots, including on an oversized thread.
const MESSAGE_READS = 6;

function completeData(data: string, size: number | undefined) {
  if (size === undefined) return true;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor(((data.length - padding) * 3) / 4) === size;
}

function completePart(part: GmailMessagePart): boolean {
  const type = part.mimeType?.toLowerCase() ?? "text/plain";
  if (type.startsWith("multipart/") && !part.parts?.length) return false;
  if (part.parts?.length) return part.parts.every(completePart);
  const body = part.body;
  // A small inline file stripped from the encrypted copy may not have a separate Gmail
  // attachment ID. Only a fresh message read can recover it.
  if (!body?.data) return !!body?.attachmentId || body?.size === 0;
  return (type !== "text/plain" && type !== "text/html") || completeData(body.data, body.size);
}

function incompleteThread() {
  return new Error("Gmail couldn’t load the whole conversation. Refresh mail and try again.");
}

function threadMessages(thread: GmailThread, threadId: string) {
  const { messages } = thread;
  if (
    thread.id !== threadId ||
    !messages?.length ||
    messages.some((message) => !message.id || message.threadId !== threadId) ||
    new Set(messages.map((message) => message.id)).size !== messages.length
  )
    throw incompleteThread();
  return messages;
}

async function fullThread(threadId: string, signal: AbortSignal, speculative: boolean) {
  try {
    const thread = await gmail(`/threads/${id(threadId)}`, GmailThread, {
      signal,
      priority: speculative ? "background" : "interactive",
      query: { format: "full" },
    });
    signal.throwIfAborted();
    threadMessages(thread, threadId);
    return thread;
  } catch (error) {
    // Very large conversations with inline images can exceed the response budget.
    if (signal?.aborted || titlecatErrorCode(error) !== "too_large") throw error;
    return undefined;
  }
}

export function hasCompleteBodies(thread: GmailThread) {
  return thread.messages?.every(({ payload }) => !!payload && completePart(payload));
}

export async function getThread(
  threadId: string,
  signal: AbortSignal,
  previous?: GmailThread,
  onProgress?: ThreadProgress,
  speculative?: () => boolean,
): Promise<GmailThread> {
  const cached = previous?.id === threadId ? previous : undefined;
  const initial = cached ?? (await fullThread(threadId, signal, !!speculative?.()));
  if (!cached) {
    if (initial && hasCompleteBodies(initial)) return initial;
    // Leave oversized threads and per-message repairs to an actual reader.
    if (speculative?.()) throw incompleteThread();
  }

  // A reply may have arrived since the list loaded. Verify membership and revisions in Gmail.
  const known = new Map(initial?.messages?.map((message) => [message.id, message]));
  let version = initial?.historyId;
  for (let pass = 0; ; pass++) {
    signal.throwIfAborted();
    const index = await gmail(`/threads/${id(threadId)}`, GmailThread, {
      signal,
      priority: speculative?.() ? "background" : "interactive",
      query: {
        format: "metadata",
        fields: "id,historyId,messages(id,threadId,historyId,labelIds)",
      },
    });
    signal.throwIfAborted();
    const rows = threadMessages(index, threadId);
    const sameVersion = !!version && version === index.historyId;
    const missing = rows.filter((row) => {
      const message = known.get(row.id);
      if (!message?.payload || message.threadId !== threadId || !completePart(message.payload))
        return true;
      if (!!row.labelIds?.includes("DRAFT") !== !!message.labelIds?.includes("DRAFT")) return true;
      if (row.historyId) return row.historyId !== message.historyId;
      return !sameVersion;
    });
    if (!missing.length) {
      const messages = rows.map((row) => {
        const message = known.get(row.id)!;
        const labels = row.labelIds ?? [];
        return labels.length === (message.labelIds?.length ?? 0) &&
          labels.every((label) => message.labelIds?.includes(label))
          ? message
          : { ...message, labelIds: labels };
      });
      if (
        sameVersion &&
        cached?.historyId === index.historyId &&
        cached?.messages?.length === rows.length &&
        messages.every((message, i) => message === cached.messages?.[i])
      )
        return cached;
      return { ...index, messages };
    }

    // Recheck after a multi-request read and catch up once if Gmail changed underneath it.
    if (pass === 2 || speculative?.()) throw incompleteThread();
    if (pass === 0 && cached && missing.length > MESSAGE_READS) {
      const full = await fullThread(threadId, signal, false);
      if (full && hasCompleteBodies(full)) return full;
    }
    let loaded = rows.length - missing.length;
    onProgress?.(loaded, rows.length);
    await mapLimit(missing, MESSAGE_READS, async (row) => {
      signal.throwIfAborted();
      const message = await gmail(`/messages/${id(row.id)}`, GmailMessage, {
        signal,
        priority: "interactive",
        query: { format: "full" },
      });
      signal.throwIfAborted();
      if (
        message.id !== row.id ||
        message.threadId !== threadId ||
        !message.payload ||
        !completePart(message.payload)
      )
        throw incompleteThread();
      known.set(message.id, message);
      loaded++;
      onProgress?.(loaded, rows.length);
    });
    version = index.historyId;
  }
}

export function modifyThread(
  threadId: string,
  change: { readonly addLabelIds?: readonly string[]; readonly removeLabelIds?: readonly string[] },
  signal: AbortSignal,
) {
  return gmail(`/threads/${id(threadId)}/modify`, GmailThread, {
    method: "POST",
    body: change,
    query: { fields: "id" },
    signal,
  });
}

export function trashThread(threadId: string) {
  return gmail(`/threads/${id(threadId)}/trash`, GmailThread, { method: "POST" });
}

export function untrashThread(threadId: string) {
  return gmail(`/threads/${id(threadId)}/untrash`, GmailThread, { method: "POST" });
}

const Attachment = Schema.Struct({ data: optionalString, size: Schema.optionalKey(Schema.Number) });

export async function getAttachment(messageId: string, attachmentId: string, signal?: AbortSignal) {
  const result = await gmail(
    `/messages/${id(messageId)}/attachments/${id(attachmentId)}`,
    Attachment,
    { signal, priority: "interactive" },
  );
  const data = result.data ?? "";
  if (!completeData(data, result.size)) throw new Error("Gmail returned an incomplete attachment.");
  return data;
}

export function createDraft(raw: string, threadId: string | undefined, signal: AbortSignal) {
  return gmail("/drafts", GmailDraft, {
    signal,
    method: "POST",
    body: { message: { raw, ...(threadId ? { threadId } : {}) } },
  });
}

export interface DraftChanges {
  readonly body: boolean;
  readonly headers: readonly ("from" | "to" | "cc" | "bcc" | "subject")[];
  readonly remove: readonly {
    readonly name: string;
    readonly cid: string;
    readonly index: number;
  }[];
}

export function updateDraft(
  draftId: string,
  expectedRevision: string,
  raw: string,
  threadId: string | undefined,
  signal: AbortSignal,
  changes?: DraftChanges,
) {
  return gmail(`/drafts/${id(draftId)}/edit`, GmailDraft, {
    signal,
    method: "PUT",
    body: {
      expectedRevision,
      message: { raw, ...(threadId ? { threadId } : {}) },
      ...(changes ? { changes } : {}),
    },
  });
}

/** Gmail normalizes the saved MIME. The bridge checks this revision and reads it back before sending. */
export function sendDraft(
  draftId: string,
  message: GmailMessage,
  expectedRecipients: { readonly to: string; readonly cc: string; readonly bcc: string },
  signal: AbortSignal,
) {
  return gmail("/drafts/send", GmailMessage, {
    signal,
    method: "POST",
    body: {
      id: draftId,
      expectedRevision: message.id,
      expectedThreadId: message.threadId,
      expectedRecipients,
    },
  });
}

const DraftPage = Schema.Struct({
  drafts: Schema.optionalKey(Schema.Array(GmailDraft)),
  nextPageToken: optionalString,
});

/** Match the exact revision the user opened, never a sibling draft in the same conversation. */
export async function findDraftByMessage(revision: string, signal: AbortSignal) {
  let pageToken: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await gmail("/drafts", DraftPage, {
      signal,
      query: {
        maxResults: 500,
        fields: "drafts(id,message(id,threadId)),nextPageToken",
        ...(pageToken ? { pageToken } : {}),
      },
    });
    for (const draft of page.drafts ?? []) {
      if (draft.id && draft.message?.id === revision)
        return { id: draft.id, message: draft.message };
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return null;
}

export async function getDraft(
  draftId: string,
  format: "minimal" | "metadata" | "full",
  signal: AbortSignal,
): Promise<SavedDraft | null> {
  const draft = await gmail(`/drafts/${id(draftId)}`, GmailDraft, {
    signal,
    query: { format },
  }).catch((cause: unknown) => {
    if (titlecatErrorCode(cause) === "provider_error" && titlecatProviderStatus(cause) === 404)
      return null;
    throw cause;
  });
  if (!draft) return null;
  const { message } = draft;
  if (
    draft.id !== draftId ||
    !message?.id ||
    !message.threadId ||
    (format === "full" && (!message.payload || !completePart(message.payload)))
  )
    throw new Error("Gmail couldn’t load the whole draft. Try again.");
  return { id: draft.id, message };
}

const DiscardResult = Schema.Struct({
  id: Schema.String,
  discarded: Schema.Boolean,
  missing: Schema.optionalKey(Schema.Boolean),
});

export async function discardDraft(draft: SavedDraft, signal: AbortSignal) {
  const result = await gmail(`/drafts/${id(draft.id)}/discard`, DiscardResult, {
    method: "POST",
    body: { expectedRevision: draft.message.id, approved: true },
    signal,
  });
  if (result.id !== draft.id || (!result.discarded && !result.missing))
    throw new Error("Gmail couldn’t confirm the discard. Check Drafts.");
}
