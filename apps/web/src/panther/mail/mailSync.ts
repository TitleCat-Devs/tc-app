import { mapLimit } from "../mapLimit";
import { cacheReady, clearCacheKeys } from "../persistedCache";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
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
  SYSTEM_FOLDERS,
  type ThreadSummary,
  threadListQuery,
  userLabelsForList,
} from "./mailModel";
import {
  bodyWithPending,
  clearPendingChanges,
  readMailAccount,
  readMailFolders,
  readThreadBody,
  readThreadList,
  updateMailFolders,
  withPending,
  writeMailAccount,
  writeThreadBody,
  writeThreadList,
} from "./mailStore";

const INBOX: MailView = { kind: "label", labelId: "INBOX" };
const DRAFTS: MailView = { kind: "label", labelId: "DRAFT" };
const PREFETCHED_THREADS = 3;
const KEPT_SUMMARIES = 2_000;
const PRELOADED_LABELS = 4;

// Gmail bumps the mailbox's historyId on every change, so a list or the folder counts read at the
// current historyId are still current and a refresh can skip them for one cheap profile call.
const syncedAt = new Map<string, string>();
// The newest summary read for each thread, reused while its historyId is unchanged.
const summaries = new Map<string, ThreadSummary>();
const inFlight = new Map<string, { historyId: string; version: number; result: Promise<void> }>();
const metadataReads = new Map<string, Promise<ThreadSummary>>();
const bodyReads = new Map<string, ReturnType<typeof startBodyRead>>();
const watched = new Set<MailView>();
let version = 0;
let draftVersion = 0;
let preloading = false;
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
  metadataReads.clear();
  preloading = false;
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

export function needsGmailConnection(error: unknown) {
  const code = titlecatErrorCode(error);
  return code === "not_connected" || code === "reconnect_required";
}

function failedRead(signal: AbortSignal, error: unknown): never {
  if (!signal.aborted && needsGmailConnection(error)) dropPersonalMailbox();
  throw error;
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
    .catch((error: unknown) => failedRead(signal, error))
    .finally(() => {
      if (profileRequest === request) profileRequest = null;
    });
  profileRequest = request;
  return request;
}

function readSummary(
  email: string,
  thread: { readonly id: string; readonly historyId?: string },
  signal: AbortSignal,
) {
  const known = summaries.get(thread.id);
  if (known !== undefined && known.historyId === thread.historyId) return known;
  const key = JSON.stringify([thread.id, thread.historyId, version]);
  const pending = metadataReads.get(key);
  if (pending) return pending;
  const started = version;
  const read = getThreadMetadata(thread.id, signal)
    .then((data) => {
      signal.throwIfAborted();
      const summary = summarizeThread(data, email);
      if (started === version) {
        summaries.delete(thread.id);
        summaries.set(thread.id, summary);
        if (summaries.size > KEPT_SUMMARIES) summaries.delete(summaries.keys().next().value!);
      }
      return summary;
    })
    .finally(() => {
      if (!signal.aborted) metadataReads.delete(key);
    });
  metadataReads.set(key, read);
  return read;
}

function showingFolders() {
  for (const view of watched) if (view.kind === "label") return true;
  return false;
}

async function loadPage(email: string, view: MailView, pageToken?: string, preload = false) {
  const signal = mailboxSignal();
  const started = version;
  const page = await listThreads(
    { ...threadListQuery(view), ...(pageToken ? { pageToken } : {}) },
    signal,
  );
  signal.throwIfAborted();
  if (started !== version) return;
  const threads = await mapLimit(page.threads ?? [], preload ? 2 : 6, async (thread) => {
    signal.throwIfAborted();
    if (preload && !showingFolders()) throw new DOMException("Mail hidden", "AbortError");
    return readSummary(email, thread, signal);
  });
  signal.throwIfAborted();
  return {
    view,
    threads: threads.map(withPending).filter((summary) => belongsInView(view, summary.labelIds)),
    nextPageToken: page.nextPageToken,
  };
}

async function refreshList(email: string, view: MailView, preload: boolean): Promise<void> {
  // After a restart the cached list's summaries are the newest known.
  for (const thread of readThreadList(email, view)?.threads ?? []) {
    // Older rows lack reply identities or the specific revision needed to discard a draft.
    if (thread.itemIds === undefined || summaries.has(thread.id)) continue;
    if (thread.labelIds.includes("DRAFT") && !thread.draftMessageId) continue;
    summaries.set(thread.id, thread);
  }
  const started = version;
  const fresh = await loadPage(email, view, undefined, preload);
  if (!fresh || started !== version) {
    if (
      !readThreadList(email, view) &&
      [...watched].some((open) => JSON.stringify(open) === JSON.stringify(view))
    ) {
      await refreshList(email, view, false);
    }
    return;
  }
  const previous = readThreadList(email, view);
  const next = mergeFirstPage(previous, fresh, Date.now());
  if (next !== previous) writeThreadList(email, next);
}

