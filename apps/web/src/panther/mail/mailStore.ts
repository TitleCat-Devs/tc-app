import { useEffect, useSyncExternalStore } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";

import {
  cacheKeys,
  clearCacheKey,
  readCache,
  subscribeCache,
  useCacheLoaded,
  writeCache,
} from "../persistedCache";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import type { GmailLabel, GmailThread } from "./gmailApi";
import { getHeader, type MailAddress, parseAddressList } from "./mime";
import {
  applyLabelChange,
  belongsInView,
  isUnread,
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
 * it, and it survives restarts through the persisted cache.
 */
interface MailFolders {
  readonly email: string;
  readonly labels: ReadonlyMap<string, GmailLabel> | null;
  readonly unread: ReadonlyMap<string, UnreadCount>;
}

const ACCOUNT_KEY = "mail:account";
const FOLDERS_KEY = "mail:folders";
const PERSISTED_THREADS = 100;

const listPrefix = (email: string) => `mail:list:${email}:`;
const listKey = (email: string, view: MailView) => `${listPrefix(email)}${JSON.stringify(view)}`;
const bodyPrefix = (email: string) => `mail:thread:${email}:`;
const bodyKey = (email: string, threadId: string) => `${bodyPrefix(email)}${threadId}`;

/** The last Gmail address Mail synced, so the page can show its cache before the profile loads. */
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

/** Pages past the first few stay in memory only; on disk they'd need their page tokens. */
export function writeThreadList(email: string, page: ThreadPage) {
  if (readMailAccount() !== email) return;
  writeCache(
    listKey(email, page.view),
    page,
    page.threads.length > PERSISTED_THREADS
      ? { ...page, threads: page.threads.slice(0, PERSISTED_THREADS), nextPageToken: undefined }
      : page,
  );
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

function newestUnreadInbox(email: string | undefined) {
  if (email === undefined) return 0;
  let newest = 0;
  for (const thread of readThreadList(email, INBOX_VIEW)?.threads ?? []) {
    if (thread.date > newest && isUnread(thread.labelIds)) newest = thread.date;
  }
  return newest;
}

/** Unread inbox mail that arrived since the user last opened Mail; opening it (`active`) clears it. */
export function useMailUnseen(showing: boolean) {
  const activity = useSyncExternalStore(subscribeDocumentActivity, getDocumentActivity);
  const active = showing && activity.visible && activity.focused;
  const account = useMailAccount();
  const seenKey = "seen:mail:" + account;
  const newest = useSyncExternalStore(subscribeCache, () => newestUnreadInbox(account));
  const seen = useSyncExternalStore(subscribeCache, () => readCache<number>(seenKey));
  const unseen = seen !== undefined && newest > seen;
  const first = useCacheLoaded() && account !== undefined && seen === undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records in the persisted cache that the user has seen Mail
  useEffect(() => {
    if (first || (active && unseen)) writeCache(seenKey, Math.max(Date.now(), newest));
  }, [active, unseen, first, newest, seenKey]);
  return !active && unseen;
}
