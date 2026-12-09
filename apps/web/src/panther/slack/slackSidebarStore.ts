import { useSyncExternalStore } from "react";

import { requestTitlecat, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import {
  employeeStorageKey,
  readEmployeeItem,
  subscribeTitlecatEmployee,
  writeEmployeeItem,
} from "../titlecat/titlecatSession";
import {
  DEFAULT_SIDEBAR_PREFS,
  MAX_PREFS_BYTES,
  SIDEBAR_OP_TYPES,
  applySidebarOp,
  parseSidebarPrefs,
  prefsBytes,
  queueSidebarOp,
  rebaseSidebarOps,
  type SidebarOp,
  type SlackSidebarPrefs,
} from "./slackSidebar";

// The sidebar layout is saved to TitleCat so it follows the employee across devices. This
// browser keeps a copy per employee, plus the edits not yet saved, so it works offline; those
// edits upload once TitleCat answers, only as the employee who made them.

const STORAGE_KEY = "panther:slack:sidebar";
const ENDPOINT = "/api/preferences/slack-sidebar";
const FLUSH_DELAY_MS = 600;
const MAX_PENDING = 200;

export type SidebarSync = "syncing" | "synced" | "error";

export interface SidebarState {
  readonly prefs: SlackSidebarPrefs;
  /** Server revision `prefs` builds on; 0 before the first save. */
  readonly revision: number;
  /** Edits since that revision, re-applied when another device saved first. */
  readonly pending: ReadonlyArray<SidebarOp>;
  /** Too many offline edits to replay: the next save sends this device's copy as it is. */
  readonly replace: boolean;
  readonly sync: SidebarSync;
}

interface Remote {
  readonly value: unknown;
  readonly revision: number;
}

function readStored(): SidebarState {
  const empty: SidebarState = {
    prefs: DEFAULT_SIDEBAR_PREFS,
    revision: 0,
    pending: [],
    replace: false,
    sync: "syncing",
  };
  try {
    const raw = JSON.parse(readEmployeeItem(STORAGE_KEY) ?? "null") as {
      prefs?: unknown;
      revision?: unknown;
      pending?: unknown;
      replace?: unknown;
    } | null;
    if (raw === null) return empty;
    return {
      prefs: parseSidebarPrefs(raw.prefs),
      revision: typeof raw.revision === "number" ? raw.revision : 0,
      pending: Array.isArray(raw.pending)
        ? raw.pending.filter(
            (op): op is SidebarOp =>
              typeof op === "object" && op !== null && SIDEBAR_OP_TYPES.has(String(op.type)),
          )
        : [],
      replace: raw.replace === true,
      sync: "syncing",
    };
  } catch {
    return empty;
  }
}

let state: SidebarState = readStored();
/** Whether this session has read the saved layout yet; until then every sync pulls first. */
let pulled = false;
/** Bumped when the employee changes, so a sync still running for the last one stops. */
let generation = 0;
const listeners = new Set<() => void>();

function setState(next: SidebarState) {
  state = next;
  for (const listener of listeners) listener();
}

function persist() {
  writeEmployeeItem(
    STORAGE_KEY,
    JSON.stringify({
      prefs: state.prefs,
      revision: state.revision,
      pending: state.pending,
      replace: state.replace,
    }),
  );
}

// Another employee's layout and unsaved edits stay under their key, never uploaded as this one.
subscribeTitlecatEmployee(() => {
  generation += 1;
  pulled = false;
  queued = null;
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  setState(readStored());
});

function setSync(sync: SidebarSync) {
  if (state.sync !== sync) setState({ ...state, sync });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key !== employeeStorageKey(STORAGE_KEY)) return;
    setState({ ...readStored(), sync: state.sync });
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSlackSidebar<A>(select: (state: SidebarState) => A): A {
  return useSyncExternalStore(
    subscribe,
    () => select(state),
    () => select(state),
  );
}

/** Whether `userId` is on your Panther VIP list, for badges next to their name. */
export function useIsVip(userId: string | undefined): boolean {
  return useSlackSidebar((current) => userId !== undefined && current.prefs.vip.includes(userId));
}

/** The current layout, for code outside render. */
export const readSlackSidebarPrefs = () => state.prefs;

/** Applies an edit at once and saves it shortly after. */
export function updateSlackSidebar(op: SidebarOp) {
  const overflow = state.pending.length >= MAX_PENDING;
  setState({
    ...state,
    prefs: applySidebarOp(state.prefs, op),
    pending: overflow ? [] : queueSidebarOp(state.pending, op),
    replace: state.replace || overflow,
  });
  persist();
  scheduleFlush();
}

let flushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleFlush() {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void syncSlackSidebar(false);
  }, FLUSH_DELAY_MS);
}

