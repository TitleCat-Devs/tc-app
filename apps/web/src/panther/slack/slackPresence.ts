import { useEffect, useSyncExternalStore } from "react";

import {
  fetchPresence,
  fetchTeamDnd,
  isMissingScopeError,
  isUnsupportedMethodError,
  type SlackDnd,
  type SlackPresence,
} from "./slackApi";

// Slack has no batch presence call for user tokens: users.getPresence is one request per person.
// So only people whose DM row is on screen are checked, a couple at a time, each at most every
// few minutes, and only while the tab is visible. Do-not-disturb hours do batch (dnd.teamInfo).

const STALE_MS = 4 * 60_000;
const TICK_MS = 60_000;
const BATCH = 6;
const CONCURRENCY = 2;
/** After TitleCat refuses the method (not allowlisted, or no scope), wait before trying again. */
const REFUSED_BACKOFF_MS = 30 * 60_000;

const DND_STALE_MS = 5 * 60_000;
const DND_BATCH = 50;

interface DndEntry {
  readonly dnd: SlackDnd;
  /** Unix seconds when it was read, so render stays pure; a window that opens is seen next read. */
  readonly checkedAt: number;
}

let presence: ReadonlyMap<string, SlackPresence> = new Map();
let dnd: ReadonlyMap<string, DndEntry> = new Map();
const checkedAt = new Map<string, number>();
const dndCheckedAt = new Map<string, number>();
let dndRefusedUntil = 0;
const watched = new Map<string, number>();
const listeners = new Set<() => void>();
let refusedUntil = 0;
let running = false;
let interval: number | undefined;
let soon: number | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const isRefusal = (error: unknown) => isUnsupportedMethodError(error) || isMissingScopeError(error);

function notify() {
  for (const listener of listeners) listener();
}

async function refreshPresence(now: number) {
  if (now < refusedUntil) return;
  const due = [...watched.keys()]
    .filter((id) => now - (checkedAt.get(id) ?? 0) > STALE_MS)
    .slice(0, BATCH);
  if (due.length === 0) return;
  for (const id of due) checkedAt.set(id, now);
  const found: Array<readonly [string, SlackPresence]> = [];
  for (let index = 0; index < due.length && Date.now() >= refusedUntil; index += CONCURRENCY) {
    const results = await Promise.all(
      due.slice(index, index + CONCURRENCY).map((id) =>
        fetchPresence(id).then(
          (value) => [id, value] as const,
          (error: unknown) => {
            if (isRefusal(error)) refusedUntil = Date.now() + REFUSED_BACKOFF_MS;
            return null;
          },
        ),
      ),
    );
    for (const result of results) if (result !== null) found.push(result);
  }
  if (found.length === 0) return;
  presence = new Map([...presence, ...found]);
  notify();
}

async function refreshDnd(now: number) {
  if (now < dndRefusedUntil) return;
  const due = [...watched.keys()]
    .filter((id) => now - (dndCheckedAt.get(id) ?? 0) > DND_STALE_MS)
    .slice(0, DND_BATCH);
  if (due.length === 0) return;
  for (const id of due) dndCheckedAt.set(id, now);
  const users = await fetchTeamDnd(due).catch((error: unknown) => {
    if (isRefusal(error)) dndRefusedUntil = Date.now() + REFUSED_BACKOFF_MS;
    return null;
  });
  if (users === null) return;
  const read = Math.floor(Date.now() / 1000);
  dnd = new Map([
    ...dnd,
    ...Object.entries(users).map(([id, value]) => [id, { dnd: value, checkedAt: read }] as const),
  ]);
  notify();
}

async function refresh() {
  if (running || document.visibilityState !== "visible") return;
  running = true;
  const now = Date.now();
  await Promise.all([refreshDnd(now), refreshPresence(now)]);
  running = false;
}

function watch(userId: string) {
  watched.set(userId, (watched.get(userId) ?? 0) + 1);
  interval ??= window.setInterval(() => void refresh(), TICK_MS);
  // Rows mount together; one short delay lets a whole render register before the first batch.
  if (soon === undefined) {
    soon = window.setTimeout(() => {
      soon = undefined;
      void refresh();
    }, 300);
  }
  return () => {
    const count = (watched.get(userId) ?? 1) - 1;
    if (count > 0) watched.set(userId, count);
    else watched.delete(userId);
    if (watched.size === 0 && interval !== undefined) {
      window.clearInterval(interval);
      interval = undefined;
    }
  };
}

/** The person's Slack presence while this component is mounted; undefined until known. */
export function usePresence(userId: string | undefined): SlackPresence | undefined {
  const map = useSyncExternalStore(
    subscribe,
    () => presence,
    () => presence,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers an on-screen DM row's person for Slack presence polling
  useEffect(() => {
    if (userId === undefined) return;
    return watch(userId);
  }, [userId]);
  return userId === undefined ? undefined : map.get(userId);
}

/** The Unix second a person's paused notifications resume, or null when they aren't paused. */
function pausedUntil(dnd: SlackDnd, nowSeconds: number): number | null {
  const snoozeEnd = dnd.snooze_endtime ?? 0;
  if (dnd.snooze_enabled === true && snoozeEnd > nowSeconds) return snoozeEnd;
  const start = dnd.next_dnd_start_ts ?? 0;
  const end = dnd.next_dnd_end_ts ?? 0;
  return dnd.dnd_enabled === true && start <= nowSeconds && nowSeconds < end ? end : null;
}

/**
 * When the person's Slack do-not-disturb hours are on, the Unix second they end; null when not
 * paused, undefined until known. Slack doesn't share other people's manual snoozes, only their
 * scheduled hours. Read in the same batch as presence while the person is on screen.
 */
export function usePausedUntil(userId: string | undefined): number | null | undefined {
  const map = useSyncExternalStore(
    subscribe,
    () => dnd,
    () => dnd,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers an on-screen person for Slack's batched do-not-disturb check
  useEffect(() => {
    if (userId === undefined) return;
    return watch(userId);
  }, [userId]);
  const entry = userId === undefined ? undefined : map.get(userId);
  return entry === undefined ? undefined : pausedUntil(entry.dnd, entry.checkedAt);
}
