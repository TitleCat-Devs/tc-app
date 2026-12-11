import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import type { LiveEvent } from "../liveEvents";
import { isTitlecatSignedIn, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import type { ItemRef } from "./itemRef";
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

const QUERY_DELAY_MS = 300;
const KEPT_RESULTS = 500;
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
  notify();
}

const results = new Map<string, ReadonlyArray<ItemSession>>();
const held = new Map<string, number>();
const due = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> = Promise.resolve();

function schedule() {
  if (timer !== null || due.size === 0) return;
  timer = setTimeout(() => {
    timer = null;
    running = running.then(runQueries);
  }, QUERY_DELAY_MS);
}

async function runQueries() {
  const ids = [...due].filter((id) => held.has(id));
  due.clear();
  if (ids.length === 0 || unavailable || !isTitlecatSignedIn()) return;
  for (let start = 0; start < ids.length; start += MAX_QUERY_IDS) {
    const chunk = ids.slice(start, start + MAX_QUERY_IDS);
    try {
      const sessions = await queryItemSessions(chunk);
      for (const id of chunk) {
        const linked = sessions.filter((session) => session.items.some((item) => item.id === id));
        results.set(id, linked.length === 0 ? EMPTY : linked);
      }
    } catch (error) {
      noteFailure(error);
      return;
    }
  }
  pruneResults();
  notify();
}

function pruneResults() {
  for (const id of results.keys()) {
    if (results.size <= KEPT_RESULTS) return;
    if (!held.has(id)) results.delete(id);
  }
}

function refetch(ids: Iterable<string>) {
  for (const id of ids) {
    if (held.has(id)) due.add(id);
    // A cached answer for an item off screen is out of date; the next view asks again.
    else results.delete(id);
  }
  schedule();
}

function holdItem(id: string) {
  held.set(id, (held.get(id) ?? 0) + 1);
  if (!results.has(id)) {
    due.add(id);
    schedule();
  }
  return () => {
    const count = (held.get(id) ?? 1) - 1;
    if (count > 0) held.set(id, count);
    else held.delete(id);
  };
}

/** Every session linked to the item, newest first; empty while unknown or unavailable. */
export function useItemSessions(id: string | null): ReadonlyArray<ItemSession> {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the item with the batched presence query while it is on screen
  useEffect(() => (id === null ? undefined : holdItem(id)), [id]);
  return useSyncExternalStore(subscribe, () =>
    id === null || unavailable ? EMPTY : (results.get(id) ?? EMPTY),
  );
}

/** What the server holds for one of this employee's sessions. */
export interface MySession extends SessionReport {
  /** The last push failed; the next reporter pass sends it again. */
  readonly unsent?: boolean;
}

let mine: ReadonlyMap<string, MySession> = new Map();
let loadingMine: Promise<void> | null = null;

export const sessionRef = (session: {
  readonly environmentId: string;
  readonly threadId: string;
}) => scopeThreadRef(EnvironmentId.make(session.environmentId), ThreadId.make(session.threadId));

export function useMySessions(): ReadonlyMap<string, MySession> {
  return useSyncExternalStore(subscribe, () => mine);
}

function setMine(next: ReadonlyMap<string, MySession>) {
  mine = next;
  notify();
}

/** Loads this employee's sessions from the server, keeping any change not yet sent. */
export function loadMySessions(): Promise<void> {
  if (unavailable || !isTitlecatSignedIn()) return Promise.resolve();
  loadingMine ??= fetchMySessions()
    .then((sessions) => {
      const next = new Map<string, MySession>();
      for (const session of sessions) {
        if (session.environmentId === null || session.threadId === null) continue;
        const { environmentId, threadId } = session;
        next.set(scopedThreadKey(sessionRef({ environmentId, threadId })), {
          environmentId,
          threadId,
          title: session.title ?? "",
          private: session.private,
          status: asStatus(session.status),
          items: session.items,
        });
      }
      for (const [key, session] of mine) {
        if (session.unsent || sending.has(key)) next.set(key, session);
      }
      setMine(next);
    }, noteFailure)
    .finally(() => {
      loadingMine = null;
    });
  return loadingMine;
}

