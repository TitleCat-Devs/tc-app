import * as Equal from "effect/Equal";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import {
  isTitlecatSignedIn,
  isTitlecatSignInRequired,
  promoteTitlecatRequests,
  subscribeTitlecatAuth,
  titlecatErrorStatus,
} from "./titlecat/titlecatAdmin";
import { errorMessage } from "./errorMessage";
import { cacheKeys, cacheReady, clearCacheKeys, readCache, writeCache } from "./persistedCache";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "./titlecat/titlecatSession";

/** The one TitleCat session shared by the sidebar account menu and every Panther page. */
export function useTitlecatSignedIn() {
  return useSyncExternalStore(subscribeTitlecatAuth, isTitlecatSignedIn);
}

export type TitlecatQueryState<A> =
  | { readonly status: "loading" }
  | { readonly status: "signed-out" }
  | { readonly status: "error"; readonly message: string; readonly httpStatus?: number | null }
  | { readonly status: "ready"; readonly data: A };

function failedState(error: unknown): TitlecatQueryState<never> {
  return isTitlecatSignInRequired(error)
    ? { status: "signed-out" }
    : { status: "error", message: errorMessage(error), httpStatus: titlecatErrorStatus(error) };
}

/**
 * Loads TitleCat data for `key`, refetching when the key changes, `reload` is called, or the
 * TitleCat session signs in or out. Every Panther view reads remote data through this so
 * loading, sign-in and errors look the same.
 */
