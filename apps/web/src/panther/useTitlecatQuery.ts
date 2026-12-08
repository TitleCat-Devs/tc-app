import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import {
  isTitlecatSignedIn,
  isTitlecatSignInRequired,
  subscribeTitlecatAuth,
} from "./titlecat/titlecatAdmin";
import { errorMessage } from "./errorMessage";
import { cacheKeys, cacheReady, readCache, writeCache } from "./persistedCache";
import { onTitlecatSessionReset } from "./titlecat/titlecatSession";

/** The one TitleCat session shared by the sidebar account menu and every Panther page. */
export function useTitlecatSignedIn() {
  return useSyncExternalStore(subscribeTitlecatAuth, isTitlecatSignedIn);
}

export type TitlecatQueryState<A> =
  | { readonly status: "loading" }
  | { readonly status: "signed-out" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly data: A };

function failedState(error: unknown): TitlecatQueryState<never> {
  return isTitlecatSignInRequired(error)
    ? { status: "signed-out" }
    : { status: "error", message: errorMessage(error) };
}

/**
 * Loads TitleCat data for `key`, refetching when the key changes, `reload` is called, or the
 * TitleCat session signs in or out. Every Panther view reads remote data through this so
 * loading, sign-in and errors look the same.
 */
export function useTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
): TitlecatQueryState<A> & { readonly reload: () => void } {
  const [generation, setGeneration] = useState(0);
  const signedIn = useTitlecatSignedIn();
  const requestKey = `${key}#${generation}#${signedIn}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly state: TitlecatQueryState<A>;
  } | null>(null);

  const loadLatest = useEffectEvent(load);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches remote TitleCat/Google/Slack data for the current key
  useEffect(() => {
    const controller = new AbortController();
    loadLatest(controller.signal)
      .then((data) => setLoaded({ key: requestKey, state: { status: "ready", data } }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, state: failedState(error) });
      });
    return () => controller.abort();
  }, [requestKey]);

  const state: TitlecatQueryState<A> =
    loaded?.key === requestKey ? loaded.state : { status: "loading" };
  return { ...state, reload: () => setGeneration((value) => value + 1) };
}

interface SharedEntry {
  readonly requestKey: string;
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
  for (const [key, entry] of sharedEntries) {
    entry.controller.abort();
    sharedGenerations.set(key, (sharedGenerations.get(key) ?? 0) + 1);
  }
  sharedEntries.clear();
  notifyShared();
});

function subscribeShared(listener: () => void) {
  sharedListeners.add(listener);
  return () => sharedListeners.delete(listener);
}

function startShared(
  key: string,
  requestKey: string,
  load: (signal: AbortSignal) => Promise<unknown>,
) {
  const previous = sharedEntries.get(key);
  if (previous?.requestKey === requestKey) return;
  previous?.controller.abort();
  // A refetch keeps showing the last result, unless the session changed underneath it.
  const sameSession = previous?.requestKey.split("#")[1] === requestKey.split("#")[1];
  const entry: SharedEntry = {
    requestKey,
    controller: new AbortController(),
    state: sameSession && previous?.state.status === "ready" ? previous.state : LOADING,
    loadedAt: previous?.loadedAt ?? 0,
    inFlight: true,
  };
  sharedEntries.set(key, entry);
  const settle = (state: TitlecatQueryState<unknown>) => {
    if (sharedEntries.get(key)?.requestKey !== requestKey) return;
    sharedEntries.set(key, { ...entry, state, loadedAt: Date.now(), inFlight: false });
    if (state.status === "ready") writeCache(`${PERSISTED_PREFIX}${key}`, state.data);
    notifyShared();
  };
  load(entry.controller.signal).then(
    (data) => settle({ status: "ready", data }),
    (error: unknown) => {
      if (!entry.controller.signal.aborted) settle(failedState(error));
    },
  );
  notifyShared();
}

// Results from before a restart show until their first refetch lands; loadedAt 0 makes them stale.
void cacheReady.then(() => {
  for (const cacheKey of cacheKeys(PERSISTED_PREFIX)) {
    const key = cacheKey.slice(PERSISTED_PREFIX.length);
    const current = sharedEntries.get(key);
    if (current !== undefined && current.state.status !== "loading") continue;
    const state = { status: "ready", data: readCache(cacheKey) } as const;
    sharedEntries.set(
      key,
      current === undefined
        ? {
            requestKey: `${sharedGenerations.get(key) ?? 0}#true`,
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
  startShared(key, `${generation}#true`, load);
}

/** A shared query's last result, without fetching it. */
export function useSharedTitlecatData<A>(key: string): A | undefined {
  const signedIn = useTitlecatSignedIn();
  const state = useSyncExternalStore(subscribeShared, () => sharedEntries.get(key)?.state);
  return signedIn && state?.status === "ready" ? (state.data as A) : undefined;
}

/** Refetches shared queries; every view reading them updates together. */
export function reloadSharedTitlecatQueries(...keys: ReadonlyArray<string>) {
  for (const key of keys) sharedGenerations.set(key, (sharedGenerations.get(key) ?? 0) + 1);
  notifyShared();
}

/**
 * Like `useTitlecatQuery`, but every view using the same `key` shares one request and result,
 * so a page and its sidebar nav never fetch the same data twice. Results persist across restarts.
 */
export function useSharedTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
): TitlecatQueryState<A> & { readonly reload: () => void } {
  const signedIn = useTitlecatSignedIn();
  const generation = useSyncExternalStore(subscribeShared, () => sharedGenerations.get(key) ?? 0);
  const entry = useSyncExternalStore(subscribeShared, () => sharedEntries.get(key));
  const requestKey = `${generation}#${signedIn}`;
  const loadLatest = useEffectEvent(load);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches remote TitleCat/Google data into the shared cache
  useEffect(() => {
    const current = sharedEntries.get(key);
    if (
      current?.requestKey === requestKey &&
      current.state.status !== "loading" &&
      !current.inFlight &&
      Date.now() - current.loadedAt > SHARED_STALE_MS
    ) {
      reloadSharedTitlecatQueries(key);
      return;
    }
    startShared(key, requestKey, (signal) => loadLatest(signal));
  }, [key, requestKey]);

  // Every view passes the same `load` for a key, so its entry holds an A.
  const state = (
    entry?.requestKey.endsWith(`#${signedIn}`) ? entry.state : LOADING
  ) as TitlecatQueryState<A>;
  return { ...state, reload: () => reloadSharedTitlecatQueries(key) };
}
