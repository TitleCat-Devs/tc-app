import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { cacheReady, readCache, writeCache } from "../persistedCache";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import type { PantherBrief, PantherBriefKind } from "./briefPrompt";
import { type BriefSession, isBriefSessionKept, runBriefThread } from "./briefThread";

/** One workspace item a brief or an ask is about. */
export interface BriefItem {
  /** Stable across visits, such as `mail:<threadId>`. */
  readonly id: string;
  /** Changes when the item's content does; a new version is a new brief. Defaults to a hash of the content. */
  readonly version?: string;
  readonly kind: PantherBriefKind;
  readonly title: string;
  /** Plain text the brief is written from; the newest end is kept when it is long. */
  readonly context: string;
  readonly instructions?: string;
}

export type BriefEntry =
  | { readonly status: "loading" }
  /** `updating`: a brief saved for an older version shows while the current one is written. */
  | {
      readonly status: "ready";
      readonly brief: PantherBrief;
      readonly updating: boolean;
      /** The thread that wrote it, while that thread is kept and on this device. */
      readonly session: BriefSession | null;
    }
  | { readonly status: "unavailable" }
  | { readonly status: "error" };

const DEBOUNCE_MS = 400;

interface SavedBrief {
  readonly version: string | null;
  readonly brief: PantherBrief | null;
}

interface LocalBrief extends SavedBrief {
  readonly session?: BriefSession;
}

interface Shown {
  readonly brief: PantherBrief;
  readonly session: BriefSession | null;
}

const entries = new Map<string, BriefEntry>();
const pending = new Map<string, AbortController>();
const holders = new Map<string, number>();
const listeners = new Set<() => void>();

// FNV-1a: cheap enough to run on every render of the open item.
export function contentHash(text: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const itemVersion = (item: BriefItem) =>
  item.version ?? contentHash(`${item.title}\u0000${item.instructions ?? ""}\u0000${item.context}`);

export const briefKey = (item: BriefItem) => `${item.kind}:${item.id}\u0000${itemVersion(item)}`;

function notify() {
  for (const listener of listeners) listener();
}

// Briefs no view holds stay for quick returns, up to this many; older ones reload from the cache.
const KEPT_ENTRIES = 200;

function setEntry(key: string, entry: BriefEntry | undefined) {
  if (entry === undefined) entries.delete(key);
  else entries.set(key, entry);
  for (const old of entries.keys()) {
    if (entries.size <= KEPT_ENTRIES) break;
    if (!holders.has(old) && !pending.has(old)) entries.delete(old);
  }
  notify();
}

// Briefs are saved on the TitleCat server per employee and item, so every visit and every device
// shows the same brief until the item changes. Signed out, briefs live only in memory.
function readSaved(item: BriefItem, signal: AbortSignal): Promise<SavedBrief | null> {
  return requestTitlecat<SavedBrief>("/api/briefs", { query: { item: item.id }, signal }).catch(
    () => null,
  );
}

function save(item: BriefItem, brief: PantherBrief) {
  // The brief is already on screen; one that fails to save is written again on the next visit.
  void requestTitlecat("/api/briefs", {
    method: "PUT",
    body: { item: item.id, version: itemVersion(item), brief },
  }).catch(() => undefined);
}

// A copy of recent briefs on this device, so a saved brief shows on the first frame after a
// restart instead of after the server read. `cacheRetention.ts` caps how many it keeps.
const localKey = (item: BriefItem) => `brief:${item.id}`;

function keepLocal(item: BriefItem, shown: Shown) {
  writeCache(localKey(item), {
    version: itemVersion(item),
    brief: shown.brief,
    ...(shown.session === null ? {} : { session: shown.session }),
  } satisfies LocalBrief);
}

function localBrief(item: BriefItem): Shown | undefined {
  const local = readCache<LocalBrief>(localKey(item));
  if (!local?.brief || local.version !== itemVersion(item)) return undefined;
  const session = local.session && isBriefSessionKept(local.session) ? local.session : null;
  return { brief: local.brief, session };
}

const ready = (shown: Shown, updating = false): BriefEntry => ({
  status: "ready",
  ...shown,
  updating,
});

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      resolve();
    });
  });

