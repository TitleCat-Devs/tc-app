import { useSyncExternalStore } from "react";

import { cacheKeys, clearCacheKey, readCache, subscribeCache, writeCache } from "../persistedCache";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import type { GmailLabel, GmailThread } from "./gmailApi";
import { getHeader, type MailAddress, parseAddressList } from "./mime";
import {
  applyLabelChange,
  belongsInView,
  isUnread,
  newerRevision,
  type LabelChange,
  type MailView,
  summarizeThread,
  type ThreadPage,
  type ThreadSummary,
  type UnreadCount,
} from "./mailModel";

/**
 * The signed-in Gmail account's last-known mailbox: folder counts, each view's thread list and
 * recently read threads. Mail, its sidebar nav, Home and the background sync all read and write
 * it. Only verified inbox and sent pages and delivered mail persist in the encrypted store.
 */
interface MailFolders {
  readonly email: string;
  readonly inboxHistoryId?: string;
  readonly labels: ReadonlyMap<string, GmailLabel> | null;
  readonly unread: ReadonlyMap<string, UnreadCount>;
}

const ACCOUNT_KEY = "mail:account";
const FOLDERS_KEY = "mail:folders";

const listPrefix = (email: string) => `mail:list:${email}:`;
const listKey = (email: string, view: MailView) => `${listPrefix(email)}${JSON.stringify(view)}`;
const bodyPrefix = (email: string) => `mail:thread:${email}:`;
const bodyKey = (email: string, threadId: string) => `${bodyPrefix(email)}${threadId}`;

/** Available after the employee’s Google account has been verified for this login. */
export function useMailAccount() {
  const signedIn = useTitlecatSignedIn();
  const account = useSyncExternalStore(subscribeCache, () => readCache<string>(ACCOUNT_KEY));
  return signedIn ? account : undefined;
}

export const readMailAccount = () => readCache<string>(ACCOUNT_KEY);
export const writeMailAccount = (email: string) => writeCache(ACCOUNT_KEY, email);

/** Null while signed out of TitleCat, so the last account's counts never outlive its session. */
export function useMailFolders() {
  const signedIn = useTitlecatSignedIn();
  const current = useSyncExternalStore(subscribeCache, readMailFolders);
  return signedIn ? (current ?? null) : null;
}

export const readMailFolders = () => readCache<MailFolders>(FOLDERS_KEY);

export function updateMailFolders(email: string, update: (current: MailFolders) => MailFolders) {
  if (readMailAccount() !== email) return;
  const folders = readCache<MailFolders>(FOLDERS_KEY);
  writeCache(
    FOLDERS_KEY,
    update(folders?.email === email ? folders : { email, labels: null, unread: new Map() }),
  );
}

export const readThreadList = (email: string, view: MailView) =>
  readCache<ThreadPage>(listKey(email, view));

export function useThreadList(email: string, view: MailView) {
  return useSyncExternalStore(subscribeCache, () => readThreadList(email, view));
}

export function writeThreadList(email: string, page: ThreadPage) {
  if (readMailAccount() === email) writeCache(listKey(email, page.view), page);
}

export function forgetThreads(email: string, ids: ReadonlySet<string>) {
  if (readMailAccount() !== email || !ids.size) return;
  for (const id of ids) clearCacheKey(bodyKey(email, id));
  for (const key of cacheKeys(listPrefix(email))) {
    const page = readCache<ThreadPage>(key);
    if (!page?.threads.some((row) => ids.has(row.id))) continue;
    writeThreadList(email, { ...page, threads: page.threads.filter((row) => !ids.has(row.id)) });
  }
}

export function forgetBody(email: string, threadId: string) {
  clearCacheKey(bodyKey(email, threadId));
}

export const readThreadBody = (email: string, threadId: string) =>
  readCache<GmailThread>(bodyKey(email, threadId));

/** Sample visible headers when a draft opens. Never surface blind copies or unsent addresses. */
export function readRecentMailContacts(email: string | undefined) {
  const contacts: MailAddress[] = [];
  if (!email || readMailAccount() !== email) return contacts;
  for (const key of cacheKeys(bodyPrefix(email))) {
    const messages = readCache<GmailThread>(key)?.messages ?? [];
    for (const message of messages.slice(-5).reverse()) {
      if (message.labelIds?.some((id) => id === "DRAFT" || id === "SPAM" || id === "TRASH"))
        continue;
      for (const name of ["From", "Reply-To", "To", "Cc"]) {
        const addresses = parseAddressList(getHeader(message.payload, name));
        contacts.push(...addresses.slice(0, 200 - contacts.length));
        if (contacts.length === 200) return contacts;
      }
    }
  }
  return contacts;
}

export function useThreadBody(email: string, threadId: string | undefined) {
  return useSyncExternalStore(subscribeCache, () =>
    threadId === undefined ? undefined : readThreadBody(email, threadId),
  );
}

export function writeThreadBody(email: string, thread: GmailThread) {
  if (readMailAccount() !== email) return;
  writeCache(bodyKey(email, thread.id), thread);
}

