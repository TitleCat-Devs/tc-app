import * as Schema from "effect/Schema";

import { mapLimit } from "../mapLimit";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { workspaceRequest } from "../titlecat/workspaceApi";
import type { UnreadCount } from "./mailModel";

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

export function getProfile(signal?: AbortSignal) {
  return gmail("/profile", Profile, { signal });
}

const LabelList = Schema.Struct({ labels: Schema.optionalKey(Schema.Array(GmailLabel)) });

export async function listLabels(signal?: AbortSignal) {
  const result = await gmail("/labels", LabelList, { signal });
  return result.labels ?? [];
}

const UNREAD_PAGE_SIZE = 100;

/** Unread threads under `labelId`, counted from one page of IDs instead of Gmail's estimate. */
export async function countUnreadThreads(
  labelId: string,
  signal?: AbortSignal,
): Promise<UnreadCount> {
  const page = await gmail("/threads", ThreadPage, {
    signal,
    query: {
      maxResults: UNREAD_PAGE_SIZE,
      labelIds: [labelId],
      q: "is:unread",
      fields: "threads/id,nextPageToken",
      ...(labelId === "SPAM" ? { includeSpamTrash: true } : {}),
    },
  });
  return { count: page.threads?.length ?? 0, more: page.nextPageToken !== undefined };
}

interface ThreadListQuery {
  readonly labelIds?: readonly string[];
  readonly q?: string;
  readonly pageToken?: string;
  readonly includeSpamTrash?: boolean;
}

export function listThreads(query: ThreadListQuery, signal?: AbortSignal) {
  return gmail("/threads", ThreadPage, {
    signal,
    query: {
      maxResults: 25,
      ...(query.labelIds && query.labelIds.length > 0 ? { labelIds: query.labelIds } : {}),
      ...(query.q ? { q: query.q } : {}),
      ...(query.pageToken ? { pageToken: query.pageToken } : {}),
      ...(query.includeSpamTrash ? { includeSpamTrash: true } : {}),
    },
  });
}

export function getThreadMetadata(threadId: string, signal?: AbortSignal) {
  return gmail(`/threads/${id(threadId)}`, GmailThread, {
    signal,
    query: {
      format: "metadata",
      metadataHeaders: ["From", "To", "Subject", "Date", "Message-ID", "References"],
      fields:
        "id,historyId,messages(id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers))",
    },
  });
}

export async function getThread(threadId: string, signal?: AbortSignal): Promise<GmailThread> {
  try {
    return await gmail(`/threads/${id(threadId)}`, GmailThread, {
      signal,
      query: { format: "full" },
    });
  } catch (error) {
    // The admin proxy caps responses at 2 MB; long threads with inline images exceed it.
    if (signal?.aborted || titlecatErrorCode(error) !== "too_large") throw error;
    const minimal = await gmail(`/threads/${id(threadId)}`, GmailThread, {
      signal,
      query: { format: "minimal" },
    });
    const messages = await mapLimit(minimal.messages ?? [], 4, (message) =>
      gmail(`/messages/${id(message.id)}`, GmailMessage, { signal, query: { format: "full" } }),
    );
    return { ...minimal, messages };
  }
}

export function modifyThread(
  threadId: string,
  change: { readonly addLabelIds?: readonly string[]; readonly removeLabelIds?: readonly string[] },
) {
  return gmail(`/threads/${id(threadId)}/modify`, GmailThread, { method: "POST", body: change });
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
    { signal },
  );
  return result.data ?? "";
}

export function createDraft(raw: string, threadId: string | undefined, signal: AbortSignal) {
  return gmail("/drafts", GmailDraft, {
    signal,
    method: "POST",
    body: { message: { raw, ...(threadId ? { threadId } : {}) } },
  });
}

export function updateDraft(
  draftId: string,
  expectedRevision: string,
  raw: string,
  threadId: string | undefined,
  signal: AbortSignal,
) {
  return gmail(`/drafts/${id(draftId)}/edit`, GmailDraft, {
    signal,
    method: "PUT",
    body: { expectedRevision, message: { raw, ...(threadId ? { threadId } : {}) } },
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

/** Draft IDs keyed by the ID of the message each draft currently holds. */
export async function listDraftIdsByMessage(signal?: AbortSignal) {
  const byMessage = new Map<string, string>();
  let pageToken: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await gmail("/drafts", DraftPage, {
      signal,
      query: { maxResults: 500, ...(pageToken ? { pageToken } : {}) },
    });
    for (const draft of page.drafts ?? []) {
      if (draft.message) byMessage.set(draft.message.id, draft.id);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return byMessage;
}
