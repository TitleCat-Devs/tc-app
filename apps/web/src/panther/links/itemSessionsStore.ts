import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { toastManager } from "../../components/ui/toast";
import { forgetPublication } from "../capture/publicThreads";
import { sessionItemGroup } from "./sessionItems";
import type { LiveEvent } from "../liveEvents";
import { SLACK_MESSAGE_ID, slackMessageId } from "../slack/slackLogic";
import { slackAccountSignal } from "../slack/slackStore";
import { onCheckpointChange } from "../team-sessions/teamSessionsApi";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import {
  isTitlecatSignedIn,
  titlecatErrorStatus,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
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
const SLACK_ACCESS_MS = 15_000;
const MAX_RECENT_SLACK = 240;
const EMPTY: ReadonlyArray<ItemSession> = [];

const listeners = new Set<() => void>();
function notify() {
  for (const listener of listeners) listener();
}

export { subscribe as subscribeItemSessions };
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
  notify();
}

const results = new Map<string, ReadonlyArray<ItemSession>>();
const held = new Map<string, number>();
const verifiedSlackUntil = new Map<string, number>();
const deletedSlack = new Set<string>();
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
  for (const [id, until] of verifiedSlackUntil) {
    if (until <= now) invalidateSlack(id);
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
  return {
    due,
    add(id: string) {
      due.add(id);
      if (timer !== null) return;
      const epoch = titlecatSessionEpoch();
      const account = SLACK_MESSAGE_ID.test(id) ? slackAccountSignal() : undefined;
      timer = setTimeout(() => {
        timer = null;
        running = running.then(() => {
          if (isCurrent(epoch) && !account?.aborted) return runQueries(epoch, due, account);
        });
      }, delay);
    },
    reset() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      running = Promise.resolve();
      due.clear();
    },
  };
}

const queries = queryBatch(300);
const slackQueries = queryBatch(32);
const batchFor = (id: string) => (SLACK_MESSAGE_ID.test(id) ? slackQueries : queries);

function watchSlackAccount() {
  const account = slackAccountSignal();
  if (account === slackAccount) return;
  slackAccount = account;
  account.addEventListener(
    "abort",
    () => {
      slackQueries.reset();
      deletedSlack.clear();
      verifiedSlackUntil.clear();
      for (const id of results.keys()) {
        if (SLACK_MESSAGE_ID.test(id)) results.delete(id);
      }
      notify();
    },
    { once: true },
  );
}

function invalidateSlack(id: string) {
  verifiedSlackUntil.delete(id);
  if (!held.has(id)) results.delete(id);
}

function rememberSlack(id: string, until: number) {
  verifiedSlackUntil.delete(id);
  if (!results.get(id)?.length || until <= Date.now()) return;
  verifiedSlackUntil.set(id, until);
  if (verifiedSlackUntil.size > MAX_RECENT_SLACK)
    invalidateSlack(verifiedSlackUntil.keys().next().value!);
}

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

async function runQueries(epoch: number, due: Set<string>, account: AbortSignal | undefined) {
  const ids = [...due].filter((id) => held.has(id));
  due.clear();
  if (ids.length === 0 || unavailable || !isTitlecatSignedIn()) return;
  for (let start = 0; start < ids.length; start += MAX_QUERY_IDS) {
    const chunk = ids
      .slice(start, start + MAX_QUERY_IDS)
      .filter((id) => held.has(id) && !due.has(id));
    if (!chunk.length) continue;
    try {
      const until = Date.now() + SLACK_ACCESS_MS;
      const sessions = await queryItemSessions(chunk, account);
      if (!isCurrent(epoch) || account?.aborted || unavailable) return;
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
        // A newer notice during this read can be a revocation. The queued read owns the result.
        if (!held.has(id) || due.has(id) || deletedSlack.has(id)) continue;
        results.set(id, linked.length === 0 ? EMPTY : linked);
        if (account) rememberSlack(id, until);
      }
    } catch (error) {
      if (!isCurrent(epoch) || account?.aborted) return;
      // Do not retain a checkpoint when we cannot verify the viewer's access.
      if (titlecatErrorStatus(error) === 403) {
        results.clear();
        verifiedSlackUntil.clear();
      } else for (const id of ids.slice(start)) results.delete(id);
      lastRefresh = 0;
      noteFailure(error);
      break;
    }
  }
  expireActivity();
  notify();
}

