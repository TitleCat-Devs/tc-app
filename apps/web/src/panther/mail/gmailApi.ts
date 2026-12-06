import { workspaceRequest } from "../titlecat/workspaceApi";
import type { UnreadCount } from "./mailModel";

export interface GmailHeader {
  readonly name: string;
  readonly value: string;
}

export interface GmailMessagePart {
  readonly partId?: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: readonly GmailHeader[];
  readonly body?: {
    readonly attachmentId?: string;
    readonly size?: number;
    readonly data?: string;
  };
  readonly parts?: readonly GmailMessagePart[];
}

export interface GmailMessage {
  readonly id: string;
  readonly threadId: string;
  readonly labelIds?: readonly string[];
  readonly snippet?: string;
  readonly historyId?: string;
  readonly internalDate?: string;
  readonly payload?: GmailMessagePart;
}

export interface GmailThread {
  readonly id: string;
  readonly historyId?: string;
  readonly snippet?: string;
  readonly messages?: readonly GmailMessage[];
}

export interface GmailLabel {
  readonly id: string;
  readonly name: string;
  readonly type?: "system" | "user";
  readonly labelListVisibility?: "labelShow" | "labelShowIfUnread" | "labelHide";
  readonly threadsTotal?: number;
  readonly threadsUnread?: number;
  readonly messagesTotal?: number;
  readonly messagesUnread?: number;
  readonly color?: { readonly textColor?: string; readonly backgroundColor?: string };
}

export interface GmailDraft {
  readonly id: string;
  readonly message?: GmailMessage;
}

const ME = "/gmail/v1/users/me";

function gmail<A>(
  path: string,
  options: {
    readonly method?: "GET" | "POST" | "PUT";
    readonly query?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
    readonly body?: unknown;
    readonly signal?: AbortSignal | undefined;
  } = {},
) {
  const { signal, ...rest } = options;
  return workspaceRequest<A>({
    service: "gmail",
    path: `${ME}${path}`,
    ...rest,
    ...(signal === undefined ? {} : { signal }),
  });
}

const id = encodeURIComponent;

export function getProfile(signal?: AbortSignal) {
  return gmail<{ readonly emailAddress: string; readonly historyId: string }>("/profile", {
    signal,
  });
}

export async function listLabels(signal?: AbortSignal) {
  const result = await gmail<{ readonly labels?: readonly GmailLabel[] }>("/labels", { signal });
  return result.labels ?? [];
}

const UNREAD_PAGE_SIZE = 100;

/** Unread threads under `labelId`, counted from one page of IDs instead of Gmail's estimate. */
export async function countUnreadThreads(
  labelId: string,
  signal?: AbortSignal,
): Promise<UnreadCount> {
  const page = await gmail<{
    readonly threads?: ReadonlyArray<{ readonly id: string }>;
    readonly nextPageToken?: string;
  }>("/threads", {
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

export interface ThreadListQuery {
  readonly labelIds?: readonly string[];
  readonly q?: string;
  readonly pageToken?: string;
  readonly includeSpamTrash?: boolean;
}

export function listThreads(query: ThreadListQuery, signal?: AbortSignal) {
  return gmail<{
    readonly threads?: ReadonlyArray<{ readonly id: string; readonly historyId?: string }>;
    readonly nextPageToken?: string;
  }>("/threads", {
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
  return gmail<GmailThread>(`/threads/${id(threadId)}`, {
    signal,
    query: {
      format: "metadata",
      metadataHeaders: ["From", "To", "Subject", "Date"],
      fields:
        "id,historyId,messages(id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers))",
    },
  });
}

export async function getThread(threadId: string, signal?: AbortSignal): Promise<GmailThread> {
  try {
    return await gmail<GmailThread>(`/threads/${id(threadId)}`, {
      signal,
      query: { format: "full" },
    });
  } catch (error) {
    // The admin proxy caps responses at 2 MB; long threads with inline images exceed it.
    if (signal?.aborted || !(error instanceof Error) || !/too large/i.test(error.message)) {
      throw error;
    }
    const minimal = await gmail<GmailThread>(`/threads/${id(threadId)}`, {
      signal,
      query: { format: "minimal" },
    });
    const messages = await mapLimit(minimal.messages ?? [], 4, (message) =>
      gmail<GmailMessage>(`/messages/${id(message.id)}`, { signal, query: { format: "full" } }),
    );
    return { ...minimal, messages };
  }
}

export function modifyThread(
  threadId: string,
  change: { readonly addLabelIds?: readonly string[]; readonly removeLabelIds?: readonly string[] },
) {
  return gmail<GmailThread>(`/threads/${id(threadId)}/modify`, { method: "POST", body: change });
}

export function trashThread(threadId: string) {
  return gmail<GmailThread>(`/threads/${id(threadId)}/trash`, { method: "POST" });
}

export function untrashThread(threadId: string) {
  return gmail<GmailThread>(`/threads/${id(threadId)}/untrash`, { method: "POST" });
}

export async function getAttachment(messageId: string, attachmentId: string, signal?: AbortSignal) {
  const result = await gmail<{ readonly data?: string; readonly size?: number }>(
    `/messages/${id(messageId)}/attachments/${id(attachmentId)}`,
    { signal },
  );
  return result.data ?? "";
}

export function createDraft(raw: string, threadId?: string) {
  return gmail<GmailDraft>("/drafts", {
    method: "POST",
    body: { message: { raw, ...(threadId ? { threadId } : {}) } },
  });
}

export function updateDraft(draftId: string, raw: string, threadId?: string) {
  return gmail<GmailDraft>(`/drafts/${id(draftId)}`, {
    method: "PUT",
    body: { id: draftId, message: { raw, ...(threadId ? { threadId } : {}) } },
  });
}

/** The admin server only sends saved drafts, and `raw`/`threadId` must match what was saved. */
export function sendDraft(draftId: string, raw: string, threadId?: string) {
  return gmail<GmailMessage>("/drafts/send", {
    method: "POST",
    body: { id: draftId, message: { raw, ...(threadId ? { threadId } : {}) } },
  });
}

/** Draft IDs keyed by the ID of the message each draft currently holds. */
export async function listDraftIdsByMessage(signal?: AbortSignal) {
  const byMessage = new Map<string, string>();
  let pageToken: string | undefined;
  do {
    const page: { readonly drafts?: readonly GmailDraft[]; readonly nextPageToken?: string } =
      await gmail("/drafts", {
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

export async function mapLimit<A, B>(
  items: readonly A[],
  limit: number,
  run: (item: A) => Promise<B>,
): Promise<B[]> {
  const results: B[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
