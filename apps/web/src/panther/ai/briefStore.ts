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
  | { readonly status: "ready"; readonly brief: PantherBrief }
  | { readonly status: "unavailable" }
  | { readonly status: "error" };

const DEBOUNCE_MS = 400;
const STORAGE_PREFIX = "panther:brief:";

interface Pending {
  readonly timer: number | undefined;
  readonly controller: AbortController;
}

const entries = new Map<string, BriefEntry>();
const pending = new Map<string, Pending>();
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

export const briefKey = (item: BriefItem) =>
  `${item.kind}:${item.id}\u0000${
    item.version ??
    contentHash(`${item.title}\u0000${item.instructions ?? ""}\u0000${item.context}`)
  }`;

function notify() {
  for (const listener of listeners) listener();
}

function setEntry(key: string, entry: BriefEntry | undefined) {
  if (entry === undefined) entries.delete(key);
  else entries.set(key, entry);
  notify();
}

function readStored(key: string): PantherBrief | undefined {
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + key);
    return raw === null ? undefined : (JSON.parse(raw) as PantherBrief);
  } catch {
    return undefined;
  }
}

function writeStored(key: string, brief: PantherBrief) {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(brief));
  } catch {
    // Storage full or blocked: the in-memory cache still serves this session.
  }
}

// Fills the memory cache from sessionStorage on first read, so a reload shows the brief at once.
function readEntry(key: string): BriefEntry | undefined {
  const cached = entries.get(key);
  if (cached !== undefined) return cached;
  const stored = readStored(key);
  if (stored === undefined) return undefined;
  const entry: BriefEntry = { status: "ready", brief: stored };
  entries.set(key, entry);
  return entry;
}

function cancel(key: string) {
  const running = pending.get(key);
  if (running === undefined) return;
  window.clearTimeout(running.timer);
  running.controller.abort();
  pending.delete(key);
}

async function run(
  key: string,
  item: BriefItem,
  environmentId: EnvironmentId,
  signal: AbortSignal,
) {
  const context =
    item.context.length > PANTHER_BRIEF_CONTEXT_MAX_LENGTH
      ? item.context.slice(-PANTHER_BRIEF_CONTEXT_MAX_LENGTH)
      : item.context;
  const result = await runAtomCommand(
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
  if (signal.aborted || isAtomCommandInterrupted(result)) return;
  pending.delete(key);
  if (result._tag === "Success") {
    writeStored(key, result.value);
    setEntry(key, { status: "ready", brief: result.value });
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

function start(item: BriefItem, environmentId: EnvironmentId, delayMs: number) {
  const key = briefKey(item);
  cancel(key);
  const controller = new AbortController();
  const timer =
    delayMs > 0
      ? window.setTimeout(() => void run(key, item, environmentId, controller.signal), delayMs)
      : undefined;
  pending.set(key, { timer, controller });
  setEntry(key, { status: "loading" });
  if (timer === undefined) void run(key, item, environmentId, controller.signal);
}

/**
 * Asks for `item`'s brief while the caller holds it, after a short pause so flicking through
 * items doesn't start one per item. Releasing the last hold cancels a brief still on its way.
 */
export function holdBrief(item: BriefItem, environmentId: EnvironmentId): () => void {
  const key = briefKey(item);
  holders.set(key, (holders.get(key) ?? 0) + 1);
  const current = readEntry(key);
  // A failed or unavailable brief tries again on the next visit; a provider may be ready by then.
  if (current === undefined || current.status === "error" || current.status === "unavailable") {
    start(item, environmentId, DEBOUNCE_MS);
  }
  return () => {
    const remaining = (holders.get(key) ?? 1) - 1;
    if (remaining > 0) {
      holders.set(key, remaining);
      return;
    }
    holders.delete(key);
    if (pending.has(key)) {
      cancel(key);
      setEntry(key, undefined);
    }
  };
}

export function regenerateBrief(item: BriefItem, environmentId: EnvironmentId) {
  start(item, environmentId, 0);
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
    () => readEntry(key),
    () => readEntry(key),
  );
}