/** A Gmail draft revision is a message ID. Other drafts and delivered messages can share its thread. */
export function removeDraftFromCache(email: string, revision: string) {
  if (!revision || readMailAccount() !== email) return;
  const changed = new Map<string, ThreadSummary>();
  for (const key of cacheKeys(bodyPrefix(email))) {
    const body = readCache<GmailThread>(key);
    if (
      !body?.messages?.some(
        (message) => message.id === revision && message.labelIds?.includes("DRAFT"),
      )
    )
      continue;
    const messages = body.messages.filter((message) => message.id !== revision);
    if (!messages.length) {
      clearCacheKey(key);
      continue;
    }
    const next = { ...body, messages };
    writeThreadBody(email, next);
    changed.set(body.id, summarizeThread(next, email));
  }
  for (const key of cacheKeys(listPrefix(email))) {
    const page = readCache<ThreadPage>(key);
    if (!page?.threads.some((row) => row.draftMessageId === revision || changed.has(row.id)))
      continue;
    const threads = page.threads.flatMap((row) => {
      const updated = changed.get(row.id);
      if (updated?.historyId && updated.historyId === row.historyId) {
        return belongsInView(page.view, updated.labelIds) ? [updated] : [];
      }
      if (row.draftMessageId !== revision) return [row];
      const labelIds = row.labelIds.filter((id) => id !== "DRAFT");
      if (!row.messageCount || !belongsInView(page.view, labelIds)) return [];
      const { draftMessageId: _, ...rest } = row;
      return [
        {
          ...rest,
          labelIds,
          participants: row.participants.replace(/(?:^|, )Draft$/, "") || "(no sender)",
          lastMessageId: row.lastMessageId === revision ? "" : row.lastMessageId,
        },
      ];
    });
    writeThreadList(email, { ...page, threads });
  }
}

// Label changes Gmail hasn't confirmed yet, reapplied over anything read from Gmail meanwhile.
const pending = new Map<string, LabelChange[]>();

export function clearPendingChanges() {
  pending.clear();
}

export function addPendingChange(threadId: string, change: LabelChange) {
  pending.set(threadId, [...(pending.get(threadId) ?? []), change]);
  return () => {
    const remaining = (pending.get(threadId) ?? []).filter((entry) => entry !== change);
    if (remaining.length > 0) pending.set(threadId, remaining);
    else pending.delete(threadId);
  };
}

export function withPending(summary: ThreadSummary) {
  let labelIds = summary.labelIds;
  for (const change of pending.get(summary.id) ?? []) labelIds = applyLabelChange(labelIds, change);
  return labelIds === summary.labelIds ? summary : { ...summary, labelIds };
}

function patchThreadLabels(thread: GmailThread, change: LabelChange): GmailThread {
  if (!thread.messages) return thread;
  return {
    ...thread,
    messages: thread.messages.map((message) => ({
      ...message,
      labelIds: applyLabelChange(message.labelIds ?? [], change),
    })),
  };
}

export function bodyWithPending(thread: GmailThread) {
  let patched = thread;
  for (const change of pending.get(thread.id) ?? []) patched = patchThreadLabels(patched, change);
  return patched;
}

export function threadLabelUnion(thread: GmailThread) {
  return [...new Set(thread.messages?.flatMap((message) => message.labelIds ?? []) ?? [])];
}

/** Applies a label change to the thread in every cached list and its cached body. */
export function patchCachedThread(email: string, threadId: string, change: LabelChange) {
  for (const key of cacheKeys(listPrefix(email))) {
    const page = readCache<ThreadPage>(key);
    if (!page?.threads.some((thread) => thread.id === threadId)) continue;
    writeThreadList(email, {
      ...page,
      threads: page.threads
        .map((thread) =>
          thread.id === threadId
            ? { ...thread, labelIds: applyLabelChange(thread.labelIds, change) }
            : thread,
        )
        .filter((thread) => thread.id !== threadId || belongsInView(page.view, thread.labelIds)),
    });
  }
  const body = readThreadBody(email, threadId);
  if (body) writeThreadBody(email, patchThreadLabels(body, change));
}

const INBOX_VIEW: MailView = { kind: "label", labelId: "INBOX" };

/** Opening a folder or reading one conversation must not acknowledge the rest of the inbox. */
export function useMailUnread() {
  const account = useMailAccount();
  return useSyncExternalStore(subscribeCache, () => {
    if (!account) return false;
    const inbox = readThreadList(account, INBOX_VIEW);
    const folders = readMailFolders();
    const count = folders?.email === account ? folders.unread.get("INBOX") : undefined;
    const revision = folders?.inboxHistoryId;
    if (count && revision && inbox?.nextPageToken && revision === inbox.verifiedHistoryId) {
      return (
        count.count > 0 ||
        inbox.threads.some(
          (row) => newerRevision(row.historyId, revision) && isUnread(row.labelIds),
        )
      );
    }
    if (inbox?.threads.some((thread) => isUnread(thread.labelIds))) return true;
    return (!inbox || !!inbox.nextPageToken) && (count?.count ?? 0) > 0;
  });
}
