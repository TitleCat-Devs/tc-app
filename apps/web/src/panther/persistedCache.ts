import { useSyncExternalStore } from "react";

import { expiredKeys, overCap, retentionRule } from "./cacheRetention";
import {
  CHROME_DRAFT_CACHE_PREFIX,
  CHROME_RECORD_DRAFT_CACHE_PREFIX,
  isChromeSidePanel,
} from "./chrome-extension/runtime";
import { titlecatAuthReady, titlecatSessionId } from "./titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "./titlecat/titlecatSession";

/**
 * Panther's last-known remote data, in memory and mirrored to IndexedDB so sections open at once
 * after a restart. It holds only the signed-in employee's data: a session reset wipes it. Without
 * IndexedDB nothing survives a restart. `cacheRetention.ts` bounds what it keeps.
 */

interface Entry {
  readonly value: unknown;
  readonly savedAt: number;
  readonly sessionId: string;
}

const STORE = "entries";
// Version 3 persisted Gmail in plaintext. Drop only these ranges before reading the other
// sections, which also include the references needed to restore unsent work.
const CACHE_VERSION = 4;
const memoryOnly = (key: string) => key.startsWith("mail:") || key.startsWith("seen:mail");
const extensionCache = isChromeSidePanel();
const cacheSessionId = (key = "") =>
  extensionCache && !key.startsWith(CHROME_RECORD_DRAFT_CACHE_PREFIX)
    ? window.location.origin
    : titlecatSessionId();
const cacheAllows = (key: string) =>
  !extensionCache ||
  key.startsWith(CHROME_DRAFT_CACHE_PREFIX) ||
  key.startsWith(CHROME_RECORD_DRAFT_CACHE_PREFIX);
const entries = new Map<string, Entry>();
const discardedWhileLoading = new Set<(key: string) => boolean>();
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
  const open = indexedDB.open("panther-cache", CACHE_VERSION);
  open.onupgradeneeded = (event) => {
    if (
      event.oldVersion === 3 &&
      open.transaction &&
      open.result.objectStoreNames.contains(STORE)
    ) {
      const entries = open.transaction.objectStore(STORE);
      for (const prefix of ["mail:", "seen:mail"])
        entries.delete(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      return;
    }
    if (open.result.objectStoreNames.contains(STORE)) open.result.deleteObjectStore(STORE);
    open.result.createObjectStore(STORE);
  };
  open.onsuccess = () => {
    open.result.onversionchange = () => open.result.close();
    resolve(open.result);
  };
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
    await titlecatAuthReady;
    const sessionId = cacheSessionId();
    const epoch = titlecatSessionEpoch();
    if (!sessionId) {
      persist((store) => store.clear());
      return;
    }
    const store = db.transaction(STORE).objectStore(STORE);
    const [keys, values] = await Promise.all([
      result(store.getAllKeys()),
      result(store.getAll() as IDBRequest<Entry[]>),
    ]);
    if (epoch !== titlecatSessionEpoch() || sessionId !== cacheSessionId()) return;
    const stored = new Map(keys.map((key, index) => [String(key), values[index]!]));
    const expired = expiredKeys(stored, Date.now());
    for (const [key, entry] of stored) {
      if (
        memoryOnly(key) ||
        !cacheAllows(key) ||
        entry.sessionId !== cacheSessionId(key) ||
        [...discardedWhileLoading].some((matches) => matches(key))
      )
        expired.push(key);
    }
    if (expired.length > 0)
      persist((writable) => {
        for (const key of expired) if (!entries.has(key)) writable.delete(key);
      });
    for (const key of expired) stored.delete(key);
    for (const [key, entry] of stored) {
      // A write made while loading is newer than what was stored.
      if (!entries.has(key)) entries.set(key, entry);
    }
  })
  .catch(() => undefined)
  .finally(() => {
    discardedWhileLoading.clear();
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
  const sessionId = cacheSessionId(key);
  if (sessionId === null || !cacheAllows(key)) return;
  const savedAt = Date.now();
  entries.set(key, { value, savedAt, sessionId });
  const evicted = overCap(retentionRule(key), entries);
  for (const old of evicted) entries.delete(old);
  notify();
  if (memoryOnly(key)) return;
  persist((store) => {
    store.put({ value: stored, savedAt, sessionId } satisfies Entry, key);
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

function clearCache() {
  entries.clear();
  notify();
  persist((store) => store.clear());
}

/** Drops the entries whose keys start with `prefix`, leaving other sections' data. */
export function clearCacheKeys(prefix: string) {
  discard((key) => key.startsWith(prefix));
}

export function clearCacheKey(key: string) {
  discard((candidate) => candidate === key);
}

function discard(matches: (key: string) => boolean) {
  if (!loaded) discardedWhileLoading.add(matches);
  const keys = [...entries.keys()].filter(matches);
  if (keys.length === 0) return;
  for (const key of keys) entries.delete(key);
  notify();
  const stored = keys.filter((key) => !memoryOnly(key));
  if (stored.length) persist((store) => stored.forEach((key) => store.delete(key)));
}

onTitlecatSessionReset(() => {
  if (extensionCache) clearCacheKeys(CHROME_RECORD_DRAFT_CACHE_PREFIX);
  else clearCache();
});