/** Loads labels, then unread counts for Inbox, Spam and user labels. */
async function syncFolders(email: string) {
  const signal = mailboxSignal();
  const started = version;
  const all = await listLabels(signal);
  signal.throwIfAborted();
  const labels = new Map(all.map((label) => [label.id, label]));
  updateMailFolders(email, (current) => ({ ...current, labels }));
  const counted = [
    ...["INBOX", "SPAM"].filter((id) => labels.has(id)),
    ...userLabelsForList(all).map((label) => label.id),
  ];
  const counts = await mapLimit(counted, 2, (labelId) => {
    if (!watched.size) throw new DOMException("Mail hidden", "AbortError");
    return countUnreadThreads(labelId, signal);
  });
  signal.throwIfAborted();
  if (started !== version) return;
  const unread = new Map(counted.map((labelId, index) => [labelId, counts[index]!]));
  updateMailFolders(email, (current) => ({ ...current, unread }));
}

/** Runs `run` unless `key` was read at `historyId`; callers at the same moment share one run. */
async function unlessCurrent(
  key: string,
  historyId: string,
  force: boolean,
  run: () => Promise<void>,
): Promise<void> {
  if (!force && syncedAt.get(key) === historyId) return;
  const signal = mailboxSignal();
  const running = inFlight.get(key);
  if (running) {
    if (running.historyId === historyId && running.version === version) return running.result;
    await running.result.catch(() => undefined);
    signal.throwIfAborted();
    return unlessCurrent(key, historyId, force, run);
  }
  const started = version;
  const result = run()
    .then(() => {
      if (!signal.aborted && started === version) syncedAt.set(key, historyId);
    })
    .catch((error: unknown) => failedRead(signal, error))
    .finally(() => {
      if (!signal.aborted) inFlight.delete(key);
    });
  inFlight.set(key, { historyId, version: started, result });
  return result;
}

/**
 * Brings a view's first page and the folder counts up to date, skipping what hasn't changed since
 * it was last read unless `force`. Resolves to the account's address.
 */
export async function refreshMailView(view: MailView, force = false) {
  return syncView(await currentMailbox(), view, "visible", force);
}

/** Once the visible page lands, fill missing first pages one at a time. Live sync stays demand-only. */
async function preloadFolders(account: Awaited<ReturnType<typeof currentMailbox>>) {
  const signal = mailboxSignal();
  preloading = true;
  try {
    const labels = readMailFolders()?.labels;
    const extras = labels ? userLabelsForList([...labels.values()]).slice(0, PRELOADED_LABELS) : [];
    for (const { id } of [...SYSTEM_FOLDERS, ...extras]) {
      if (signal.aborted || !showingFolders()) return;
      const view: MailView = { kind: "label", labelId: id };
      if (readThreadList(account.email, view)) continue;
      await syncView(account, view, "preload");
    }
  } catch {
    // A failed speculative read shouldn't keep trying other folders on a disconnected account.
  } finally {
    if (!signal.aborted) preloading = false;
  }
}

async function syncView(
  account: Awaited<ReturnType<typeof currentMailbox>>,
  view: MailView,
  mode: "visible" | "background" | "preload" | "drafts",
  force = false,
) {
  const { email, historyId } = account;
  if (readMailAccount() !== email) return email;
  const list = unlessCurrent(
    `list:${email}:${JSON.stringify(view)}`,
    historyId,
    force || !readThreadList(email, view),
    () => refreshList(email, view, mode === "preload"),
  );
  // Counts may involve dozens of labels. Don't delay the first page or its read-ahead for them.
  const folders =
    (mode === "visible" || (mode === "background" && watched.size > 0)) &&
    unlessCurrent(`folders:${email}`, historyId, force, () => syncFolders(email)).catch(
      () => undefined,
    );
  await list;
  if (mode === "visible" && !preloading && showingFolders() && readMailAccount() === email)
    void preloadFolders(account);
  await folders;
  return email;
}

/** A completed mutation can overtake a list read, even at the same Gmail history ID. */
export function invalidateMailSync(threadId?: string) {
  version++;
  syncedAt.clear();
  if (threadId) summaries.delete(threadId);
}

export function refreshDrafts() {
  invalidateMailSync();
  draftVersion++;
  for (const [id, summary] of summaries) {
    if (summary.labelIds.includes("DRAFT")) summaries.delete(id);
  }
  return currentMailbox()
    .then((account) => syncView(account, DRAFTS, "drafts", true))
    .then(() => undefined)
    .catch(() => undefined);
}

export async function loadMoreThreads(email: string, view: MailView) {
  const started = version;
  const token = readThreadList(email, view)?.nextPageToken;
  if (token === undefined) return;
  const next = await loadPage(email, view, token);
  const latest = readThreadList(email, view);
  if (!next || started !== version || latest?.nextPageToken !== token) return;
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
    const drafts = draftVersion;
    const started = summaries.get(threadId)?.historyId;
    let thread = await getThread(threadId, signal, cached, report);
    signal.throwIfAborted();
    const latest = summaries.get(threadId)?.historyId;
    if (drafts !== draftVersion || (latest && latest !== started && latest !== thread.historyId)) {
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
  watched.add(view);
  return () => {
    watched.delete(view);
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
  const views = new Map([...watched].map((view) => [JSON.stringify(view), view]));
  const showingInbox = views.has(JSON.stringify(INBOX));
  views.set(JSON.stringify(INBOX), INBOX);
  const signal = mailboxSignal();
  await Promise.all([...views.values()].map((view) => syncView(mailbox, view, "background")));
  signal.throwIfAborted();
  if (showingInbox) await prefetchInbox(mailbox.email);
}
