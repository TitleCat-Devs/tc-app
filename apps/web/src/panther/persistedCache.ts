import { useSyncExternalStore } from "react";

import { expiredKeys, overCap, retentionRule } from "./cacheRetention";
import { isTitlecatSignedIn, subscribeTitlecatAuth } from "./titlecat/titlecatAdmin";

/**
 * Panther's last-known remote data, held in memory and mirrored to IndexedDB so sections open
 * instantly after a restart and refresh underneath. It only ever holds the signed-in TitleCat
 * session's data: signing out wipes it. If IndexedDB is blocked or fails, nothing survives a
 * restart and everything else works the same. `cacheRetention.ts` bounds what it keeps.
 */

interface Entry {
  readonly value: unknown;
  readonly savedAt: number;
}

const STORE = "entries";
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let loaded = false;

function notify() {
  for (const listener of listeners) listener();
}

function result<A>(request: IDBRequest<A>) {
  return new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const database = new Promise<IDBDatabase>((resolve, reject) => {
  const open = indexedDB.open("panther-cache", 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
}).catch(() => null);

function persist(run: (store: IDBObjectStore) => void) {
  void database
    .then((db) => {
      if (db) run(db.transaction(STORE, "readwrite").objectStore(STORE));
    })
    .catch(() => undefined);
}

/** Resolves once the stored entries are in memory (or there are none to load). */
export const cacheReady: Promise<void> = database
  .then(async (db) => {
    if (db === null) return;
    if (!isTitlecatSignedIn()) {
      persist((store) => store.clear());
      return;
    }
    const store = db.transaction(STORE).objectStore(STORE);
    const [keys, values] = await Promise.all([
      result(store.getAllKeys()),
      result(store.getAll() as IDBRequest<Entry[]>),
    ]);
    const stored = new Map(keys.map((key, index) => [String(key), values[index]!]));
    const expired = expiredKeys(stored, Date.now());
    if (expired.length > 0) persist((writable) => expired.forEach((key) => writable.delete(key)));
    for (const key of expired) stored.delete(key);
    for (const [key, entry] of stored) {
      // A write made while loading is newer than what was stored.
      if (!entries.has(key)) entries.set(key, entry);
    }
  })
  .catch(() => undefined)
  .finally(() => {
    loaded = true;
    notify();
  });

/** Whether the stored entries are in memory, so a missing entry really is missing. */
export function useCacheLoaded() {
  return useSyncExternalStore(subscribeCache, () => loaded);
}

export function subscribeCache(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The cached value, or undefined. Returns the same object until it is written again. */
export function readCache<A>(key: string): A | undefined {
  return entries.get(key)?.value as A | undefined;
}

/** Stores `value` in memory and `stored` (a trimmed copy, by default the same) on disk. */
export function writeCache(key: string, value: unknown, stored: unknown = value) {
  // A response that lands after sign-out must not outlive the session.
  if (!isTitlecatSignedIn()) return;
  const savedAt = Date.now();
  entries.set(key, { value, savedAt });
  const evicted = overCap(retentionRule(key), entries);
  for (const old of evicted) entries.delete(old);
  notify();
  persist((store) => {
    store.put({ value: stored, savedAt } satisfies Entry, key);
    for (const old of evicted) store.delete(old);
  });
}

/** Keys starting with `prefix`, most recently written first. */
export function cacheKeys(prefix: string) {
  return [...entries]
    .filter(([key]) => key.startsWith(prefix))
    .toSorted(([, left], [, right]) => right.savedAt - left.savedAt)
    .map(([key]) => key);
}

export function clearCache() {
  entries.clear();
  notify();
  persist((store) => store.clear());
}

// Node unit tests import the stores built on this cache, and Node has no window.
if (typeof window !== "undefined") {
  subscribeTitlecatAuth(() => {
    if (!isTitlecatSignedIn()) clearCache();
  });
}
