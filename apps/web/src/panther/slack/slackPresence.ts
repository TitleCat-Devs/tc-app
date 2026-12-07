import { useEffect, useSyncExternalStore } from "react";

import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import {
  fetchDnd,
  fetchPresence,
  isMissingScopeError,
  isUnsupportedMethodError,
  type SlackDnd,
  type SlackPresence,
} from "./slackApi";
import { useVisibleInterval } from "./useVisibleInterval";

// Slack has no batch presence call for user tokens: users.getPresence is one request per person.
// So only people whose DM row is on screen are checked, a couple at a time, each at most every
// few minutes, and only while the tab is visible.

const STALE_MS = 4 * 60_000;
const TICK_MS = 60_000;
const BATCH = 6;
const CONCURRENCY = 2;
/** After TitleCat refuses the method (not deployed yet, or no scope), wait before trying again. */
const REFUSED_BACKOFF_MS = 30 * 60_000;

let presence: ReadonlyMap<string, SlackPresence> = new Map();
const checkedAt = new Map<string, number>();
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

async function refresh() {
  const now = Date.now();
  if (running || now < refusedUntil || document.visibilityState !== "visible") return;
  const due = [...watched.keys()]
    .filter((id) => now - (checkedAt.get(id) ?? 0) > STALE_MS)
    .slice(0, BATCH);
  if (due.length === 0) return;
  running = true;
  for (const id of due) checkedAt.set(id, now);
  const found: Array<readonly [string, SlackPresence]> = [];
  for (let index = 0; index < due.length && Date.now() >= refusedUntil; index += CONCURRENCY) {
    const results = await Promise.all(
      due.slice(index, index + CONCURRENCY).map((id) =>
        fetchPresence(id).then(
          (value) => [id, value] as const,
          (error: unknown) => {
            if (isUnsupportedMethodError(error) || isMissingScopeError(error)) {
              refusedUntil = Date.now() + REFUSED_BACKOFF_MS;
            }
            return null;
          },
        ),
      ),
    );
    for (const result of results) if (result !== null) found.push(result);
  }
  running = false;
  if (found.length === 0) return;
  presence = new Map([...presence, ...found]);
  for (const listener of listeners) listener();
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

const DND_REFRESH_MS = 5 * 60_000;
const dndReloadedAt = new Map<string, number>();

/**
 * When the person's Slack notifications are paused (snoozed or in their do-not-disturb hours),
 * the Unix second they resume; null when not paused, undefined until known. Shared per person and
 * rechecked every few minutes while a view showing it is open.
 */
export function usePausedUntil(userId: string | undefined): number | null | undefined {
  const key = `slack-dnd:${userId ?? ""}`;
  const dnd = useSharedTitlecatQuery(key, async (signal) =>
    userId === undefined
      ? null
      : { dnd: await fetchDnd(userId, signal), checkedAt: Math.floor(Date.now() / 1000) },
  );
  useVisibleInterval(() => {
    if (userId === undefined || Date.now() - (dndReloadedAt.get(key) ?? 0) < DND_REFRESH_MS / 2)
      return;
    dndReloadedAt.set(key, Date.now());
    dnd.reload();
  }, DND_REFRESH_MS);
  if (dnd.status !== "ready" || dnd.data === null) return undefined;
  return pausedUntil(dnd.data.dnd, dnd.data.checkedAt);
}
