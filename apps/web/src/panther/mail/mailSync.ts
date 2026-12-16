import { mapLimit } from "../mapLimit";
import { clearCacheKeys } from "../persistedCache";
import {
  promoteTitlecatRequests,
  titlecatErrorCode,
  titlecatErrorStatus,
  titlecatProviderStatus,
  titlecatRateLimited,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import {
  countUnreadThreads,
  getProfile,
  getThread,
  getThreadMetadata,
  hasCompleteBodies,
  mailCacheProfile,
  mailChanges,
  type MailChanges,
  type GmailThread,
  listLabels,
  listThreads,
  modifyThread,
  type ThreadProgress,
} from "./gmailApi";
import { type MailDisk, openMailDisk, purgeMailDisk } from "./mailDisk";
import { changedLabels } from "./mailHistory";
import {
  canPrefetchMail,
  recordCacheHeadStart,
  recordReaderOpen,
  recordSummaryHit,
  resetMailUsage,
} from "./mailUsage";
import {
  belongsInView,
  isUnread,
  type MailView,
  type ThreadPage,
  newerRevision,
  verifiedPage,
  summarizeThread,
  type ThreadSummary,
  threadListQuery,
  userLabelsForList,
} from "./mailModel";
import {
  bodyWithPending,
  clearPendingChanges,
  forgetBody,
  forgetThreads,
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
const SENT: MailView = { kind: "label", labelId: "SENT" };
const DRAFTS: MailView = { kind: "label", labelId: "DRAFT" };
const PREFETCHED_THREADS = 8;
const KEPT_SUMMARIES = 2_000;
const CACHE_HEAD_START_MS = 1_500;
const STARTUP_PROFILE_REUSE_MS = 1_500;
const readAheadStarts: number[] = [];

interface MailboxProfile {
  readonly email: string;
  readonly historyId: string;
  readonly signal: AbortSignal;
}
type MailPriority = "background" | "interactive";
type MailRead = { readonly signal: AbortSignal; readonly priority?: MailPriority | undefined };

// Gmail bumps the mailbox's historyId on every change, so a list or the folder counts read at the
// current historyId are still current and a refresh can skip them for one cheap profile call.
const syncedAt = new Map<string, string>();
// The newest summary read for each thread, reused while its historyId is unchanged.
const summaries = new Map<string, ThreadSummary>();
const restoredPages = new WeakSet<ThreadPage>();
const inFlight = new Map<
  string,
  { historyId: string; version: number; result: Promise<void>; signal: AbortSignal }
>();
const metadataReads = new Map<string, Promise<ThreadSummary>>();
const bodyReads = new Map<string, ReturnType<typeof startBodyRead>>();
const watched = new Set<MailView>();
let version = 0;
let draftVersion = 0;
let labelWrites = Promise.resolve();
let queuedLabels:
  | {
      readonly threadId: string;
      readonly labels: Map<string, boolean>;
      readonly calls: PromiseWithResolvers<void>[];
    }
  | undefined;
let foldersReadAt: number | undefined;
let profileRequest: { signal: AbortSignal; result: Promise<MailboxProfile> } | undefined;
let startupProfile: { profile: MailboxProfile; reuseUntil: number } | "pending" | undefined;
let mailbox = new AbortController();
let disk: MailDisk | undefined;
let cacheOpening: Promise<MailDisk | undefined> | undefined;
let cacheHeadStart: Promise<void> | undefined;
let cacheRequest: Promise<void> | undefined;
let cacheAgain = false;
let cacheGeneration = 0;
const diskReads = new Map<string, ReturnType<MailDisk["read"]>>();

let connectionVersion = 0;
const connectionListeners = new Set<() => void>();

/** Google can be disconnected without ending the TitleCat login. */
export function mailboxSignal() {
  return mailbox.signal;
}

function forgetMailbox() {
  mailbox.abort();
  mailbox = new AbortController();
  profileRequest = undefined;
  startupProfile = undefined;
  disk = undefined;
  cacheOpening = undefined;
  cacheHeadStart = undefined;
  cacheRequest = undefined;
  cacheAgain = false;
  diskReads.clear();
  resetMailUsage();
  void purgeMailDisk().catch(() => undefined);
  inFlight.clear();
  metadataReads.clear();
  readAheadStarts.length = 0;
  foldersReadAt = undefined;
  labelWrites = Promise.resolve();
  queuedLabels = undefined;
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
  return (
    code === "not_connected" ||
    code === "reconnect_required" ||
    code === "missing_scope" ||
    titlecatProviderStatus(error) === 401 ||
    (titlecatProviderStatus(error) === 403 && !titlecatRateLimited(error))
  );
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
export function currentMailbox(priority?: MailPriority, fresh = true) {
  if (profileRequest) {
    if (priority === "interactive") promoteTitlecatRequests(profileRequest.signal);
    return profileRequest.result;
  }
  if (
    !fresh &&
    startupProfile &&
    startupProfile !== "pending" &&
    performance.now() < startupProfile.reuseUntil
  ) {
    return Promise.resolve(startupProfile.profile);
  }
  const signal = AbortSignal.any([mailboxSignal()]);
  const request = (async () => {
    if (!fresh && cacheOpening) await waitForMailCacheOpen();
    signal.throwIfAborted();
    return getProfile(signal, priority);
  })()
    .then(({ emailAddress: email, historyId }) => {
      signal.throwIfAborted();
      const known = readMailAccount();
      if (known !== undefined && known !== email) dropPersonalMailbox();
      if (known !== email) writeMailAccount(email);
      const profile = { email, historyId, signal: mailboxSignal() };
      if (startupProfile === "pending") {
        startupProfile = { profile, reuseUntil: performance.now() + STARTUP_PROFILE_REUSE_MS };
      }
      return profile;
    })
    .catch((error: unknown) => failedRead(signal, error))
    .finally(() => {
      if (profileRequest?.result === request) profileRequest = undefined;
    });
  profileRequest = { signal, result: request };
  return request;
}

function rememberSummary(summary: ThreadSummary) {
  const prior = summaries.get(summary.id);
  if (prior && newerRevision(prior.historyId, summary.historyId)) return;
  summaries.delete(summary.id);
  summaries.set(summary.id, summary);
  if (summaries.size > KEPT_SUMMARIES) summaries.delete(summaries.keys().next().value!);
}

function discardThreads(email: string, ids: readonly string[]) {
  for (const id of ids) {
    summaries.delete(id);
    diskReads.delete(id);
    const key = JSON.stringify([email, id]);
    bodyReads.get(key)?.controller.abort();
    bodyReads.delete(key);
  }
  forgetThreads(email, new Set(ids));
}

function applyChanges(email: string, page: MailChanges, reset: boolean) {
  if (reset || page.removed.length) {
    invalidateMailSync();
    cacheGeneration++;
  }
  if (reset) {
    summaries.clear();
    diskReads.clear();
    for (const request of bodyReads.values()) request.controller.abort();
    bodyReads.clear();
    clearCacheKeys("mail:list:");
    clearCacheKeys("mail:thread:");
  }
  discardThreads(email, page.removed);
  const removed = new Set(page.removed);
  const updated = new Map<string, ThreadSummary>();
  for (const thread of page.threads) {
    if (removed.has(thread.id)) continue;
    const known = summaries.get(thread.id);
    if (known && !newerRevision(thread.historyId, known.historyId)) continue;
    const body = readThreadBody(email, thread.id);
    if (body && newerRevision(thread.historyId, body.historyId ?? "")) forgetBody(email, thread.id);
    if (!thread.complete || !hasCompleteBodies(thread)) continue;
    const summary = summarizeThread(thread, email);
    rememberSummary(summary);
    updated.set(thread.id, withPending(summary));
  }
  // Serve new arrivals and changes in already open folders while Gmail verifies membership.
  for (const view of [INBOX, SENT, ...watched]) {
    const current = readThreadList(email, view);
    const rows = new Map(current?.threads.map((row) => [row.id, row]));
    const oldest = current?.threads.at(-1)?.date ?? 0;
    let changed = false;
    for (const [id, row] of updated) {
      const known = rows.get(id);
      if (known && !newerRevision(row.historyId, known.historyId)) continue;
      if (current?.verifiedHistoryId && !newerRevision(row.historyId, current.verifiedHistoryId))
        continue;
      if (!known && (view.kind === "search" || row.date < oldest)) continue;
      if (belongsInView(view, row.labelIds)) rows.set(id, row);
      else if (!rows.delete(id)) continue;
      changed = true;
    }
    if (!changed) continue;
    const threads = Array.from(rows.values()).sort((a, b) => b.date - a.date);
    const next = {
      view,
      threads: current?.nextPageToken
        ? threads
        : threads.slice(0, Math.max(25, current?.threads.length ?? 0)),
      nextPageToken: current?.nextPageToken,
      ...(current?.verifiedHistoryId ? { verifiedHistoryId: current.verifiedHistoryId } : {}),
      fetchedAt: current?.fetchedAt ?? Date.now(),
    };
    writeThreadList(email, next);
    void disk?.savePage(next).catch(() => undefined);
  }
}

/** Only the verified desktop grant can unlock the disk cache. Web and unavailable stores use Gmail. */
async function openCache(login: string, signal: AbortSignal) {
  const grant = await mailCacheProfile(signal);
  signal.throwIfAborted();
  const email = grant.emailAddress;
  const store = await openMailDisk(grant, login, signal);
  const pages = await Promise.all([store.page("INBOX"), store.page("SENT")]);
  signal.throwIfAborted();
  const known = readMailAccount();
  if (known && known !== email) {
    dropPersonalMailbox();
    return;
  }
  disk = store;
  if (!known) writeMailAccount(email);
  for (const [index, view] of [INBOX, SENT].entries()) {
    const current = readThreadList(email, view);
    const page = pages[index];
    for (const row of page?.threads ?? []) {
      if (row.itemIds !== undefined && !row.labelIds.includes("DRAFT")) rememberSummary(row);
    }
    if (current) void store.savePage(current).catch(() => undefined);
    else if (page) {
      restoredPages.add(page);
      writeThreadList(email, page);
    }
  }
  return store;
}

function ensureCacheOpen(login: string, signal: AbortSignal) {
  if (disk) return Promise.resolve(disk);
  if (cacheOpening) return cacheOpening;
  const opening = openCache(login, signal).finally(() => {
    if (cacheOpening === opening) cacheOpening = undefined;
  });
  cacheOpening = opening;
  return opening;
}

/** Gives an in-flight encrypted cache open a bounded head start before direct Gmail reads. */
function waitForMailCacheOpen() {
  const opening = cacheOpening;
  if (!opening || disk) return;
  if (cacheHeadStart) return cacheHeadStart;
  const signal = mailboxSignal();
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  cacheHeadStart = new Promise<"hydrated" | "timedOut" | "skipped">((resolve, reject) => {
    const finish = (value: "hydrated" | "timedOut" | "skipped") => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish("timedOut"), CACHE_HEAD_START_MS);
    void opening.then(
      (store) => finish(store ? "hydrated" : "skipped"),
      () => finish("skipped"),
    );
  }).then((outcome) => {
    signal.throwIfAborted();
    recordCacheHeadStart(outcome);
  });
  return cacheHeadStart;
}

async function catchUp(login: string, signal: AbortSignal) {
  const store = disk ?? (await ensureCacheOpen(login, signal));
  if (!store) return;
  let cursor = await store.cursor();
  const visited = new Set<string>();
  let again = true;
  let reconcile = false;
  while (again) {
    signal.throwIfAborted();
    const page = await mailChanges(cursor, signal);
    signal.throwIfAborted();
    if (page.emailAddress !== store.email || page.grantId !== store.grantId) {
      clearPersonalMailbox();
      return;
    }
    const reset = page.reset && cursor !== undefined;
    if (visited.has(page.cursor) && page.more) throw new Error("Repeated Gmail cache cursor");
    visited.add(page.cursor);
    if (reset || page.threads.length || page.removed.length || cursor !== page.cursor) {
      await store.apply(page, reset);
      signal.throwIfAborted();
      applyChanges(store.email, page, reset);
      reconcile ||= reset || (watched.size > 0 && page.removed.length > 0);
    }
    cursor = page.cursor;
    again = page.more;
  }
  if (reconcile) void syncMailInBackground().catch(() => undefined);
  const expired = await store.trim();
  signal.throwIfAborted();
  for (const id of expired) forgetBody(store.email, id);
}

export function syncMailCache(followUp = true): Promise<void> {
  const login = titlecatSessionId();
  if (!login || typeof indexedDB === "undefined" || !globalThis.crypto?.subtle)
    return Promise.resolve();
  if (cacheRequest) {
    cacheAgain ||= followUp;
    return cacheRequest;
  }
  const signal = mailboxSignal();
  const request = (async () => {
    do {
      cacheAgain = false;
      await catchUp(login, signal);
    } while (cacheAgain && !signal.aborted);
  })()
    .catch((error: unknown) => {
      if (signal.aborted) return;
      if (
        needsGmailConnection(error) ||
        titlecatErrorStatus(error) === 401 ||
        (disk && titlecatErrorStatus(error) === 403)
      )
        dropPersonalMailbox();
      // Disk quota, an unsupported client or a service outage cannot prevent direct Gmail reads.
    })
    .finally(() => {
      if (cacheRequest === request) cacheRequest = undefined;
    });
  cacheRequest = request;
  return request;
}

export function mailViewProfile() {
  if (!readMailAccount()) {
    startupProfile ??= "pending";
    void syncMailCache(false);
  }
  return currentMailbox("interactive", false);
}

function readSummary(
  email: string,
  thread: { readonly id: string; readonly historyId?: string },
  signal: AbortSignal,
  folder: "TRASH" | "SPAM" | undefined,
  priority: MailPriority | undefined,
  checkedDisk: boolean,
) {
  const key = JSON.stringify([thread.id, thread.historyId, version, folder]);
  const pending = metadataReads.get(key);
  if (pending) return pending;
  const started = version;
  const lookup = async () => {
    const row =
      folder || checkedDisk ? undefined : await disk?.summary(thread.id).catch(() => undefined);
    signal.throwIfAborted();
    let summary: ThreadSummary;
    if (row && thread.historyId && row.historyId === thread.historyId) {
      recordSummaryHit("disk");
      summary = row;
    } else {
      recordSummaryHit("network");
      summary = summarizeThread(
        await getThreadMetadata(thread.id, signal, priority),
        email,
        folder,
      );
    }
    signal.throwIfAborted();
    if (!folder && started === version) rememberSummary(summary);
    return summary;
  };
  const read = lookup().finally(() => {
    if (!signal.aborted) metadataReads.delete(key);
  });
  metadataReads.set(key, read);
  return read;
}

function excludedFolder(view: MailView) {
  return view.kind === "label" && (view.labelId === "TRASH" || view.labelId === "SPAM")
    ? view.labelId
    : undefined;
}

async function loadPage(
  email: string,
  view: MailView,
  read: MailRead,
  pageToken?: string,
  restart = false,
): Promise<Omit<ThreadPage, "fetchedAt"> | undefined> {
  const { signal, priority } = read;
  const started = version;
  const previous = readThreadList(email, view);
  // Only list IDs across the loaded window. Gmail can change page boundaries even when the
  // first 25 IDs are identical. Never append a suffix from an older listing.
  const limit = pageToken || restart ? 25 : Math.max(25, previous?.threads.length ?? 0);
  const ids = new Map<string, { readonly id: string; readonly historyId?: string }>();
  const tokens = new Set<string>();
  let token = pageToken;
  do {
    if (token) {
      if (tokens.has(token)) throw new Error("Repeated Gmail page token");
      tokens.add(token);
    }
    const page = await listThreads(
      {
        ...threadListQuery(view),
        maxResults: Math.min(500, limit - ids.size),
        ...(token ? { pageToken: token } : {}),
      },
      signal,
      priority,
    );
    signal.throwIfAborted();
    if (started !== version) return;
    for (const row of page.threads ?? []) ids.set(row.id, row);
    token = page.nextPageToken;
    if (!page.threads?.length || limit <= 25) break;
  } while (token && ids.size < limit);
  const listing = [...ids.values()];
  const folder = excludedFolder(view);
  const known = folder ? new Map(previous?.threads.map((row) => [row.id, row])) : summaries;
  const cached = new Map<string, ThreadSummary>();
  for (const { id, historyId } of listing) {
    const row = known.get(id);
    if (historyId && historyId === row?.historyId) {
      cached.set(id, row);
      recordSummaryHit("memory");
    }
  }
  const activeDisk = folder ? undefined : disk;
  const checkedDisk = activeDisk !== undefined;
  if (activeDisk) {
    await Promise.all(
      listing.map(async ({ id, historyId }) => {
        if (!historyId || cached.has(id)) return;
        const row = await activeDisk.summary(id).catch(() => undefined);
        if (row && row.historyId === historyId) {
          cached.set(id, row);
          if (started === version) rememberSummary(row);
          recordSummaryHit("disk");
        }
      }),
    );
    signal.throwIfAborted();
    if (started !== version) return;
  }
  const patched = await changedLabels(
    pageToken || restart ? undefined : previous?.verifiedHistoryId,
    listing.filter((row) => !cached.has(row.id)),
    new Map(previous?.threads.map((row) => [row.id, row])),
    signal,
    priority,
  );
  signal.throwIfAborted();
  if (started !== version) return;
  for (const [id, row] of patched) {
    cached.set(id, row);
    recordSummaryHit("history");
  }
  // When a cleanup replaces the entire window, start a new page instead of fetching
  // hundreds of unseen conversations before anything can render.
  if (limit > 25 && listing.length - cached.size > 25) {
    return loadPage(email, view, read, undefined, true);
  }
  const threads = await mapLimit(listing, 4, async (thread) => {
    signal.throwIfAborted();
    const row = cached.get(thread.id);
    if (!row) return readSummary(email, thread, signal, folder, priority, checkedDisk);
    if (!folder && started === version && patched.has(row.id)) rememberSummary(row);
    return row;
  });
  signal.throwIfAborted();
  return {
    view,
    threads: threads.map(withPending).filter((summary) => belongsInView(view, summary.labelIds)),
    nextPageToken: token,
  };
}

async function refreshList(
  email: string,
  view: MailView,
  historyId: string,
  read: MailRead,
): Promise<void> {
  const previous = readThreadList(email, view);
  for (const thread of excludedFolder(view) ? [] : (previous?.threads ?? [])) {
    if (thread.itemIds === undefined || summaries.has(thread.id)) continue;
    if (thread.labelIds.includes("DRAFT") && !thread.draftMessageId) continue;
    rememberSummary(thread);
  }
  const started = version;
  const fresh = await loadPage(email, view, read);
  const current = readThreadList(email, view);
  if (!fresh || started !== version) {
    if (!current && [...watched].some((open) => JSON.stringify(open) === JSON.stringify(view))) {
      await refreshList(email, view, historyId, read);
    }
    return;
  }
  if (current !== previous && current) {
    const freshRevisions = new Map(fresh.threads.map((row) => [row.id, row.historyId]));
    const pagedForward =
      !restoredPages.has(current) && current.threads.length > (previous?.threads.length ?? 0);
    const newerRows = current.threads.some((row) =>
      newerRevision(row.historyId, freshRevisions.get(row.id) ?? historyId),
    );
    if (pagedForward || newerRows) return refreshList(email, view, historyId, read);
  }
  const next = verifiedPage(current, { ...fresh, verifiedHistoryId: historyId }, Date.now());
  if (next !== current) {
    writeThreadList(email, next);
    void disk?.savePage(next).catch(() => undefined);
  }
}

async function syncCounts(
  email: string,
  historyId: string,
  counted: readonly string[],
  signal: AbortSignal,
) {
  const started = version;
  const counts = new Map<string, Awaited<ReturnType<typeof countUnreadThreads>>>();
  let failure: unknown;
  await mapLimit(counted, 2, async (id) => {
    signal.throwIfAborted();
    if (started !== version) return;
    if (id !== "INBOX" && !watched.size) throw new DOMException("Mail closed", "AbortError");
    try {
      counts.set(id, await countUnreadThreads(id, signal, "background"));
    } catch (error) {
      if (needsGmailConnection(error)) throw error;
      failure = error;
    }
  });
  signal.throwIfAborted();
  if (started !== version) return;
  // A deleted label or a transient error must not suppress valid counts for the other folders.
  if (counts.size)
    updateMailFolders(email, (current) => ({
      ...current,
      ...(counts.has("INBOX") ? { inboxHistoryId: historyId } : {}),
      unread: new Map([...current.unread, ...counts]),
    }));
  if (failure) throw failure;
}

/** Loads labels, then unread counts for Inbox, Spam and user labels. */
async function syncFolders(email: string, historyId: string) {
  const signal = mailboxSignal();
  const started = version;
  const all = await listLabels(signal, "background");
  signal.throwIfAborted();
  if (started !== version) return;
  const labels = new Map(all.map((label) => [label.id, label]));
  updateMailFolders(email, (current) => ({
    ...current,
    labels,
    unread: new Map([...current.unread].filter(([id]) => labels.has(id))),
  }));
  const counted = [
    ...["INBOX", "SPAM"].filter((id) => labels.has(id)),
    ...userLabelsForList(all).map((label) => label.id),
  ];
  await syncCounts(email, historyId, counted, signal);
  if (started === version && watched.size) foldersReadAt = Date.now();
}

/** Runs `run` unless `key` was read at `historyId`; callers at the same moment share one run. */
async function unlessCurrent(
  key: string,
  historyId: string,
  force: boolean,
  run: (read: MailRead) => Promise<void>,
  priority?: MailPriority,
): Promise<void> {
  const synced = syncedAt.get(key);
  if (!force && synced && !newerRevision(historyId, synced)) return;
  const signal = mailboxSignal();
  const running = inFlight.get(key);
  if (running) {
    if (
      running.version === version &&
      (running.historyId === historyId || (!force && newerRevision(running.historyId, historyId)))
    ) {
      if (priority === "interactive") promoteTitlecatRequests(running.signal);
      return running.result;
    }
    await running.result.catch(() => undefined);
    signal.throwIfAborted();
    return unlessCurrent(key, historyId, force, run, priority);
  }
  const started = version;
  const read = { signal: priority ? AbortSignal.any([signal]) : signal, priority };
  const result = run(read)
    .then(() => {
      if (!signal.aborted && started === version) syncedAt.set(key, historyId);
    })
    .catch((error: unknown) => failedRead(signal, error))
    .finally(() => {
      if (!signal.aborted) inFlight.delete(key);
    });
  inFlight.set(key, { historyId, version: started, result, signal: read.signal });
  return result;
}

/**
 * Brings a view's loaded pages and the folder counts up to date, skipping what hasn't changed since
 * it was last read unless `force`. Resolves to the account's address.
 */
export async function refreshMailView(view: MailView, force = false) {
  const account = await currentMailbox("interactive", force);
  if (startupProfile && startupProfile !== "pending" && startupProfile.profile === account)
    startupProfile = undefined;
  return syncView(account, view, "visible", force);
}

// Fetching metadata for 150 conversations in unopened folders can exhaust the minute's Gmail quota.
async function syncView(
  account: MailboxProfile,
  view: MailView,
  mode: "visible" | "background" | "drafts",
  force = false,
) {
  const { email, historyId } = account;
  account.signal.throwIfAborted();
  if (readMailAccount() !== email) return email;
  const priority = mode === "visible" ? "interactive" : "background";
  const list = unlessCurrent(
    `list:${email}:${JSON.stringify(view)}`,
    historyId,
    force || !readThreadList(email, view),
    (read) => refreshList(email, view, historyId, read),
    priority,
  );
  // Label edits already patch counts. Don't recount every folder on every Gmail push.
  const folders =
    (mode === "visible" || (mode === "background" && refreshBackgroundFolders())) &&
    unlessCurrent(`folders:${email}`, historyId, force, () => syncFolders(email, historyId)).catch(
      () => undefined,
    );
  await list;
  await folders;
  return email;
}

/** Combine adjacent changes to one conversation until the previous write finishes. An edit
 * to another thread is an ordering barrier. Gmail only receives the final intent per label. */
export function changeThreadLabels(threadId: string, change: Parameters<typeof modifyThread>[1]) {
  const signal = mailboxSignal();
  if (queuedLabels?.threadId !== threadId) {
    const group = {
      threadId,
      labels: new Map<string, boolean>(),
      calls: [] as PromiseWithResolvers<void>[],
    };
    queuedLabels = group;
    labelWrites = labelWrites.then(async () => {
      if (queuedLabels === group) queuedLabels = undefined;
      try {
        signal.throwIfAborted();
        const add: string[] = [];
        const remove: string[] = [];
        for (const [label, enabled] of group.labels) (enabled ? add : remove).push(label);
        await modifyThread(
          threadId,
          {
            ...(add.length ? { addLabelIds: add } : {}),
            ...(remove.length ? { removeLabelIds: remove } : {}),
          },
          signal,
        );
        signal.throwIfAborted();
        for (const call of group.calls) call.resolve();
      } catch (error) {
        if (!signal.aborted && needsGmailConnection(error)) dropPersonalMailbox();
        // Roll back dependent optimistic changes in reverse order.
        for (const call of group.calls.reverse()) call.reject(error);
      }
    });
  }
  for (const id of change.removeLabelIds ?? []) queuedLabels.labels.set(id, false);
  for (const id of change.addLabelIds ?? []) queuedLabels.labels.set(id, true);
  const call = Promise.withResolvers<void>();
  queuedLabels.calls.push(call);
  return call.promise;
}

/** A completed mutation can overtake a list read, even at the same Gmail history ID. */
export function invalidateMailSync(threadId?: string) {
  version++;
  startupProfile = undefined;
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
  const initial = readThreadList(email, view);
  const token = initial?.nextPageToken;
  if (!token) return;
  const next = await loadPage(
    email,
    view,
    { signal: mailboxSignal(), priority: "interactive" },
    token,
  );
  const latest = readThreadList(email, view);
  if (
    !next ||
    started !== version ||
    latest?.nextPageToken !== token ||
    latest.verifiedHistoryId !== initial?.verifiedHistoryId
  )
    return;
  const seen = new Set(latest.threads.map((thread) => thread.id));
  writeThreadList(email, {
    ...latest,
    threads: [...latest.threads, ...next.threads.filter((thread) => !seen.has(thread.id))],
    nextPageToken: next.nextPageToken,
  });
}

function readDiskBody(threadId: string) {
  const store = disk;
  if (!store) return Promise.resolve(undefined);
  const existing = diskReads.get(threadId);
  if (existing) return existing;
  const read = store
    .read(threadId)
    .catch(() => undefined)
    .finally(() => {
      if (diskReads.get(threadId) === read) diskReads.delete(threadId);
    });
  diskReads.set(threadId, read);
  return read;
}

async function warmBody(email: string, row: ThreadSummary, signal: AbortSignal, opened: boolean) {
  if (!disk || disk.email !== email || !row.historyId || row.labelIds.includes("DRAFT")) return;
  const store = disk;
  const generation = cacheGeneration;
  const revision = summaries.get(row.id)?.historyId;
  if (revision && newerRevision(revision, row.historyId)) return;
  const cached = await readDiskBody(row.id);
  signal.throwIfAborted();
  if (
    disk !== store ||
    readMailAccount() !== email ||
    !cached?.complete ||
    row.historyId !== cached.thread.historyId ||
    generation !== cacheGeneration ||
    revision !== summaries.get(row.id)?.historyId
  )
    return;
  const current = readThreadBody(email, row.id);
  if (current && !newerRevision(row.historyId, current.historyId ?? "")) return current;
  const thread = bodyWithPending(cached.thread);
  writeThreadBody(email, thread);
  if (
    opened &&
    cached.thread.messages?.some(
      (message) => Number(message.internalDate) <= Date.now() - 7 * 86_400_000,
    )
  )
    void store.save(cached.thread, true).catch(() => undefined);
  return thread;
}

/** A complete, matching conversation is immediately readable. Attaching mail and opening a
 * draft always take the membership-checked path, even if a recent copy is already on disk. */
export async function openReaderThread(
  email: string,
  threadId: string,
  row: ThreadSummary | undefined,
  signal: AbortSignal,
) {
  const current = AbortSignal.any([mailboxSignal(), signal]);
  current.throwIfAborted();
  if (row?.id === threadId) {
    const existing = readThreadBody(email, threadId);
    const cached = await warmBody(email, row, current, true);
    if (cached) {
      recordReaderOpen(cached === existing ? "memory" : "disk");
      return cached;
    }
  }
  recordReaderOpen("network");
  return loadThreadBody(email, threadId, current);
}

function startBodyRead(key: string, email: string, threadId: string, background: boolean) {
  const controller = new AbortController();
  const signal = AbortSignal.any([mailboxSignal(), controller.signal]);
  const readers = new Set<{ onProgress: ThreadProgress | undefined; speculative: boolean }>();
  const report: ThreadProgress = (loaded, total) => {
    for (const reader of readers) reader.onProgress?.(loaded, total);
  };
  const read = async () => {
    // On startup the list can show the previous Google account while its profile is being checked.
    if (profileRequest) {
      await profileRequest.result;
      signal.throwIfAborted();
    }
    const cached = readThreadBody(email, threadId);
    const previous = cached ?? (disk ? (await readDiskBody(threadId))?.thread : undefined);
    signal.throwIfAborted();
    const drafts = draftVersion;
    const started = summaries.get(threadId)?.historyId;
    const speculative = () =>
      readers.size ? !Array.from(readers).some((reader) => !reader.speculative) : background;
    let thread = await getThread(threadId, signal, previous, report, speculative);
    signal.throwIfAborted();
    const latest = summaries.get(threadId)?.historyId;
    if (drafts !== draftVersion || (latest && latest !== started && latest !== thread.historyId)) {
      thread = await getThread(threadId, signal, thread, report, speculative);
      signal.throwIfAborted();
    }
    if (readMailAccount() !== email) throw new DOMException("Mailbox changed", "AbortError");
    const result = bodyWithPending(thread);
    if (result !== cached) writeThreadBody(email, result);
    if (result !== previous || !speculative())
      void disk?.save(thread, !speculative()).catch(() => undefined);
    return result;
  };
  const result = read()
    .catch((error: unknown) => {
      if (!signal.aborted && titlecatProviderStatus(error) === 404) {
        forgetThreads(email, new Set([threadId]));
        summaries.delete(threadId);
        void disk?.remove(threadId).catch(() => undefined);
      }
      return failedRead(signal, error);
    })
    .finally(() => {
      if (bodyReads.get(key)?.controller === controller) bodyReads.delete(key);
      controller.abort();
    });
  return { controller, signal, readers, result };
}

/** Reader, inbox prefetch and Add to thread share a read until the last caller leaves. */
export async function loadThreadBody(
  email: string,
  threadId: string,
  signal?: AbortSignal,
  onProgress?: ThreadProgress,
  speculative = false,
): Promise<GmailThread> {
  const current = signal ? AbortSignal.any([mailboxSignal(), signal]) : mailboxSignal();
  current.throwIfAborted();
  if (readMailAccount() !== email) throw new DOMException("Mailbox changed", "AbortError");
  const key = JSON.stringify([email, threadId]);
  const read = bodyReads.get(key) ?? startBodyRead(key, email, threadId, speculative);
  bodyReads.set(key, read);
  const reader = { onProgress, speculative };
  read.readers.add(reader);
  if (!speculative) promoteTitlecatRequests(read.signal);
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

/** Read ahead in the visible folder or search. Leave request slots for the reader and other apps. */
export async function prefetchMailView(
  email: string,
  threads: readonly ThreadSummary[],
  selected: string | undefined,
  signal: AbortSignal,
) {
  const index = selected ? threads.findIndex((thread) => thread.id === selected) : -1;
  const start = Math.max(0, index - 1);
  const ahead = threads.slice(start, start + PREFETCHED_THREADS);
  if (index >= 1 && ahead.length > 2) {
    // When paging, put the next conversation ahead of the previous one.
    ahead.unshift(...ahead.splice(2, 1));
  }
  await mapLimit(ahead, 2, async (thread) => {
    if (signal.aborted || readMailAccount() !== email || thread.id === selected) return;
    const cached = readThreadBody(email, thread.id);
    if (cached && (!thread.historyId || cached.historyId === thread.historyId)) return;
    if (disk) {
      const warmed = await warmBody(email, thread, signal, false).catch(() => undefined);
      if (warmed || signal.aborted || readMailAccount() !== email) return;
    }
    if (cacheRequest || thread.labelIds.includes("DRAFT") || !canPrefetchMail()) return;
    // A folder switch or optimistic update must not restart a whole window of expensive full reads.
    const now = Date.now();
    while (readAheadStarts.length && readAheadStarts[0]! <= now - 60_000) readAheadStarts.shift();
    if (readAheadStarts.length >= PREFETCHED_THREADS) return;
    readAheadStarts.push(now);
    await loadThreadBody(email, thread.id, signal, undefined, true).catch(() => undefined);
  });
}

/** Keeps `view` refreshing with the inbox while the Mail page shows it. */
export function watchMailView(view: MailView) {
  watched.add(view);
  return () => {
    watched.delete(view);
  };
}

function refreshBackgroundFolders() {
  return watched.size > 0 && (foldersReadAt === undefined || Date.now() - foldersReadAt >= 60_000);
}

/** Only the inbox badge needs background refresh. Open folders revalidate on demand. */
export async function syncMailInBackground(historyId?: string) {
  const started = mailboxSignal();
  const known = readMailAccount();
  const mailbox =
    historyId !== undefined && known !== undefined
      ? { email: known, historyId, signal: started }
      : await currentMailbox("background", false);
  const views = new Map([...watched].map((view) => [JSON.stringify(view), view]));
  views.set(JSON.stringify(INBOX), INBOX);
  const { signal } = mailbox;
  const inboxOnly = !refreshBackgroundFolders();
  await Promise.all([...views.values()].map((view) => syncView(mailbox, view, "background")));
  signal.throwIfAborted();
  const { email, historyId: revision } = mailbox;
  if (inboxOnly) {
    const counted = new Set<string>();
    const inbox = readThreadList(email, INBOX);
    if (
      inbox?.nextPageToken &&
      (watched.size > 0 || !inbox.threads.some((row) => isUnread(row.labelIds)))
    ) {
      counted.add("INBOX");
    }
    const folders = readMailFolders();
    if (watched.size && folders?.email === email) {
      // Clear existing user-label badges promptly even if a bulk cleanup touched no inbox rows.
      for (const [id, value] of folders.unread) {
        if (value.count > 0 && folders.labels?.get(id)?.type === "user") counted.add(id);
      }
    }
    if (counted.size) {
      await unlessCurrent("badges:" + email, revision, false, () =>
        syncCounts(email, revision, [...counted], signal),
      );
    }
  }
}