function refetch(ids: Iterable<string>) {
  for (const id of ids) {
    if (verifiedSlackUntil.has(id)) invalidateSlack(id);
    if (held.has(id) && !deletedSlack.has(id)) batchFor(id).add(id);
  }
}

function refreshVisible() {
  lastRefresh = Date.now();
  for (const id of verifiedSlackUntil.keys()) invalidateSlack(id);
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
    if (batch === slackQueries) {
      watchSlackAccount();
      if ((verifiedSlackUntil.get(id) ?? 0) <= Date.now()) results.delete(id);
    }
    batch.add(id);
  }
  return () => {
    const count = (held.get(id) ?? 1) - 1;
    if (count > 0) held.set(id, count);
    else {
      held.delete(id);
      batch.due.delete(id);
      if ((verifiedSlackUntil.get(id) ?? 0) <= Date.now()) results.delete(id);
    }
  };
}

export function readItemSessions(id: string | null): ReadonlyArray<ItemSession> {
  return id === null || unavailable || !held.has(id) ? EMPTY : (results.get(id) ?? EMPTY);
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

export function isPrivateItemSession(ref: ScopedThreadRef) {
  return mine.get(scopedThreadKey(ref))?.private === true;
}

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
  action: "edit" | "private" | "delete";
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

/** Only the pending withdrawal identifiers survive a restart, scoped to this login. */
const PRIVATE_PREFIX = "panther:pending-private:";
const pendingPrivate = new Map<
  string,
  { ref: ScopedThreadRef; storageKey: string; failed?: boolean }
>();

export function usePrivateMarker(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  return useSyncExternalStore(subscribe, () => {
    if (!mine.get(key)?.private) return null;
    return pendingPrivate.get(key)?.failed ? "retry" : "private";
  });
}

export function isPrivateWithdrawalPending(ref: ScopedThreadRef) {
  return pendingPrivate.has(scopedThreadKey(ref));
}

function rememberPrivate(ref: ScopedThreadRef) {
  const login = titlecatSessionId();
  if (!login) return;
  const storageKey = PRIVATE_PREFIX + JSON.stringify([login, ref.environmentId, ref.threadId]);
  pendingPrivate.set(scopedThreadKey(ref), { ref, storageKey });
  try {
    localStorage.setItem(storageKey, "1");
  } catch {
    // When storage is blocked, reconnects in this window still retry the withdrawal.
  }
}

function clearPrivateRetry(key: string) {
  const entry = pendingPrivate.get(key);
  if (!entry) return;
  pendingPrivate.delete(key);
  try {
    localStorage.removeItem(entry.storageKey);
  } catch {
    // A duplicate withdrawal is harmless.
  }
}

function restorePrivate(storageKey: string) {
  if (!storageKey.startsWith(PRIVATE_PREFIX)) return;
  try {
    const ids: unknown = JSON.parse(storageKey.slice(PRIVATE_PREFIX.length));
    if (
      !Array.isArray(ids) ||
      !ids[0] ||
      ids[0] !== titlecatSessionId() ||
      typeof ids[1] !== "string" ||
      typeof ids[2] !== "string"
    )
      return;
    const ref = sessionRef({ environmentId: ids[1], threadId: ids[2] });
    const key = scopedThreadKey(ref);
    if (pendingPrivate.has(key)) return;
    stopWrite(key);
    pendingPrivate.set(key, { ref, storageKey });
    setLocal(ref, privateMarker(ref));
  } catch {
    // Ignore malformed local storage from an older client.
  }
}

function restorePrivateMarkers() {
  try {
    for (const key of Object.keys(localStorage)) restorePrivate(key);
  } catch {
    // Storage is optional.
  }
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
          item.url === next.url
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
    forgetPublication(ref);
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
            stopWrite(key);
            clearPrivateRetry(key);
            next.set(key, privateMarker(ref));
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
          if (next.get(key)?.private) continue;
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
  const pending = pendingPrivate.get(key);
  if (write.action === "private" && pending && !pending.failed) {
    pending.failed = true;
    notify();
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
    title:
      write.action === "private" ? "Couldn’t confirm thread privacy" : "Couldn’t save linked items",
    description:
      write.action === "private"
        ? "Panther will retry when you reconnect. Previously shared threads and checkpoints may still be visible."
        : "Refresh the workspace and try again.",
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
        { ...write.ref, status, private: action === "private" },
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
        clearPrivateRetry(key);
        setLocal(write.ref, privateMarker(write.ref));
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
  defaults: {
    readonly title: string;
    readonly status: SessionStatus;
    readonly automatic?: boolean;
  },
) {
  if (!isTitlecatSignedIn() || isPrivateItemSession(ref)) return;
  const activity = new Map<string, ItemRef>();
  const key = scopedThreadKey(ref);
  const existing = mine.get(key)?.items ?? [];
  for (const item of items) {
    const link = activityItem(item);
    if (!link || activity.has(link.id) || !/^[!-~]{1,300}$/.test(link.id)) continue;
    if (
      defaults.automatic &&
      (unlinked.get(key)?.has(link.id) ||
        unlinked.get(key)?.has(sessionItemGroup(link)) ||
        existing.some(({ id }) => id === link.id) ||
        existing.length + activity.size >= MAX_SESSION_ITEMS)
    )
      continue;
    if (!defaults.automatic) {
      unlinked.get(key)?.delete(link.id);
      unlinked.get(key)?.delete(sessionItemGroup(link));
    }
    activity.set(link.id, link);
  }
  if (activity.size) edit(ref, activity, undefined, defaults.automatic);
}

export function confirmThreadPrivate(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  if (!isTitlecatSignedIn() || pendingPrivate.has(key)) return;
  stopWrite(key);
  setLocal(ref, privateMarker(ref));
}

export async function awaitPrivateWithdrawal(ref: ScopedThreadRef, signal: AbortSignal) {
  if (!isPrivateWithdrawalPending(ref)) return;
  retryPrivateWithdrawal(ref);
  const aborted = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  aborted.throwIfAborted();
  const waiting = Promise.withResolvers<void>();
  const cancel = () => waiting.reject(aborted.reason);
  const stop = subscribe(() => {
    if (!isPrivateWithdrawalPending(ref)) waiting.resolve();
  });
  aborted.addEventListener("abort", cancel);
  try {
    await waiting.promise;
  } finally {
    aborted.removeEventListener("abort", cancel);
    stop();
  }
}

export async function confirmedTeamShare(ref: ScopedThreadRef, signal?: AbortSignal) {
  // A stale /mine read must settle before clearing the previous private marker.
  const epoch = titlecatSessionEpoch();
  if (loadingMine) await loadingMine;
  if (signal?.aborted || !isCurrent(epoch) || isPrivateWithdrawalPending(ref)) return;
  if (isPrivateItemSession(ref)) setLocal(ref, undefined);
}

export function makeItemSessionPrivate(ref: ScopedThreadRef) {
  if (isPrivateWithdrawalPending(ref) || !isTitlecatSignedIn()) return;
  rememberPrivate(ref);
  const write = begin(ref, "private");
  setLocal(ref, privateMarker(ref));
  send(write);
}

export function retryPrivateWithdrawal(ref: ScopedThreadRef) {
  if (!isTitlecatSignedIn() || !isPrivateWithdrawalPending(ref)) return;
  const write = writes.get(scopedThreadKey(ref)) ?? begin(ref, "private");
  if (write.timer !== null) {
    clearTimeout(write.timer);
    write.timer = null;
  }
  send(write);
}

export function retryPrivateMarkers() {
  if (!isTitlecatSignedIn()) return;
  for (const [key, { ref }] of pendingPrivate) {
    if (!writes.has(key)) send(begin(ref, "private"));
  }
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
    if (deletedSlack.size > MAX_RECENT_SLACK)
      deletedSlack.delete(deletedSlack.values().next().value!);
    slackQueries.due.delete(id);
    verifiedSlackUntil.delete(id);
    if (results.delete(id)) notify();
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
  verifiedSlackUntil.clear();
  deletedSlack.clear();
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
  for (const key of pendingPrivate.keys()) clearPrivateRetry(key);
  touchedDuringLoad.clear();
  liveStatuses = new Map();
  settledThreads = new Set();
  deletedThreads = new Set();
  mine = new Map();
  unlinked.clear();
  restorePrivateMarkers();
  notify();
});

if (typeof window !== "undefined") {
  restorePrivateMarkers();
  window.addEventListener("storage", (event) => {
    if (event.key && event.newValue === "1") restorePrivate(event.key);
  });
}