export function useTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
  enabled = true,
): TitlecatQueryState<A> & { readonly reload: () => void } {
  const [generation, setGeneration] = useState(0);
  const signedIn = useTitlecatSignedIn();
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const requestKey = `${epoch}#${generation}#${key}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly state: TitlecatQueryState<A>;
  } | null>(null);
  if (!enabled && loaded) setLoaded(null);

  const loadLatest = useEffectEvent(load);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches remote TitleCat/Google/Slack data for the current key
  useEffect(() => {
    if (!enabled || !signedIn) return;
    const controller = new AbortController();
    loadLatest(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setLoaded({ key: requestKey, state: { status: "ready", data } });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, state: failedState(error) });
      });
    return () => controller.abort();
  }, [requestKey, signedIn, enabled]);

  const state: TitlecatQueryState<A> = !signedIn
    ? { status: "signed-out" }
    : loaded?.key === requestKey
      ? loaded.state
      : { status: "loading" };
  return { ...state, reload: () => setGeneration((value) => value + 1) };
}

interface SharedEntry {
  readonly generation: number;
  readonly epoch: number;
  readonly controller: AbortController;
  readonly state: TitlecatQueryState<unknown>;
  readonly loadedAt: number;
  /** A refetch keeps the old result on screen; it must never count as stale, or views refetch forever. */
  readonly inFlight: boolean;
}

/** Older results are refetched when a view mounts; they stay on screen until the new ones land. */
const SHARED_STALE_MS = 60_000;
const LOADING: TitlecatQueryState<never> = { status: "loading" };
const PERSISTED_PREFIX = "query:";
// Entries are replaced, never mutated, so each one is a stable useSyncExternalStore snapshot.
const sharedEntries = new Map<string, SharedEntry>();
const sharedGenerations = new Map<string, number>();
const sharedListeners = new Set<() => void>();

function notifyShared() {
  for (const listener of sharedListeners) listener();
}

// The next session refetches every query instead of showing the last one's results.
onTitlecatSessionReset(() => {
  for (const entry of sharedEntries.values()) entry.controller.abort();
  sharedGenerations.clear();
  sharedEntries.clear();
  notifyShared();
});

function subscribeShared(listener: () => void) {
  sharedListeners.add(listener);
  return () => sharedListeners.delete(listener);
}

function startShared(
  key: string,
  generation: number,
  load: (signal: AbortSignal) => Promise<unknown>,
) {
  if (generation !== (sharedGenerations.get(key) ?? 0)) return;
  const previous = sharedEntries.get(key);
  const epoch = titlecatSessionEpoch();
  if (previous?.epoch === epoch && previous.generation === generation) return;
  previous?.controller.abort();
  // A refetch keeps showing the last result, unless the session changed underneath it.
  const entry: SharedEntry = {
    generation,
    epoch,
    controller: new AbortController(),
    state:
      previous?.epoch === epoch && previous.state.status === "ready" ? previous.state : LOADING,
    loadedAt: previous?.loadedAt ?? 0,
    inFlight: true,
  };
  sharedEntries.set(key, entry);
  const settle = (state: TitlecatQueryState<unknown>) => {
    if (
      entry.controller.signal.aborted ||
      sharedEntries.get(key)?.controller !== entry.controller ||
      titlecatSessionEpoch() !== epoch
    )
      return;
    const unchanged =
      state.status === "ready" &&
      entry.state.status === "ready" &&
      Equal.equals(entry.state.data, state.data);
    sharedEntries.set(key, {
      ...entry,
      state: unchanged ? entry.state : state,
      loadedAt: Date.now(),
      inFlight: false,
    });
    if (unchanged) return;
    if (state.status === "ready" && !key.startsWith("volatile:"))
      writeCache(`${PERSISTED_PREFIX}${key}`, state.data);
    notifyShared();
  };
  const done = load(entry.controller.signal).then(
    (data) => settle({ status: "ready", data }),
    (error: unknown) => {
      if (!entry.controller.signal.aborted) settle(failedState(error));
    },
  );
  notifyShared();
  return done;
}

// Results from before a restart show until their first refetch lands; loadedAt 0 makes them stale.
void cacheReady.then(() => {
  for (const cacheKey of cacheKeys(PERSISTED_PREFIX)) {
    const key = cacheKey.slice(PERSISTED_PREFIX.length);
    if (key.startsWith("volatile:")) continue;
    const current = sharedEntries.get(key);
    if (current !== undefined && current.state.status !== "loading") continue;
    const state = { status: "ready", data: readCache(cacheKey) } as const;
    sharedEntries.set(
      key,
      current === undefined
        ? {
            generation: sharedGenerations.get(key) ?? 0,
            epoch: titlecatSessionEpoch(),
            controller: new AbortController(),
            state,
            loadedAt: 0,
            inFlight: false,
          }
        : { ...current, state },
    );
  }
  notifyShared();
});

/** Refetches `key` whether or not a view shows it, so the view opens on fresh data. */
export function refreshSharedTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
) {
  if (!isTitlecatSignedIn()) return;
  const generation = (sharedGenerations.get(key) ?? 0) + 1;
  sharedGenerations.set(key, generation);
  startShared(key, generation, load);
}

/** Warms a missing or stale page, leaving a visible reader's request alone. */
export async function prefetchSharedTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
  staleMs = SHARED_STALE_MS,
) {
  if (!isTitlecatSignedIn()) return;
  const current = sharedEntries.get(key);
  const generation = sharedGenerations.get(key) ?? 0;
  if (current?.epoch === titlecatSessionEpoch() && current.generation === generation) {
    if (current.inFlight || Date.now() - current.loadedAt < staleMs) return;
    sharedGenerations.set(key, generation + 1);
  }
  await startShared(key, sharedGenerations.get(key) ?? 0, load);
}

/** Revoke cached data and its cursor. Keep a denial for active readers so they don't retry each other. */
export function evictVolatileTitlecatQuery(key: `volatile:${string}`, denial?: unknown) {
  const entry = sharedEntries.get(key);
  entry?.controller.abort();
  if (entry && denial !== undefined) {
    sharedEntries.set(key, {
      ...entry,
      state: failedState(denial),
      inFlight: false,
      loadedAt: Date.now(),
    });
  } else {
    sharedEntries.delete(key);
    sharedGenerations.delete(key);
  }
  notifyShared();
}

function sharedState(key: string) {
  const entry = sharedEntries.get(key);
  return entry?.epoch === titlecatSessionEpoch() ? entry.state : undefined;
}

/** A shared query's last result, without fetching it. */
export function useSharedTitlecatData<A>(key: string): A | undefined {
  const signedIn = useTitlecatSignedIn();
  const state = useSyncExternalStore(subscribeShared, () => sharedState(key));
  return signedIn && state?.status === "ready" ? (state.data as A) : undefined;
}

/** Drop a disconnected account's data immediately, including requests queued before disconnection. */
export function forgetSharedTitlecatQuery(key: string) {
  sharedEntries.get(key)?.controller.abort();
  sharedEntries.delete(key);
  clearCacheKeys(PERSISTED_PREFIX + key);
  reloadSharedTitlecatQueries(key);
}

/** Refetches shared queries; every view reading them updates together. */
export function reloadSharedTitlecatQueries(...keys: ReadonlyArray<string>) {
  for (const key of keys) sharedGenerations.set(key, (sharedGenerations.get(key) ?? 0) + 1);
  notifyShared();
}

// Invalidate cached cursors together. Only mounted readers refetch, retaining their current page.
export function reloadSharedTitlecatGroup(prefix: `volatile:${string}:`, ...keys: string[]) {
  for (const key of sharedEntries.keys()) {
    if (key.startsWith(prefix)) keys.push(key);
  }
  reloadSharedTitlecatQueries(...keys);
}

/**
 * Like `useTitlecatQuery`, but every view using the same `key` shares one request and result,
 * so a page and its sidebar nav never fetch the same data twice. Use a `volatile:` key to keep sensitive results in memory only.
 */
export function useSharedTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
  enabled = true,
  interactive = false,
): TitlecatQueryState<A> & { readonly reload: () => void } {
  const signedIn = useTitlecatSignedIn();
  const generation = useSyncExternalStore(subscribeShared, () => sharedGenerations.get(key) ?? 0);
  const snapshot = useSyncExternalStore(subscribeShared, () => sharedState(key));
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const loadLatest = useEffectEvent(load);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches remote TitleCat/Google data into the shared cache
  useEffect(() => {
    if (!enabled || !signedIn || epoch !== titlecatSessionEpoch()) return;
    const current = sharedEntries.get(key);
    if (
      interactive &&
      current?.epoch === epoch &&
      current.generation === generation &&
      current.inFlight
    )
      promoteTitlecatRequests(current.controller.signal);
    if (
      current?.epoch === epoch &&
      current.generation === generation &&
      current.state.status !== "loading" &&
      !current.inFlight &&
      Date.now() - current.loadedAt > SHARED_STALE_MS
    ) {
      reloadSharedTitlecatQueries(key);
      return;
    }
    startShared(key, generation, (signal) => loadLatest(signal));
  }, [key, generation, epoch, signedIn, enabled, interactive]);

  // Every view passes the same `load` for a key, so its entry holds an A.
  const state = (
    !signedIn ? { status: "signed-out" } : (snapshot ?? LOADING)
  ) as TitlecatQueryState<A>;
  return { ...state, reload: () => reloadSharedTitlecatQueries(key) };
}