/**
 * Shows the saved brief when it was written from this version of the item; otherwise writes one
 * with the user's agent, after a short pause so flicking through items doesn't start one each.
 * `rewrite` skips both and writes a new brief right away.
 */
async function load(
  key: string,
  item: BriefItem,
  environmentId: EnvironmentId,
  rewrite: boolean,
  signal: AbortSignal,
) {
  let previous = rewrite ? readyBrief(key) : undefined;
  if (!rewrite) {
    await cacheReady;
    if (signal.aborted) return;
    let shown = localBrief(item);
    let saved: SavedBrief | null = null;
    if (shown === undefined) {
      saved = await readSaved(item, signal);
      if (signal.aborted) return;
      if (saved?.brief && saved.version === itemVersion(item)) {
        shown = { brief: saved.brief, session: null };
        keepLocal(item, shown);
      }
    }
    if (shown !== undefined) {
      pending.delete(key);
      setEntry(key, ready(shown));
      return;
    }
    if (saved?.brief) {
      previous = { brief: saved.brief, session: null };
      setEntry(key, ready(previous, true));
    }
    await pause(DEBOUNCE_MS, signal);
    if (signal.aborted) return;
  }
  // A thrown failure must still end the skeleton.
  const result = await runBriefThread(item, environmentId, signal).catch(
    () => ({ _tag: "failed" }) as const,
  );
  if (signal.aborted || result._tag === "aborted") return;
  pending.delete(key);
  if (result._tag === "brief") {
    const shown = { brief: result.brief, session: result.session };
    setEntry(key, ready(shown));
    keepLocal(item, shown);
    save(item, result.brief);
    return;
  }
  if (previous !== undefined) {
    setEntry(key, ready(previous));
    return;
  }
  setEntry(key, { status: result._tag === "unavailable" ? "unavailable" : "error" });
}

function readyBrief(key: string): Shown | undefined {
  const entry = entries.get(key);
  return entry?.status === "ready" ? { brief: entry.brief, session: entry.session } : undefined;
}

function start(item: BriefItem, environmentId: EnvironmentId, rewrite: boolean) {
  const key = briefKey(item);
  pending.get(key)?.abort();
  const controller = new AbortController();
  pending.set(key, controller);
  const shown = readyBrief(key);
  setEntry(key, shown === undefined ? { status: "loading" } : ready(shown, true));
  void load(key, item, environmentId, rewrite, controller.signal);
}

/**
 * Loads `item`'s brief while the caller holds it. Releasing the last hold stops a brief still
 * being written.
 */
export function holdBrief(item: BriefItem, environmentId: EnvironmentId): () => void {
  const key = briefKey(item);
  holders.set(key, (holders.get(key) ?? 0) + 1);
  const local = entries.has(key) ? undefined : localBrief(item);
  if (local !== undefined) setEntry(key, ready(local));
  const current = entries.get(key);
  // A failed or unavailable brief tries again on the next visit; a provider may be ready by then.
  if (current === undefined || current.status === "error" || current.status === "unavailable") {
    start(item, environmentId, false);
  }
  return () => {
    const remaining = (holders.get(key) ?? 1) - 1;
    if (remaining > 0) {
      holders.set(key, remaining);
      return;
    }
    holders.delete(key);
    const running = pending.get(key);
    if (running !== undefined) {
      running.abort();
      pending.delete(key);
      setEntry(key, undefined);
    }
  };
}

export function regenerateBrief(item: BriefItem, environmentId: EnvironmentId) {
  start(item, environmentId, true);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBriefEntry(key: string): BriefEntry | undefined {
  return useSyncExternalStore(
    subscribe,
    () => entries.get(key),
    () => entries.get(key),
  );
}