type Outcome<A> = A | "conflict" | "failed";

const outcomeOf = (error: unknown) =>
  titlecatErrorCode(error) === "conflict" ? ("conflict" as const) : ("failed" as const);

async function getRemote(): Promise<Outcome<Remote>> {
  try {
    const remote = await requestTitlecat<Remote>(ENDPOINT);
    return { value: remote.value ?? null, revision: remote.revision ?? 0 };
  } catch (error) {
    return outcomeOf(error);
  }
}

async function putRemote(value: SlackSidebarPrefs, revision: number): Promise<Outcome<number>> {
  try {
    const saved = await requestTitlecat<Partial<Remote> | null>(ENDPOINT, {
      method: "PUT",
      body: { value, revision },
    });
    return typeof saved?.revision === "number" ? saved.revision : revision + 1;
  } catch (error) {
    return outcomeOf(error);
  }
}

const hasEdits = () => state.pending.length > 0 || state.replace;

let running: Promise<void> | null = null;
let queued: { pull: boolean } | null = null;

/**
 * Saves this device's edits and, with `pull`, first picks up changes saved elsewhere. Runs one
 * at a time; a call during a run queues one more.
 */
export function syncSlackSidebar(pull = true): Promise<void> {
  if (running !== null) {
    queued = { pull: pull || queued?.pull === true };
    return running;
  }
  const run = sync(pull).then(() => {
    running = null;
    const next = queued;
    queued = null;
    if (next !== null) void syncSlackSidebar(next.pull);
  });
  running = run;
  return run;
}

async function sync(pull: boolean) {
  if (employeeStorageKey(STORAGE_KEY) === null) return;
  const run = generation;
  const mustPull = pull || !pulled;
  if (!mustPull && !hasEdits()) return;
  let remote: Remote | null = null;
  if (mustPull) {
    const fetched = await getRemote();
    if (run !== generation) return;
    if (typeof fetched === "string") {
      setSync("error");
      return;
    }
    pulled = true;
    remote = fetched;
    // Nothing saved yet but this device has a layout, as for an employee's first sync.
    const firstUpload =
      remote.value === null &&
      JSON.stringify(state.prefs) !== JSON.stringify(DEFAULT_SIDEBAR_PREFS);
    if (!hasEdits() && !firstUpload) {
      setState({
        ...state,
        prefs: remote.value === null ? state.prefs : parseSidebarPrefs(remote.value),
        revision: remote.revision,
        sync: "synced",
      });
      persist();
      return;
    }
  }
  await save(remote, run);
}

async function save(fetched: Remote | null, run: number) {
  let remote = fetched;
  for (let attempt = 0; attempt < 2; attempt++) {
    const sent = state.pending;
    const value =
      remote === null || remote.value === null || state.replace
        ? state.prefs
        : rebaseSidebarOps(parseSidebarPrefs(remote.value), sent);
    if (prefsBytes(value) > MAX_PREFS_BYTES) {
      setSync("error");
      return;
    }
    setSync("syncing");
    const saved = await putRemote(value, remote?.revision ?? state.revision);
    if (run !== generation) return;
    if (typeof saved === "number") {
      // Edits made while the save was in flight stay pending on top of the saved value. A newer
      // draft can replace a sent one in the list, so match by identity rather than position.
      const rest = state.pending.filter((op) => !sent.includes(op));
      setState({
        prefs: rebaseSidebarOps(value, rest),
        revision: saved,
        pending: rest,
        replace: false,
        sync: rest.length > 0 ? "syncing" : "synced",
      });
      persist();
      if (rest.length > 0) scheduleFlush();
      return;
    }
    if (saved !== "conflict") {
      setSync("error");
      return;
    }
    // Another device saved first: take its value and replay this device's edits on top.
    const latest = await getRemote();
    if (run !== generation) return;
    if (typeof latest === "string") {
      setSync("error");
      return;
    }
    remote = latest;
    if (!state.replace) {
      setState({
        ...state,
        prefs: rebaseSidebarOps(parseSidebarPrefs(latest.value), state.pending),
        revision: latest.revision,
      });
      persist();
    }
  }
  // A second conflict in a row: the next sync tries again.
  setSync("error");
}
