import { mapLimit } from "../mapLimit";
import { cacheReady, clearCacheKeys } from "../persistedCache";
import { isTitlecatNotConnected } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import {
  countUnreadThreads,
  getProfile,
  getThread,
  getThreadMetadata,
  type GmailThread,
  listLabels,
  listThreads,
  type ThreadProgress,
} from "./gmailApi";
import {
  belongsInView,
  type MailView,
  mergeFirstPage,
  summarizeThread,
  type ThreadSummary,
  threadListQuery,
  userLabelsForList,
} from "./mailModel";
import {
  bodyWithPending,
  clearPendingChanges,
  readMailAccount,
  readThreadBody,
  readThreadList,
  updateMailFolders,
  withPending,
  writeMailAccount,
  writeThreadBody,
  writeThreadList,
} from "./mailStore";

const INBOX: MailView = { kind: "label", labelId: "INBOX" };
const PREFETCHED_THREADS = 3;
const KEPT_SUMMARIES = 2_000;

// Gmail bumps the mailbox's historyId on every change, so a list or the folder counts read at the
// current historyId are still current and a refresh can skip them for one cheap profile call.
const syncedAt = new Map<string, string>();
// The newest summary read for each thread, reused while its historyId is unchanged.
const summaries = new Map<string, ThreadSummary>();
const inFlight = new Map<string, Promise<void>>();
const bodyReads = new Map<string, ReturnType<typeof startBodyRead>>();
const watched = new Map<string, MailView>();
let profileRequest: Promise<{ readonly email: string; readonly historyId: string }> | null = null;
let mailbox = new AbortController();
let connectionVersion = 0;
const connectionListeners = new Set<() => void>();

/** Google can be disconnected without ending the TitleCat login. */
export function mailboxSignal() {
  return mailbox.signal;
}

function forgetMailbox() {
  mailbox.abort();
  mailbox = new AbortController();
  profileRequest = null;
  inFlight.clear();
  bodyReads.clear();
  watched.clear();
  clearPendingChanges();
  syncedAt.clear();
  summaries.clear();
}

onTitlecatSessionReset(forgetMailbox);

function dropPersonalMailbox() {
  forgetMailbox();
  clearCacheKeys("mail:");
  clearCacheKeys("seen:mail");
}

