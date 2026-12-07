import { useEffect } from "react";

import { cacheReady, clearCache } from "../persistedCache";
import { useVisibleInterval } from "../slack/useVisibleInterval";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import {
  countUnreadThreads,
  getProfile,
  getThread,
  getThreadMetadata,
  listLabels,
  listThreads,
  mapLimit,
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
  readMailAccount,
  readMailLabels,
  readThreadBody,
  readThreadList,
  updateMailFolders,
  withPending,
  writeMailAccount,
  writeThreadBody,
  writeThreadList,
} from "./mailStore";

const INBOX: MailView = { kind: "label", labelId: "INBOX" };
const SYNC_INTERVAL_MS = 60_000;
const PREFETCHED_THREADS = 20;

// Gmail bumps the mailbox's historyId on every change, so a list or the folder counts read at the
// current historyId are still current and a refresh can skip them for one cheap profile call.
const syncedAt = new Map<string, string>();
// The newest summary read for each thread, reused while its historyId is unchanged.
const summaries = new Map<string, ThreadSummary>();
const inFlight = new Map<string, Promise<void>>();
const watched = new Map<string, MailView>();
let profileRequest: Promise<{ readonly email: string; readonly historyId: string }> | null = null;

/** The Gmail account and its current historyId; callers at the same moment share one request. */
export function currentMailbox() {
  profileRequest ??= cacheReady
    .then(() => getProfile())
    .then(({ emailAddress: email, historyId }) => {
      const known = readMailAccount();
      if (known !== undefined && known !== email) {
        clearCache();
        syncedAt.clear();
        summaries.clear();
      }
      if (known !== email) writeMailAccount(email);
      return { email, historyId };
    })
    .finally(() => {
      profileRequest = null;
    });
  return profileRequest;
}

async function loadPage(email: string, view: MailView, pageToken?: string) {
  const page = await listThreads({ ...threadListQuery(view), ...(pageToken ? { pageToken } : {}) });
  const threads = await mapLimit(page.threads ?? [], 8, async (thread) => {
    const known = summaries.get(thread.id);
    if (known !== undefined && known.historyId === thread.historyId) return known;
    const summary = summarizeThread(await getThreadMetadata(thread.id), email);
    summaries.set(thread.id, summary);
    return summary;
  });
  return {
    view,
    threads: threads.map(withPending).filter((summary) => belongsInView(view, summary.labelIds)),
    nextPageToken: page.nextPageToken,
  };
}

async function refreshList(email: string, view: MailView) {
  // After a restart the cached list's summaries are the newest known.
  for (const thread of readThreadList(email, view)?.threads ?? []) {
    if (!summaries.has(thread.id)) summaries.set(thread.id, thread);
  }
  const fresh = await loadPage(email, view);
  const previous = readThreadList(email, view);
  const next = mergeFirstPage(previous, fresh, Date.now());
  if (next !== previous) writeThreadList(email, next);
}

/** Loads labels, then unread counts for Inbox, Spam and user labels. */
async function syncFolders(email: string) {
  const all = await listLabels();
  const labels = new Map(all.map((label) => [label.id, label]));
  updateMailFolders(email, (current) => ({ ...current, labels }));
  const counted = [
    ...["INBOX", "SPAM"].filter((id) => labels.has(id)),
    ...userLabelsForList(all).map((label) => label.id),
  ];
  const counts = await mapLimit(counted, 6, (labelId) => countUnreadThreads(labelId));
  const unread = new Map(counted.map((labelId, index) => [labelId, counts[index]!]));
  updateMailFolders(email, (current) => ({ ...current, unread }));
}

/** Runs `run` unless `key` was read at `historyId`; callers at the same moment share one run. */
function unlessCurrent(key: string, historyId: string, force: boolean, run: () => Promise<void>) {
  if (!force && syncedAt.get(key) === historyId) return Promise.resolve();
  let running = inFlight.get(key);
  if (running === undefined) {
    running = run()
      .then(() => {
        syncedAt.set(key, historyId);
      })
      .finally(() => inFlight.delete(key));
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
) {
  await Promise.all([
    unlessCurrent(`list:${email}:${JSON.stringify(view)}`, historyId, force, () =>
      refreshList(email, view),
    ),
    // Folders are secondary to the thread list, whose own error state covers a failing account.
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

/** Reads a whole thread into the cache. Never changes it in Gmail. */
export async function loadThreadBody(email: string, threadId: string, signal?: AbortSignal) {
  writeThreadBody(email, bodyWithPending(await getThread(threadId, signal)));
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

/** Every list in Mail's sidebar: the system folders, then the user's labels. */
function sidebarViews(email: string): MailView[] {
  const labels = readMailLabels(email);
  return [
    ...SYSTEM_FOLDERS.map(({ id }) => id),
    ...userLabelsForList([...(labels?.values() ?? [])]).map(({ id }) => id),
  ].map((labelId) => ({ kind: "label", labelId }));
}

async function syncInBackground() {
  const mailbox = await currentMailbox();
  const first = new Map([[JSON.stringify(INBOX), INBOX], ...watched]);
  await Promise.all([...first.values()].map((view) => syncView(mailbox, view, false)));
  await prefetchInbox(mailbox.email);
  // The other sidebar lists follow, a couple at a time, so opening one is instant too.
  const rest = sidebarViews(mailbox.email).filter((view) => !first.has(JSON.stringify(view)));
  await mapLimit(rest, 2, (view) => syncView(mailbox, view, false).catch(() => undefined));
}

/**
 * Refreshes every Mail list (inbox and open view first), the folder counts and the inbox's newest
 * threads every minute while the window is visible, wherever the user is in Panther, and right
 * away on focus. Lists whose mailbox hasn't changed cost nothing beyond one profile call.
 */
export function useMailBackgroundSync() {
  const signedIn = useTitlecatSignedIn();
  useVisibleInterval(() => {
    if (signedIn) syncInBackground().catch(() => undefined);
  }, SYNC_INTERVAL_MS);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs Gmail on sign-in and whenever the window regains focus
  useEffect(() => {
    if (!signedIn) return;
    const sync = () => void syncInBackground().catch(() => undefined);
    sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, [signedIn]);
}
