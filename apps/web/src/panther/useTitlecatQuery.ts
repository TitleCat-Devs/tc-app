import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import {
  isTitlecatSignedIn,
  isTitlecatSignInRequired,
  subscribeTitlecatAuth,
} from "./titlecat/titlecatAdmin";

/** The one TitleCat session shared by the sidebar account menu and every Panther page. */
export function useTitlecatSignedIn() {
  return useSyncExternalStore(subscribeTitlecatAuth, isTitlecatSignedIn);
}

export type TitlecatQueryState<A> =
  | { readonly status: "loading" }
  | { readonly status: "signed-out" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly data: A };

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

  const loadLatest = useEffectEvent((signal: AbortSignal) => load(signal));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches remote TitleCat/Google/Slack data for the current key
  useEffect(() => {
    const controller = new AbortController();
    loadLatest(controller.signal)
      .then((data) => setLoaded({ key: requestKey, state: { status: "ready", data } }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded({
          key: requestKey,
          state: isTitlecatSignInRequired(error)
            ? { status: "signed-out" }
            : { status: "error", message: error instanceof Error ? error.message : String(error) },
        });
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
// Entries are replaced, never mutated, so each one is a stable useSyncExternalStore snapshot.
const sharedEntries = new Map<string, SharedEntry>();
const sharedGenerations = new Map<string, number>();
const sharedListeners = new Set<() => void>();

function notifyShared() {
  for (const listener of sharedListeners) listener();
}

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
    notifyShared();
  };
  load(entry.controller.signal).then(
    (data) => settle({ status: "ready", data }),
    (error: unknown) => {
      if (entry.controller.signal.aborted) return;
      settle(
        isTitlecatSignInRequired(error)
          ? { status: "signed-out" }
          : { status: "error", message: error instanceof Error ? error.message : String(error) },
      );
    },
  );
  notifyShared();
}

/** Refetches shared queries; every view reading them updates together. */
export function reloadSharedTitlecatQueries(...keys: ReadonlyArray<string>) {
  for (const key of keys) sharedGenerations.set(key, (sharedGenerations.get(key) ?? 0) + 1);
  notifyShared();
}

/**
 * Like `useTitlecatQuery`, but every view using the same `key` shares one request and result,
 * so a page and its sidebar nav never fetch the same data twice.
 */
export function useSharedTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
): TitlecatQueryState<A> & { readonly reload: () => void } {
  const signedIn = useTitlecatSignedIn();
  const generation = useSyncExternalStore(subscribeShared, () => sharedGenerations.get(key) ?? 0);
  const entry = useSyncExternalStore(subscribeShared, () => sharedEntries.get(key));
  const requestKey = `${generation}#${signedIn}`;
  const loadLatest = useEffectEvent((signal: AbortSignal) => load(signal));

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

  const state = (
    entry?.requestKey.endsWith(`#${signedIn}`) ? entry.state : LOADING
  ) as TitlecatQueryState<A>;
  return { ...state, reload: () => reloadSharedTitlecatQueries(key) };
}