export function subscribeMailboxConnection(listener: () => void) {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

export function mailboxConnectionVersion() {
  return connectionVersion;
}

/** Recheck a mounted page on an explicit Google connection change, never on a failed profile read. */
export function clearPersonalMailbox() {
  dropPersonalMailbox();
  connectionVersion++;
  for (const listener of connectionListeners) listener();
}

/** The Gmail account and its current historyId; callers at the same moment share one request. */
export function currentMailbox() {
  if (profileRequest) return profileRequest;
  const signal = mailboxSignal();
  const request = cacheReady
    .then(() => {
      signal.throwIfAborted();
      return getProfile(signal);
    })
    .then(({ emailAddress: email, historyId }) => {
      signal.throwIfAborted();
      const known = readMailAccount();
      if (known !== undefined && known !== email) dropPersonalMailbox();
      if (known !== email) writeMailAccount(email);
      return { email, historyId };
    })
    .catch((error: unknown) => {
      if (!signal.aborted && isTitlecatNotConnected(error)) dropPersonalMailbox();
      throw error;
    })
    .finally(() => {
      if (profileRequest === request) profileRequest = null;
    });
  profileRequest = request;
  return request;
}

async function loadPage(email: string, view: MailView, pageToken?: string) {
  const signal = mailboxSignal();
  const page = await listThreads(
    { ...threadListQuery(view), ...(pageToken ? { pageToken } : {}) },
    signal,
  );
  const threads = await mapLimit(page.threads ?? [], 8, async (thread) => {
    signal.throwIfAborted();
    const known = summaries.get(thread.id);
    if (known !== undefined && known.historyId === thread.historyId) return known;
    const data = await getThreadMetadata(thread.id, signal);
    signal.throwIfAborted();
    const summary = summarizeThread(data, email);
    summaries.delete(thread.id);
    summaries.set(thread.id, summary);
    if (summaries.size > KEPT_SUMMARIES) summaries.delete(summaries.keys().next().value!);
    return summary;
  });
  signal.throwIfAborted();
  return {
    view,
    threads: threads.map(withPending).filter((summary) => belongsInView(view, summary.labelIds)),
    nextPageToken: page.nextPageToken,
  };
}

async function refreshList(email: string, view: MailView) {
  // After a restart the cached list's summaries are the newest known.
  for (const thread of readThreadList(email, view)?.threads ?? []) {
    // Older cached rows only identify the root, which a later recipient may not have.
    if (thread.itemIds !== undefined && !summaries.has(thread.id)) summaries.set(thread.id, thread);
  }
  const fresh = await loadPage(email, view);
  const previous = readThreadList(email, view);
  const next = mergeFirstPage(previous, fresh, Date.now());
  if (next !== previous) writeThreadList(email, next);
}

/** Loads labels, then unread counts for Inbox, Spam and user labels. */
async function syncFolders(email: string) {
  const signal = mailboxSignal();
  const all = await listLabels(signal);
  signal.throwIfAborted();
  const labels = new Map(all.map((label) => [label.id, label]));
  updateMailFolders(email, (current) => ({ ...current, labels }));
  const counted = [
    ...["INBOX", "SPAM"].filter((id) => labels.has(id)),
    ...userLabelsForList(all).map((label) => label.id),
  ];
  const counts = await mapLimit(counted, 6, (labelId) => countUnreadThreads(labelId, signal));
  signal.throwIfAborted();
  const unread = new Map(counted.map((labelId, index) => [labelId, counts[index]!]));
  updateMailFolders(email, (current) => ({ ...current, unread }));
}

/** Runs `run` unless `key` was read at `historyId`; callers at the same moment share one run. */
function unlessCurrent(key: string, historyId: string, force: boolean, run: () => Promise<void>) {
  if (!force && syncedAt.get(key) === historyId) return Promise.resolve();
  let running = inFlight.get(key);
  if (running === undefined) {
    const signal = mailboxSignal();
    running = run()
      .then(() => {
        if (!signal.aborted) syncedAt.set(key, historyId);
      })
      .finally(() => {
        if (!signal.aborted) inFlight.delete(key);
      });
    inFlight.set(key, running);
  }
  return running;
}

/**
 * Brings a view's first page and the folder counts up to date, skipping what hasn't changed since
 * it was last read unless `force`. Resolves to the account's address.
 */
export async function refreshMailView(view: MailView, force = false) {
  return syncView(await currentMailbox(), view, force);
}

async function syncView(
  { email, historyId }: { readonly email: string; readonly historyId: string },
  view: MailView,
  force: boolean,
  active = true,
) {
  if (readMailAccount() !== email) return email;
  await Promise.all([
    unlessCurrent(`list:${email}:${JSON.stringify(view)}`, historyId, force, () =>
      refreshList(email, view),
    ),
    // Folders are secondary to the thread list, whose own error state covers a failing account.
    active &&
      unlessCurrent(`folders:${email}`, historyId, force, () => syncFolders(email)).catch(
        () => undefined,
      ),
  ]);
  return email;
}

/** A failed label change leaves cached lists stale at an unchanged historyId; reread them. */
export function invalidateMailSync() {
  syncedAt.clear();
}

export async function loadMoreThreads(email: string, view: MailView) {
  const token = readThreadList(email, view)?.nextPageToken;
  if (token === undefined) return;
  const next = await loadPage(email, view, token);
  const latest = readThreadList(email, view);
  if (latest?.nextPageToken !== token) return;
  const seen = new Set(latest.threads.map((thread) => thread.id));
  writeThreadList(email, {
    ...latest,
    threads: [...latest.threads, ...next.threads.filter((thread) => !seen.has(thread.id))],
    nextPageToken: next.nextPageToken,
  });
}

function startBodyRead(key: string, email: string, threadId: string) {
  const controller = new AbortController();
  const signal = AbortSignal.any([mailboxSignal(), controller.signal]);
  const readers = new Set<{ onProgress: ThreadProgress | undefined }>();
  const report: ThreadProgress = (loaded, total) => {
    for (const reader of readers) reader.onProgress?.(loaded, total);
  };
  const read = async () => {
    // On startup the list can show the previous Google account while its profile is being checked.
    if (profileRequest) {
      await profileRequest;
      signal.throwIfAborted();
    }
    const cached = readThreadBody(email, threadId);
    const started = summaries.get(threadId)?.historyId;
    let thread = await getThread(threadId, signal, cached, report);
    signal.throwIfAborted();
    const latest = summaries.get(threadId)?.historyId;
    if (latest && latest !== started && latest !== thread.historyId) {
      thread = await getThread(threadId, signal, thread, report);
      signal.throwIfAborted();
    }
    if (readMailAccount() !== email) throw new DOMException("Mailbox changed", "AbortError");
    const result = bodyWithPending(thread);
    if (result !== cached) writeThreadBody(email, result);
    return result;
  };
  const result = read().finally(() => {
    if (bodyReads.get(key)?.controller === controller) bodyReads.delete(key);
    controller.abort();
  });
  return { controller, readers, result };
}

/** Reader, inbox prefetch and Add to thread share a read until the last caller leaves. */
export async function loadThreadBody(
  email: string,
  threadId: string,
  signal?: AbortSignal,
  onProgress?: ThreadProgress,
): Promise<GmailThread> {
  const current = signal ? AbortSignal.any([mailboxSignal(), signal]) : mailboxSignal();
  current.throwIfAborted();
  if (readMailAccount() !== email) throw new DOMException("Mailbox changed", "AbortError");
  const key = JSON.stringify([email, threadId]);
  const read = bodyReads.get(key) ?? startBodyRead(key, email, threadId);
  bodyReads.set(key, read);
  const reader = { onProgress };
  read.readers.add(reader);
  const cancelled = Promise.withResolvers<never>();
  const cancel = () => cancelled.reject(current.reason);
  current.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([read.result, cancelled.promise]);
  } finally {
    current.removeEventListener("abort", cancel);
    read.readers.delete(reader);
    if (!read.readers.size && bodyReads.get(key) === read) {
      bodyReads.delete(key);
      read.controller.abort();
    }
  }
}

