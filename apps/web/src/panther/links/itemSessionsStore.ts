import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { toastManager } from "../../components/ui/toast";
import {
  isPrivateItemSession,
  confirmThreadPrivate,
  onVisibilityChange,
  privateThreads,
  retryPrivateMarkers,
} from "../capture/threadVisibility";
import { onAccountChange } from "../connections/accountChanges";
import { sessionItemGroup } from "./sessionItems";
import type { LiveEvent } from "../liveEvents";
import { SLACK_MESSAGE_ID, slackMessageId } from "../slack/slackLogic";
import { slackAccountSignal } from "../slack/slackStore";
import { onCheckpointChange } from "../team-sessions/teamSessionsApi";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { isTitlecatSignedIn, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { activityItem, type ItemRef } from "./itemRef";
import {
  deleteItemSession,
  fetchMySessions,
  type ItemSession,
  MAX_QUERY_IDS,
  MAX_SESSION_ITEMS,
  putItemSession,
  queryItemSessions,
  type SessionReport,
  type SessionStatus,
} from "./itemSessionsApi";

// Who works on which item, as the TitleCat admin server tracks it. Items on screen are queried in
// batches and refetched when the change feed names them; this device's own linked sessions are
// kept here too, so the reporter and the session panel share one copy of what the server holds.

const PRESENCE_TTL = 180_000;
const LINK_REUSE_MS = 15_000;
const MAX_RECENT_LINKS = 240;
const MAX_PRELOADS = 8;
// Retry a skipped check promptly, then allow TitleCat's 15-second Slack cache to expire.
const VERIFICATION_RETRY_MS = [300, 15_000] as const;
const EMPTY: ReadonlyArray<ItemSession> = [];

const listeners = new Set<() => void>();
function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Until the endpoints are deployed they answer 404; presence then stays hidden without errors.
let unavailable = false;

function noteFailure(error: unknown) {
  if (titlecatErrorStatus(error) !== 404 || unavailable) return;
  unavailable = true;
  results.clear();
  verifiedUntil.clear();
  for (const id of verificationRetries.keys()) stopVerificationRetry(id);
  notify();
}

const results = new Map<string, ReadonlyArray<ItemSession>>();
const held = new Map<string, number>();
const preloads = new Map<string, () => void>();
const verifiedUntil = new Map<string, number>();
const deletedSlack = new Set<string>();
const verificationRetries = new Map<
  string,
  { expected: number; attempt: number; timer: ReturnType<typeof setTimeout> | null }
>();
let slackAccount: AbortSignal | undefined;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let lastRefresh = 0;

function isCurrent(epoch: number) {
  return epoch === titlecatSessionEpoch() && isTitlecatSignedIn();
}

// A teammate can close Panther without sending idle. Recheck only visible items as their
// last heartbeat expires, and drop expired activity locally even if the request fails.
function expireActivity(recheck = false) {
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  const now = Date.now();
  let next = Infinity;
  const expired: string[] = [];
  for (const [id, until] of verifiedUntil) {
    if (until <= now) invalidateReuse(id);
    else next = Math.min(next, until);
  }
  for (const [id, sessions] of results) {
    let stale = false;
    const updated = sessions.map((session) => {
      if (session.status === "idle") return session;
      const expiresAt = Date.parse(session.updatedAt) + PRESENCE_TTL;
      if (expiresAt > now) {
        next = Math.min(next, expiresAt);
        return session;
      }
      stale = true;
      return { ...session, status: "idle", settled: false };
    });
    if (stale) {
      results.set(id, updated);
      expired.push(id);
    }
  }
  expiryTimer =
    next === Infinity
      ? null
      : setTimeout(() => expireActivity(true), Math.min(PRESENCE_TTL, next - now));
  if (recheck && expired.length > 0) {
    refetch(expired);
    notify();
  }
}

// A directory or mailbox permission check must not hold up the current Slack viewport.
function queryBatch(delay: number) {
  const due = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = Promise.resolve();
  let lifetime = new AbortController();
  return {
    due,
    add(id: string) {
      due.add(id);
      if (timer !== null) return;
      const epoch = titlecatSessionEpoch();
      const { signal } = lifetime;
      timer = setTimeout(() => {
        timer = null;
        running = running.then(() => {
          if (isCurrent(epoch) && !signal.aborted) return runQueries(epoch, due, signal);
        });
      }, delay);
    },
    reset() {
      lifetime.abort();
      lifetime = new AbortController();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      running = Promise.resolve();
      due.clear();
    },
  };
}

const queries = queryBatch(32);
const slackQueries = queryBatch(32);
const batchFor = (id: string) => (SLACK_MESSAGE_ID.test(id) ? slackQueries : queries);

function stopVerificationRetry(id: string) {
  const retry = verificationRetries.get(id);
  if (retry?.timer != null) clearTimeout(retry.timer);
  verificationRetries.delete(id);
}

function retryOmittedLinks(id: string, count: number) {
  const pending = verificationRetries.get(id);
  const expected = pending?.expected ?? results.get(id)?.length ?? 0;
  if (count >= expected) {
    stopVerificationRetry(id);
    return;
  }
  if (pending?.timer != null) return;
  const attempt = pending?.attempt ?? 0;
  const delay = VERIFICATION_RETRY_MS[attempt];
  if (delay === undefined) {
    stopVerificationRetry(id);
    return;
  }
  const progress = { expected, attempt: attempt + 1 };
  const timer = setTimeout(() => {
    verificationRetries.set(id, { ...progress, timer: null });
    refetch([id]);
  }, delay);
  verificationRetries.set(id, { ...progress, timer });
}

function watchSlackAccount() {
  const account = slackAccountSignal();
  if (account === slackAccount) return;
  slackAccount = account;
  account.addEventListener(
    "abort",
    () => {
      slackQueries.reset();
      deletedSlack.clear();
      for (const id of verificationRetries.keys()) {
        if (SLACK_MESSAGE_ID.test(id)) stopVerificationRetry(id);
      }
      for (const id of results.keys()) {
        if (SLACK_MESSAGE_ID.test(id)) {
          verifiedUntil.delete(id);
          results.delete(id);
        }
      }
      for (const [id, release] of preloads) {
        if (SLACK_MESSAGE_ID.test(id)) release();
      }
      notify();
    },
    { once: true },
  );
}

function invalidateReuse(id: string) {
  verifiedUntil.delete(id);
  if (!held.has(id)) results.delete(id);
}

function rememberVerified(id: string, until: number) {
  verifiedUntil.delete(id);
  if (!results.get(id)?.length || until <= Date.now()) return;
  verifiedUntil.set(id, until);
  if (verifiedUntil.size > MAX_RECENT_LINKS) invalidateReuse(verifiedUntil.keys().next().value!);
}

onAccountChange((source) => {
  if (source !== "google") return;
  queries.reset();
  for (const id of verificationRetries.keys()) {
    if (id.startsWith("email:") || id.startsWith("shared-mail:")) stopVerificationRetry(id);
  }
  for (const id of results.keys()) {
    if (id.startsWith("email:") || id.startsWith("shared-mail:")) {
      verifiedUntil.delete(id);
      results.delete(id);
    }
  }
  refetch([...held.keys()].filter((id) => batchFor(id) === queries));
  notify();
});

function ownKey(session: ItemSession) {
  const { mine, environmentId, threadId } = session;
  return mine && environmentId && threadId
    ? scopedThreadKey(sessionRef({ environmentId, threadId }))
    : null;
}

function withLocalActivity(session: ItemSession, key: string | null) {
  if (!key) return session;
  const status = liveStatuses.get(key);
  if (!status) return session;
  const settled = settledThreads.has(key);
  if (status === session.status && settled === !!session.settled) return session;
  return {
    ...session,
    status,
    settled,
    updatedAt:
      status !== "idle" && session.status === "idle" ? new Date().toISOString() : session.updatedAt,
  };
}

function* sessionQueryChunks(ids: readonly string[]) {
  const slack = SLACK_MESSAGE_ID.test(ids[0]!);
  const limited = slack ? ids : ids.filter((id) => id.startsWith("email:"));
  const limit = slack ? 8 : 12;
  const searchSize = (id: string) => id.length - "email:".length + "rfc822msgid:<>".length;
  const exceedsBudget =
    limited.length > limit ||
    (!slack && limited.reduce((size, id) => size + searchSize(id), 0) > 1200);
  // TitleCat may skip proofs beyond its Slack and Gmail budgets. Keep renewals separate
  // from large discovery batches so a visible link never competes for those checks.
  const renewals = new Set(
    exceedsBudget
      ? limited.filter((id) => results.get(id)?.length || verificationRetries.has(id))
      : [],
  );
  let chunk: string[] = [];
  let chars = 0;
  for (const id of renewals) {
    const size = slack ? 0 : searchSize(id);
    if (chunk.length === limit || chars + size > 1200) {
      yield chunk;
      chunk = [];
      chars = 0;
    }
    chunk.push(id);
    chars += size;
  }
  if (chunk.length) yield chunk;
  const remaining = ids.filter((id) => !renewals.has(id));
  for (let start = 0; start < remaining.length; start += MAX_QUERY_IDS) {
    yield remaining.slice(start, start + MAX_QUERY_IDS);
  }
}

async function runQueries(epoch: number, due: Set<string>, signal: AbortSignal) {
  const ids = [...due].filter((id) => held.has(id));
  due.clear();
  if (ids.length === 0 || unavailable || !isTitlecatSignedIn()) return;
  const remaining = new Set(ids);
  for (const group of sessionQueryChunks(ids)) {
    if (!isCurrent(epoch) || signal.aborted || unavailable) return;
    const chunk = group.filter((id) => held.has(id) && !due.has(id) && !deletedSlack.has(id));
    if (!chunk.length) continue;
    try {
      const until = Date.now() + LINK_REUSE_MS;
      const sessions = await queryItemSessions(chunk, signal);
      if (!isCurrent(epoch) || signal.aborted || unavailable) return;
      const byId = new Map<string, ItemSession[]>(chunk.map((id) => [id, []]));
      for (const session of sessions) {
        const key = ownKey(session);
        const local = key ? mine.get(key) : undefined;
        if (session.private || local?.private || (key && deletedThreads.has(key))) continue;
        const pending = key && writes.has(key);
        const row = withLocalActivity(session, key);
        for (const { id } of session.items) {
          if (pending && !local?.items.some((item) => item.id === id)) continue;
          byId.get(id)?.push(row);
        }
      }
      for (const [id, linked] of byId) {
        remaining.delete(id);
        // A newer notice during this read can be a revocation. The queued read owns the result.
        if (!held.has(id) || due.has(id) || deletedSlack.has(id)) continue;
        retryOmittedLinks(id, linked.length);
        results.set(id, linked.length === 0 ? EMPTY : linked);
        rememberVerified(id, until);
        preloads.get(id)?.();
      }
    } catch (error) {
      if (!isCurrent(epoch) || signal.aborted) return;
      // Do not retain a checkpoint when we cannot verify the viewer's access.
      const status = titlecatErrorStatus(error);
      if (status === 403 || status === 401) {
        for (const id of verificationRetries.keys()) stopVerificationRetry(id);
        results.clear();
        verifiedUntil.clear();
      } else {
        for (const id of remaining) {
          if (due.has(id) || !held.has(id) || deletedSlack.has(id)) continue;
          if (status === null || status === 429 || status >= 500) retryOmittedLinks(id, 0);
          else stopVerificationRetry(id);
          verifiedUntil.delete(id);
          results.delete(id);
        }
      }
      lastRefresh = 0;
      noteFailure(error);
      expireActivity();
      notify();
      return;
    }
    expireActivity();
    notify();
  }
}

function refetch(ids: Iterable<string>) {
  for (const id of ids) {
    if (verifiedUntil.has(id)) invalidateReuse(id);
    if (held.has(id) && !deletedSlack.has(id)) batchFor(id).add(id);
  }
}

function refreshVisible() {
  lastRefresh = Date.now();
  for (const id of verifiedUntil.keys()) invalidateReuse(id);
  refetch(held.keys());
}

onCheckpointChange((checkpointId) => {
  if (checkpointId) {
    for (const [id, rows] of results) {
      const visible = rows.filter((row) => row.sharedSessionId !== checkpointId);
      if (visible.length !== rows.length) results.set(id, visible.length ? visible : EMPTY);
    }
    notify();
  }
  refreshVisible();
});

export function holdItem(id: string) {
  if (!held.size) lastRefresh = Date.now();
  held.set(id, (held.get(id) ?? 0) + 1);
  const batch = batchFor(id);
  if (held.get(id) === 1 && !deletedSlack.has(id)) {
    if (batch === slackQueries) watchSlackAccount();
    if ((verifiedUntil.get(id) ?? 0) <= Date.now()) results.delete(id);
    batch.add(id);
  }
  return () => {
    const count = (held.get(id) ?? 1) - 1;
    if (count > 0) held.set(id, count);
    else {
      held.delete(id);
      batch.due.delete(id);
      stopVerificationRetry(id);
      if ((verifiedUntil.get(id) ?? 0) <= Date.now()) results.delete(id);
    }
  };
}

/** Starts the same permission-checked lookup while a destination is opening. */
export function preloadItemSession(id: string) {
  if (!isTitlecatSignedIn() || unavailable || held.has(id) || deletedSlack.has(id)) return;
  if ((verifiedUntil.get(id) ?? 0) > Date.now()) return;
  if (preloads.size >= MAX_PRELOADS) preloads.values().next().value?.();
  const release = holdItem(id);
  const finish = () => {
    preloads.delete(id);
    clearTimeout(timer);
    release();
  };
  const timer = setTimeout(finish, LINK_REUSE_MS);
  preloads.set(id, finish);
}

export function readItemSessions(id: string | null): ReadonlyArray<ItemSession> {
  if (id === null || unavailable) return EMPTY;
  return held.has(id) || (verifiedUntil.get(id) ?? 0) > Date.now()
    ? (results.get(id) ?? EMPTY)
    : EMPTY;
}

export type ItemSessionIds = string | readonly string[] | null;

function sessionSnapshot(ids: ItemSessionIds) {
  if (typeof ids === "string" || ids === null) return () => readItemSessions(ids);
  if (ids.length === 1) return () => readItemSessions(ids[0]!);
  let previous: ReadonlyArray<ReadonlyArray<ItemSession>> = [];
  let snapshot = EMPTY;
  return () => {
    if (ids.every((id, i) => previous[i] === readItemSessions(id))) return snapshot;
    previous = ids.map(readItemSessions);
    const sessions = new Map<string | ItemSession, ItemSession>();
    for (const rows of previous) {
      for (const row of rows) {
        // The same query shares a row object even when a teammate's thread ID is withheld.
        const key = ownKey(row) ?? row.publicThreadId ?? row.sharedSessionId ?? row;
        const existing = sessions.get(key);
        if (!existing || row.updatedAt > existing.updatedAt) sessions.set(key, row);
      }
    }
    snapshot = sessions.size ? [...sessions.values()] : EMPTY;
    return snapshot;
  };
}

/** Multiple independently authorized IDs may point to the same linked thread. */
export function useItemSessions(id: ItemSessionIds): ReadonlyArray<ItemSession> {
  const single = typeof id === "string" ? id : null;
  // IDs are printable ASCII without spaces. Equal selections must keep their subscriptions.
  const group = id !== null && typeof id !== "string" ? id.join(" ") : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the item with the batched presence query while it is on screen
  useEffect(() => {
    if (single !== null) return holdItem(single);
    if (!group) return;
    const releases = group.split(" ").map(holdItem);
    return () => {
      for (const release of releases) release();
    };
  }, [single, group]);
  return useSyncExternalStore(subscribe, sessionSnapshot(id));
}

export type MySession = SessionReport;
let mine: ReadonlyMap<string, MySession> = new Map();
// An explicit unlink wins over a late lookup or the agent reading that same item again.
const unlinked = new Map<string, Set<string>>();
let liveStatuses: ReadonlyMap<string, SessionStatus> = new Map();
let settledThreads: ReadonlySet<string> = new Set();
let deletedThreads: ReadonlySet<string> = new Set();
let loadingMine: Promise<void> | null = null;
let refreshAfterLoad = false;
let touchedDuringLoad = new Set<string>();

export const sessionRef = (session: {
  readonly environmentId: string;
  readonly threadId: string;
}) => scopeThreadRef(EnvironmentId.make(session.environmentId), ThreadId.make(session.threadId));

export {
  makeItemSessionPrivate,
  isPrivateItemSession,
  isPrivateWithdrawalPending,
  retryPrivateMarkers,
  confirmedTeamShare,
} from "../capture/threadVisibility";

export function readMySessions() {
  return mine;
}

export function useMySessions(): ReadonlyMap<string, MySession> {
  return useSyncExternalStore(subscribe, readMySessions);
}

const asStatus = (status: string): SessionStatus =>
  status === "working" || status === "needs-you" ? status : "idle";

const privateMarker = (ref: ScopedThreadRef): MySession => ({
  environmentId: ref.environmentId,
  threadId: ref.threadId,
  title: "Private thread",
  status: "idle",
  private: true,
  items: [],
});

const RETRY_MS = [1_000, 4_000, 15_000] as const;
interface Write {
  readonly epoch: number;
  readonly ref: ScopedThreadRef;
  action: "edit" | "delete";
  readonly changes: Map<string, { readonly item: ItemRef | null; readonly automatic: boolean }>;
  base: MySession | undefined;
  request: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null;
  retries: number;
}

const writes = new Map<string, Write>();

function stopWrite(key: string) {
  const write = writes.get(key);
  if (!write) return;
  writes.delete(key);
  if (write.timer !== null) clearTimeout(write.timer);
  write.request?.abort();
}

// The owner list projects privacy for legacy archive withdrawals and linked item badges.
const visibilityChanges = new Set<string>();
onVisibilityChange((ref) => {
  const key = scopedThreadKey(ref);
  if (loadingMine) visibilityChanges.add(key);
  if (isPrivateItemSession(ref)) {
    stopWrite(key);
    setLocal(ref, privateMarker(ref));
  } else if (mine.get(key)?.private) {
    setLocal(ref, undefined);
  }
});

function restoreMarkers() {
  const next = new Map<string, MySession>();
  for (const { ref } of privateThreads()) next.set(scopedThreadKey(ref), privateMarker(ref));
  return next;
}

// A query can finish before /mine or the local shell. Reconcile cached links on arrival.
function reconcileLocalRows() {
  let changed = false;
  for (const [id, rows] of results) {
    const visible: ItemSession[] = [];
    for (const row of rows) {
      const key = ownKey(row);
      if (key && (mine.get(key)?.private || deletedThreads.has(key))) continue;
      visible.push(withLocalActivity(row, key));
    }
    if (visible.length === rows.length && visible.every((row, i) => row === rows[i])) continue;
    results.set(id, visible.length ? visible : EMPTY);
    changed = true;
  }
  return changed;
}

function sameSession(previous: MySession | undefined, session: MySession | undefined) {
  return (
    previous === session ||
    (previous &&
      session &&
      previous.private === session.private &&
      previous.status === session.status &&
      previous.items.length === session.items.length &&
      previous.items.every((item, index) => {
        const next = session.items[index];
        return (
          item.id === next?.id &&
          item.kind === next.kind &&
          item.title === next.title &&
          item.url === next.url &&
          item.slackRootId === next.slackRootId
        );
      }))
  );
}

function setLocal(ref: ScopedThreadRef, session: MySession | undefined) {
  const key = scopedThreadKey(ref);
  if (loadingMine) touchedDuringLoad.add(key);
  const previous = mine.get(key) ?? writes.get(key)?.base;
  // A private receipt must wake subscribers even if the local choice hasn’t changed.
  if (!session?.private && sameSession(previous, session)) return;
  const next = new Map(mine);
  if (session) next.set(key, session);
  else next.delete(key);
  mine = next;
  if (session?.private) {
    reconcileLocalRows();
  }
  let activated = false;
  for (const { id } of previous?.items ?? []) {
    const current = results.get(id);
    if (!current) continue;
    const updated = current.flatMap((row) => {
      if (!row.mine || row.threadId !== ref.threadId || row.environmentId !== ref.environmentId)
        return [row];
      if (!session?.items.some((item) => item.id === id)) return [];
      const active = row.status === "idle" && session.status !== "idle";
      if (active) activated = true;
      return [
        {
          ...row,
          title: session.title,
          status: session.status,
          items: session.items,
          updatedAt: active ? new Date().toISOString() : row.updatedAt,
        },
      ];
    });
    results.set(id, updated.length ? updated : EMPTY);
  }
  if (activated) expireActivity();
  notify();
}

/** Refresh agent-created links without letting a read started before an edit undo its receipt. */
export function loadMySessions(): Promise<void> {
  if (unavailable || !isTitlecatSignedIn()) return Promise.resolve();
  if (loadingMine) return loadingMine;
  const epoch = titlecatSessionEpoch();
  visibilityChanges.clear();
  touchedDuringLoad = new Set(writes.keys());
  loadingMine = fetchMySessions()
    .then(
      (sessions) => {
        if (!isCurrent(epoch)) return;
        const next = new Map<string, MySession>();
        for (const session of sessions) {
          if (session.environmentId === null || session.threadId === null) continue;
          const { environmentId, threadId } = session;
          const ref = sessionRef({ environmentId, threadId });
          const key = scopedThreadKey(ref);
          if (session.private) {
            if (!visibilityChanges.has(key)) confirmThreadPrivate(ref, session.privateVersion);
          } else if (session.items.length) {
            next.set(key, {
              environmentId,
              threadId,
              title: "Linked thread",
              private: false,
              status: asStatus(session.status),
              items: session.items,
            });
          }
        }
        for (const key of touchedDuringLoad) {
          const local = mine.get(key);
          if (local) next.set(key, local);
          else next.delete(key);
        }
        for (const [key, session] of mine) {
          if (session.private) next.set(key, session);
        }
        mine = next;
        reconcileLocalRows();
        notify();
        reportLiveSessions(liveStatuses, deletedThreads, settledThreads);
      },
      (error: unknown) => {
        if (isCurrent(epoch)) noteFailure(error);
      },
    )
    .finally(() => {
      if (epoch !== titlecatSessionEpoch()) return;
      loadingMine = null;
      if (refreshAfterLoad) {
        refreshAfterLoad = false;
        reloadMineSoon();
      }
    });
  return loadingMine;
}

function begin(
  ref: ScopedThreadRef,
  action: Write["action"],
  base = mine.get(scopedThreadKey(ref)),
): Write {
  const key = scopedThreadKey(ref);
  stopWrite(key);
  const write: Write = {
    epoch: titlecatSessionEpoch(),
    ref,
    action,
    base,
    changes: new Map(),
    request: null,
    timer: null,
    retries: 0,
  };
  writes.set(key, write);
  return write;
}

function publicSession(
  write: Write,
  items: ReadonlyArray<ItemRef>,
  status: SessionStatus,
): MySession | undefined {
  if (items.length === 0) return undefined;
  return {
    environmentId: write.ref.environmentId,
    threadId: write.ref.threadId,
    title: "Linked thread",
    private: false,
    status,
    items,
  };
}

function showPending(write: Write) {
  const key = scopedThreadKey(write.ref);
  const items = new Map(write.base?.items.map((item) => [item.id, item]));
  for (const [id, { item }] of write.changes) {
    if (item) items.set(id, item);
    else items.delete(id);
  }
  setLocal(write.ref, publicSession(write, [...items.values()], liveStatuses.get(key) ?? "idle"));
}

function failed(write: Write) {
  const key = scopedThreadKey(write.ref);
  if (write.action === "edit" && write.changes.size === 0) {
    writes.delete(key);
    return;
  }
  const delay = RETRY_MS[write.retries++];
  if (delay !== undefined) {
    write.timer = setTimeout(() => {
      write.timer = null;
      send(write);
    }, delay);
    return;
  }
  writes.delete(key);
  if (write.action === "edit") {
    setLocal(write.ref, write.base);
    reloadMineSoon();
  }
  toastManager.add({
    type: "error",
    title: "Couldn’t save linked items",
    description: "Refresh the workspace and try again.",
  });
}

function send(write: Write) {
  const key = scopedThreadKey(write.ref);
  const current = () => writes.get(key) === write && isCurrent(write.epoch);
  if (write.request || write.timer !== null || !current()) return;
  const controller = new AbortController();
  write.request = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
  const status = liveStatuses.get(key) ?? "idle";
  const action = write.action;
  const changes = [...write.changes];
  const batch = [
    ...changes.filter(([, change]) => !change.item).slice(0, MAX_SESSION_ITEMS),
    ...changes.filter(([, change]) => change.item).slice(0, MAX_SESSION_ITEMS),
  ];
  const affected = new Set(write.base?.items.map((item) => item.id));
  for (const [id] of batch) affected.add(id);
  void (async () => {
    try {
      if (action === "delete") {
        await deleteItemSession(write.ref.environmentId, write.ref.threadId, signal);
        if (!current()) return;
        writes.delete(key);
        refetch(affected);
        return;
      }
      const result = await putItemSession(
        { ...write.ref, status, private: false },
        batch.flatMap(([, { item }]) => (item ? [item] : [])),
        batch.flatMap(([id, { item }]) => (item ? [] : [id])),
        signal,
        batch.flatMap(([id, change]) => (change.automatic && change.item ? [id] : [])),
      );
      if (!current()) return;
      write.request = null;
      write.retries = 0;
      if (result.private) {
        writes.delete(key);
        confirmThreadPrivate(write.ref);
      } else if (write.action === "delete") {
        send(write);
      } else {
        // A click can reverse an edit in flight. Drop only the exact changes that landed.
        for (const [id, change] of batch) {
          if (write.changes.get(id) === change) write.changes.delete(id);
        }
        for (const item of result.items) affected.add(item.id);
        write.base = publicSession(write, result.items, status);
        const live = liveStatuses.get(key);
        if (write.changes.size || (write.base && live !== undefined && live !== status)) {
          showPending(write);
          send(write);
        } else {
          writes.delete(key);
          setLocal(write.ref, write.base);
        }
      }
      if (batch.length || result.private) refetch(affected);
    } catch {
      if (!current()) return;
      write.request = null;
      if (action !== "delete" && write.action === "delete") send(write);
      else failed(write);
    }
  })();
}

function edit(
  ref: ScopedThreadRef,
  changes: ReadonlyMap<string, ItemRef | null>,
  base?: MySession,
  automatic = false,
) {
  const key = scopedThreadKey(ref);
  if (!isTitlecatSignedIn() || isPrivateItemSession(ref) || deletedThreads.has(key)) return;
  const write = writes.get(key) ?? begin(ref, "edit", base);
  if (write.action !== "edit") return;
  for (const [id, item] of changes) write.changes.set(id, { item, automatic });
  if (write.timer !== null) clearTimeout(write.timer);
  write.timer = null;
  write.retries = 0;
  showPending(write);
  send(write);
}

export function linkItemsToSession(
  ref: ScopedThreadRef,
  items: ReadonlyArray<ItemRef>,
  source: "automatic" | "explicit",
) {
  if (!isTitlecatSignedIn() || isPrivateItemSession(ref)) return;
  const activity = new Map<string, ItemRef>();
  const key = scopedThreadKey(ref);
  const existing = new Map(mine.get(key)?.items.map((item) => [item.id, item]));
  const removed = unlinked.get(key);
  const links = items.map(activityItem).filter((link) => link !== null);
  const hiddenGroups = new Set(links.filter((link) => removed?.has(link.id)).map(sessionItemGroup));
  let available = MAX_SESSION_ITEMS - existing.size;
  for (const link of links) {
    if (activity.has(link.id) || !/^[!-~]{1,300}$/.test(link.id)) continue;
    const group = sessionItemGroup(link);
    if (source === "automatic") {
      if (removed?.has(group) || hiddenGroups.has(group)) continue;
      const previous = existing.get(link.id);
      if (previous) {
        if ((!link.slackRootId || previous.slackRootId) && (!link.url || previous.url)) continue;
      } else {
        if (available < 1) continue;
        available--;
      }
    } else {
      removed?.delete(link.id);
      removed?.delete(group);
    }
    activity.set(link.id, link);
  }
  if (activity.size) edit(ref, activity, undefined, source === "automatic");
}

export function unlinkItemsFromSession(ref: ScopedThreadRef, itemIds: ReadonlyArray<string>) {
  if (!itemIds.length || !isTitlecatSignedIn() || isPrivateItemSession(ref)) return;
  const key = scopedThreadKey(ref);
  const removed = unlinked.get(key) ?? new Set<string>();
  let base = mine.get(key);
  if (!base) {
    for (const id of itemIds) {
      const row = results
        .get(id)
        ?.find(
          (session) =>
            session.mine &&
            session.environmentId === ref.environmentId &&
            session.threadId === ref.threadId,
        );
      if (row && !row.private) {
        base = {
          ...ref,
          title: "Linked thread",
          private: false,
          status: asStatus(row.status),
          items: row.items,
        };
        break;
      }
    }
  }
  const ids = new Set(itemIds);
  const groups = new Set(base?.items.filter((item) => ids.has(item.id)).map(sessionItemGroup));
  for (const item of base?.items ?? []) {
    if (groups.has(sessionItemGroup(item))) ids.add(item.id);
  }
  for (const id of ids) removed.add(id);
  for (const group of groups) removed.add(group);
  unlinked.set(key, removed);
  edit(ref, new Map([...ids].map((id) => [id, null])), base);
}

export function reportLiveSessions(
  visible: ReadonlyMap<string, SessionStatus>,
  deleted: ReadonlySet<string> = new Set(),
  settled: ReadonlySet<string> = new Set(),
) {
  const previous = settledThreads;
  const previousDeleted = deletedThreads;
  const previousVisible = liveStatuses;
  liveStatuses = visible;
  deletedThreads = deleted;
  settledThreads = settled;
  if (!isTitlecatSignedIn()) return;
  for (const key of deleted) forgetSession(key);
  let reconcile = [...deleted].some((key) => !previousDeleted.has(key));
  for (const [key, session] of mine) {
    const status = visible.get(key);
    if (status === undefined || session.private) continue;
    if (!previousVisible.has(key) || previous.has(key) !== settled.has(key)) reconcile = true;
    if (session.status === status) continue;
    const write = writes.get(key) ?? begin(sessionRef(session), "edit");
    if (write.action !== "edit") continue;
    showPending(write);
    send(write);
  }
  if (reconcile && reconcileLocalRows()) notify();
}

export function forgetSession(key: string) {
  const pending = writes.get(key);
  const session = mine.get(key) ?? pending?.base;
  if (!session || session.private || !isTitlecatSignedIn()) return;
  const ref = sessionRef(session);
  if (pending?.action === "delete") return;
  // Let any in-flight addition land first so it cannot recreate the deleted thread.
  if (pending?.request) {
    pending.action = "delete";
    pending.changes.clear();
    setLocal(ref, undefined);
    return;
  }
  const write = begin(ref, "delete");
  setLocal(ref, undefined);
  send(write);
}

export function sendHeartbeats() {
  if (!isTitlecatSignedIn()) return;
  // Idle links get no heartbeats. Recheck only visible items if a notice was missed or the feed is down.
  if (held.size && !unavailable && Date.now() - lastRefresh >= PRESENCE_TTL) refreshVisible();
  for (const [key, session] of mine) {
    const status = liveStatuses.get(key);
    if (!status || status === "idle" || session.private || writes.has(key)) continue;
    send(begin(sessionRef(session), "edit"));
  }
}

const MINE_REFRESH_MS = 2_000;
let mineTimer: ReturnType<typeof setTimeout> | null = null;
let mineLoadedAt = 0;

function reloadMineSoon() {
  if (mineTimer !== null) return;
  mineTimer = setTimeout(
    () => {
      mineTimer = null;
      if (loadingMine) {
        refreshAfterLoad = true;
        return;
      }
      mineLoadedAt = Date.now();
      void loadMySessions();
    },
    Math.max(0, mineLoadedAt + MINE_REFRESH_MS - Date.now()),
  );
}

export function routePresenceEvent(event: LiveEvent) {
  if (event.kind === "resync") {
    refreshPresence();
    return;
  }
  if (event.notice.source === "slack" && event.notice.type === "message_deleted") {
    const id = slackMessageId(event.notice.channel, event.notice.ts);
    if (!id || deletedSlack.has(id)) return;
    watchSlackAccount();
    deletedSlack.add(id);
    if (deletedSlack.size > MAX_RECENT_LINKS)
      deletedSlack.delete(deletedSlack.values().next().value!);
    slackQueries.due.delete(id);
    stopVerificationRetry(id);
    verifiedUntil.delete(id);
    const changed = results.delete(id);
    preloads.get(id)?.();
    if (changed) notify();
    return;
  }
  if (event.notice.source !== "presence") return;
  if (event.notice.items.length === 0) {
    refreshVisible();
    return;
  }
  refetch(event.notice.items);
  reloadMineSoon();
}

export function refreshPresence() {
  if (unavailable) {
    unavailable = false;
    notify();
  }
  refreshVisible();
  retryPrivateMarkers();
  void loadMySessions();
}

onTitlecatSessionReset(() => {
  queries.reset();
  slackQueries.reset();
  for (const id of verificationRetries.keys()) stopVerificationRetry(id);
  verifiedUntil.clear();
  deletedSlack.clear();
  for (const release of preloads.values()) release();
  if (mineTimer !== null) clearTimeout(mineTimer);
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  expiryTimer = null;
  mineTimer = null;
  lastRefresh = 0;
  mineLoadedAt = 0;
  loadingMine = null;
  refreshAfterLoad = false;
  unavailable = false;
  results.clear();
  for (const key of writes.keys()) stopWrite(key);
  visibilityChanges.clear();
  touchedDuringLoad.clear();
  liveStatuses = new Map();
  settledThreads = new Set();
  deletedThreads = new Set();
  mine = restoreMarkers();
  unlinked.clear();
  notify();
});

mine = restoreMarkers();