const asStatus = (status: string): SessionStatus =>
  status === "working" || status === "needs-you" ? status : "idle";

// One push at a time per session, always sending the newest state, so pushes never land out of order.
const sending = new Map<string, { again: boolean; changed: Set<string> }>();
// Sessions whose item set changed here since it was last sent. Other pushes leave items out, so
// items an agent linked through the TitleCat tools in the meantime are kept.
const itemsChanged = new Set<string>();

/**
 * Sends the session's current state, or removes it when it is gone. `changed` names items whose
 * presence the push alters; they are refetched once it lands.
 */
function push(
  key: string,
  target: { readonly environmentId: string; readonly threadId: string },
  changed: ReadonlyArray<string> = [],
) {
  const current = sending.get(key);
  if (current !== undefined) {
    current.again = true;
    for (const id of changed) current.changed.add(id);
    return;
  }
  const state = { again: false, changed: new Set(changed) };
  sending.set(key, state);
  void (async () => {
    do {
      state.again = false;
      const session = mine.get(key);
      try {
        if (session === undefined) {
          await deleteItemSession(target.environmentId, target.threadId);
        } else {
          const withItems = itemsChanged.delete(key);
          try {
            await putItemSession(reportOf(session), withItems);
          } catch (error) {
            if (withItems) itemsChanged.add(key);
            throw error;
          }
          markSent(key, session);
        }
      } catch (error) {
        noteFailure(error);
        const latest = mine.get(key);
        if (latest !== undefined && !latest.unsent) {
          setMine(new Map(mine).set(key, { ...latest, unsent: true }));
        }
      }
    } while (state.again && !unavailable);
    sending.delete(key);
    // The feed tells every Panther, but this one shouldn't wait on the round trip.
    refetch(state.changed);
  })();
}

const reportOf = ({ unsent: _unsent, ...report }: MySession): SessionReport => report;

function markSent(key: string, sent: MySession) {
  const latest = mine.get(key);
  if (latest?.unsent && latest === sent) {
    const { unsent: _unsent, ...rest } = latest;
    setMine(new Map(mine).set(key, rest));
  }
}

function patchResultsForSession(
  target: { readonly environmentId: string; readonly threadId: string },
  next: MySession | undefined,
  affectedIds: Iterable<string>,
) {
  const nextIds = new Set(next?.items.map((item) => item.id) ?? []);
  for (const id of affectedIds) {
    const current = results.get(id);
    if (current === undefined) continue;
    const without = current.filter(
      (session) =>
        !(
          session.mine &&
          session.environmentId === target.environmentId &&
          session.threadId === target.threadId
        ),
    );
    if (!nextIds.has(id) || next === undefined) {
      if (without.length !== current.length) {
        results.set(id, without.length === 0 ? EMPTY : without);
      }
      continue;
    }
    const existingEntry = current.find(
      (session) =>
        session.mine &&
        session.environmentId === target.environmentId &&
        session.threadId === target.threadId,
    );
    if (existingEntry !== undefined) {
      results.set(id, [
        {
          ...existingEntry,
          title: next.title,
          status: next.status,
          items: next.items,
        },
        ...without,
      ]);
    }
  }
}

function update(key: string, next: MySession | undefined) {
  const before = mine.get(key);
  const target = next ?? before;
  if (target === undefined) return;
  const affectedIds = [...(before?.items ?? []), ...(next?.items ?? [])].map((item) => item.id);
  patchResultsForSession(target, next, affectedIds);
  const map = new Map(mine);
  if (next === undefined) map.delete(key);
  else map.set(key, next);
  setMine(map);
  if (next !== undefined && next.items !== before?.items) itemsChanged.add(key);
  push(key, target, affectedIds);
}

function mergeItems(existing: ReadonlyArray<ItemRef>, added: ReadonlyArray<ItemRef>) {
  const byId = new Map(existing.map((item) => [item.id, item]));
  for (const item of added) byId.set(item.id, item);
  return [...byId.values()].slice(-MAX_SESSION_ITEMS);
}