/** The inbox's newest threads, read ahead so opening one shows it at once. */
async function prefetchInbox(email: string) {
  const top = readThreadList(email, INBOX)?.threads.slice(0, PREFETCHED_THREADS) ?? [];
  const stale = top.filter(
    (thread) => readThreadBody(email, thread.id)?.historyId !== thread.historyId,
  );
  await mapLimit(stale, 2, (thread) => loadThreadBody(email, thread.id).catch(() => undefined));
}

/** Keeps `view` refreshing with the inbox while the Mail page shows it. */
export function watchMailView(view: MailView) {
  const key = JSON.stringify(view);
  watched.set(key, view);
  return () => {
    watched.delete(key);
  };
}

/** Only the inbox badge needs background refresh. Open folders revalidate on demand. */
export async function syncMailInBackground(historyId?: string) {
  const started = mailboxSignal();
  await cacheReady;
  started.throwIfAborted();
  const known = readMailAccount();
  const mailbox =
    historyId !== undefined && known !== undefined
      ? { email: known, historyId }
      : await currentMailbox();
  const views = new Map([[JSON.stringify(INBOX), INBOX], ...watched]);
  const signal = mailboxSignal();
  await Promise.all(
    [...views.values()].map((view) => syncView(mailbox, view, false, watched.size > 0)),
  );
  signal.throwIfAborted();
  if (watched.has(JSON.stringify(INBOX))) await prefetchInbox(mailbox.email);
}
