import {
  type EnvironmentId,
  PANTHER_BRIEF_CONTEXT_MAX_LENGTH,
  type PantherBrief,
  type PantherBriefKind,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { cacheReady, readCache, writeCache } from "../persistedCache";
import { requestTitlecat } from "../titlecat/titlecatAdmin";

export const pantherBriefCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panther:brief",
  tag: WS_METHODS.pantherBrief,
});

/** One workspace item a brief or an ask is about. */
export interface BriefItem {
  /** Stable across visits, such as `mail:<threadId>`. */
  readonly id: string;
  /** Changes when the item's content does; a new version is a new brief. Defaults to a hash of the content. */
  readonly version?: string;
  readonly kind: PantherBriefKind;
  readonly title: string;
  /** Plain text the brief is written from; cut to the server's limit. */
  readonly context: string;
  readonly instructions?: string;
}

export type BriefEntry =
  | { readonly status: "loading" }
  /** `updating`: a brief saved for an older version shows while the current one is written. */
  | { readonly status: "ready"; readonly brief: PantherBrief; readonly updating: boolean }
  | { readonly status: "unavailable" }
  | { readonly status: "error" };

const DEBOUNCE_MS = 400;

interface SavedBrief {
  readonly version: string | null;
  readonly brief: PantherBrief | null;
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

function keepLocal(item: BriefItem, brief: PantherBrief) {
  writeCache(localKey(item), { version: itemVersion(item), brief } satisfies SavedBrief);
}

function localBrief(item: BriefItem) {
  const local = readCache<SavedBrief>(localKey(item));
  return local?.brief && local.version === itemVersion(item) ? local.brief : undefined;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      resolve();
    });
  });

async function generate(item: BriefItem, environmentId: EnvironmentId, signal: AbortSignal) {
  const context =
    item.context.length > PANTHER_BRIEF_CONTEXT_MAX_LENGTH
      ? item.context.slice(-PANTHER_BRIEF_CONTEXT_MAX_LENGTH)
      : item.context;
  return runAtomCommand(
    appAtomRegistry,
    pantherBriefCommand,
    {
      environmentId,
      input: {
        kind: item.kind,
        title: item.title.slice(0, 500),
        context,
        ...(item.instructions ? { instructions: item.instructions.slice(0, 2_000) } : {}),
      },
    },
    { reportFailure: false, signal },
  );
}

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
    let brief = localBrief(item);
    let saved: SavedBrief | null = null;
    if (brief === undefined) {
      saved = await readSaved(item, signal);
      if (signal.aborted) return;
      if (saved?.brief && saved.version === itemVersion(item)) {
        brief = saved.brief;
        keepLocal(item, brief);
      }
    }
    if (brief !== undefined) {
      pending.delete(key);
      setEntry(key, { status: "ready", brief, updating: false });
      return;
    }
    if (saved?.brief) {
      previous = saved.brief;
      setEntry(key, { status: "ready", brief: saved.brief, updating: true });
    }
    await pause(DEBOUNCE_MS, signal);
    if (signal.aborted) return;
  }
  const result = await generate(item, environmentId, signal);
  if (signal.aborted || isAtomCommandInterrupted(result)) return;
  pending.delete(key);
  if (result._tag === "Success") {
    setEntry(key, { status: "ready", brief: result.value, updating: false });
    keepLocal(item, result.value);
    save(item, result.value);
    return;
  }
  if (previous !== undefined) {
    setEntry(key, { status: "ready", brief: previous, updating: false });
    return;
  }
  const failure = squashAtomCommandFailure(result);
  const unavailable =
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    failure._tag === "PantherAssistUnavailableError";
  setEntry(key, { status: unavailable ? "unavailable" : "error" });
}

function readyBrief(key: string) {
  const entry = entries.get(key);
  return entry?.status === "ready" ? entry.brief : undefined;
}

function start(item: BriefItem, environmentId: EnvironmentId, rewrite: boolean) {
  const key = briefKey(item);
  pending.get(key)?.abort();
  const controller = new AbortController();
  pending.set(key, controller);
  const shown = readyBrief(key);
  setEntry(
    key,
    shown === undefined ? { status: "loading" } : { status: "ready", brief: shown, updating: true },
  );
  void load(key, item, environmentId, rewrite, controller.signal);
}

/**
 * Loads `item`'s brief while the caller holds it. Releasing the last hold cancels a brief still
 * on its way.
 */
export function holdBrief(item: BriefItem, environmentId: EnvironmentId): () => void {
  const key = briefKey(item);
  holders.set(key, (holders.get(key) ?? 0) + 1);
  const local = entries.has(key) ? undefined : localBrief(item);
  if (local !== undefined) setEntry(key, { status: "ready", brief: local, updating: false });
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