/** Links `items` to the session, creating its record on the first link. */
export function linkItemsToSession(
  ref: ScopedThreadRef,
  items: ReadonlyArray<ItemRef>,
  defaults: { readonly title: string; readonly status: SessionStatus },
) {
  if (items.length === 0 || unavailable) return;
  const key = scopedThreadKey(ref);
  const existing = mine.get(key);
  update(key, {
    environmentId: ref.environmentId,
    threadId: ref.threadId,
    title: existing?.title || defaults.title,
    private: existing?.private ?? false,
    status: existing?.status ?? defaults.status,
    items: mergeItems(existing?.items ?? [], items),
  });
}

/** Removes `itemIds` from the session, dropping its record when no linked items remain. */
export function unlinkItemsFromSession(ref: ScopedThreadRef, itemIds: ReadonlyArray<string>) {
  if (itemIds.length === 0 || unavailable) return;
  const key = scopedThreadKey(ref);
  let existing = mine.get(key);
  if (existing === undefined) {
    // Fallback to presence query cache in case `loadMySessions()` hasn't synced a server-linked session yet.
    for (const id of itemIds) {
      const cached = results
        .get(id)
        ?.find(
          (session) =>
            session.mine &&
            session.environmentId === ref.environmentId &&
            session.threadId === ref.threadId,
        );
      if (cached !== undefined) {
        existing = {
          environmentId: ref.environmentId,
          threadId: ref.threadId,
          title: cached.title ?? "",
          private: cached.private,
          status: asStatus(cached.status),
          items: cached.items,
        };
        break;
      }
    }
  }
  if (existing === undefined) return;
  const drop = new Set(itemIds);
  const remaining = existing.items.filter((item) => !drop.has(item.id));
  if (remaining.length === existing.items.length) return;
  if (remaining.length === 0) {
    patchResultsForSession(
      existing,
      undefined,
      existing.items.map((item) => item.id),
    );
    const map = new Map(mine);
    map.delete(key);
    setMine(map);
    push(
      key,
      existing,
      existing.items.map((item) => item.id),
    );
    return;
  }
  update(key, { ...existing, items: remaining });
}

/** Sends a session's new title or status; a no-op when the server already has them. */
export function reportSessionState(
  key: string,
  state: { readonly title: string; readonly status: SessionStatus },
) {
  const existing = mine.get(key);
  if (existing === undefined) return;
  const title = state.title || existing.title;
  if (existing.title === title && existing.status === state.status) {
    if (existing.unsent && !sending.has(key)) push(key, existing);
    return;
  }
  const next = { ...existing, title, status: state.status };
  setMine(new Map(mine).set(key, next));
  push(
    key,
    next,
    next.items.map((item) => item.id),
  );
}

/** The session ended here (archived or deleted), so it stops showing on its items. */
export function forgetSession(key: string) {
  if (mine.has(key)) update(key, undefined);
}

/** Re-sends sessions at work, so viewers don't see them go idle. */
export function sendHeartbeats() {
  for (const [key, session] of mine) {
    if (session.status !== "idle") push(key, session);
  }
}

const MINE_REFRESH_MS = 2_000;
let mineTimer: ReturnType<typeof setTimeout> | null = null;
let mineLoadedAt = 0;

// A notice names items, not sessions, so any one may be an agent linking items to a session of
// this employee through the TitleCat tools; this employee's own sessions are reloaded to see it.
function reloadMineSoon() {
  if (mineTimer !== null) return;
  mineTimer = setTimeout(
    () => {
      mineTimer = null;
      mineLoadedAt = Date.now();
      void loadMySessions();
    },
    Math.max(0, mineLoadedAt + MINE_REFRESH_MS - Date.now()),
  );
}

/** Refetches items the feed names, and everything after a reconnect or resync. */
export function routePresenceEvent(event: LiveEvent) {
  if (event.kind === "resync") {
    refreshPresence();
    return;
  }
  if (event.notice.source !== "presence") return;
  refetch(event.notice.items);
  reloadMineSoon();
}

export function refreshPresence() {
  if (unavailable) {
    unavailable = false;
    notify();
  }
  refetch([...results.keys(), ...held.keys()]);
  void loadMySessions();
}
