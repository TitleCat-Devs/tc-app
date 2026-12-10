import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "panther:session-panel";

/** The sessions open beside every Panther page, so a session stays put while you move between them. */
export interface SessionPanelState {
  readonly open: boolean;
  readonly maximized: boolean;
  readonly tabs: ReadonlyArray<ScopedThreadRef>;
  /** Key of the shown tab, by `scopedThreadKey`; null when none is open. */
  readonly active: string | null;
}

const EMPTY: SessionPanelState = { open: false, maximized: false, tabs: [], active: null };

function readState(): SessionPanelState {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return EMPTY;
    const { open, tabs, active } = parsed as Record<string, unknown>;
    const refs = Array.isArray(tabs)
      ? tabs.flatMap((tab: unknown) => {
          const { environmentId, threadId } = (tab ?? {}) as Record<string, unknown>;
          return typeof environmentId === "string" && typeof threadId === "string"
            ? [scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId))]
            : [];
        })
      : [];
    const keys = refs.map(scopedThreadKey);
    return {
      open: open === true,
      maximized: false,
      tabs: refs,
      active: typeof active === "string" && keys.includes(active) ? active : (keys[0] ?? null),
    };
  } catch {
    return EMPTY;
  }
}

let state = readState();
const listeners = new Set<() => void>();

function update(next: SessionPanelState) {
  state = next;
  try {
    const { open, tabs, active } = next;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ open, tabs, active }));
  } catch {
    // Storage can be unavailable (private windows); the panel still works for this session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSessionPanel<A>(select: (state: SessionPanelState) => A): A {
  return useSyncExternalStore(subscribe, () => select(state));
}

export function readSessionPanelOpen(): boolean {
  return state.open;
}

/** Shows `ref` in the panel, opening it, and adds a tab when it isn't open yet. */
export function openSessionInPanel(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  const tabs = state.tabs.some((tab) => scopedThreadKey(tab) === key)
    ? state.tabs
    : [...state.tabs, ref];
  update({ ...state, open: true, tabs, active: key });
}

export function selectSessionTab(key: string) {
  update({ ...state, active: key });
}

/** Closes a tab and shows its neighbour; closing the last one closes the panel. */
export function closeSessionTab(key: string) {
  const index = state.tabs.findIndex((tab) => scopedThreadKey(tab) === key);
  if (index === -1) return;
  const tabs = state.tabs.toSpliced(index, 1);
  const neighbour = tabs[Math.min(index, tabs.length - 1)];
  const active =
    state.active === key ? (neighbour ? scopedThreadKey(neighbour) : null) : state.active;
  update({ ...state, tabs, active, open: state.open && tabs.length > 0 });
}

export function setSessionPanelOpen(open: boolean) {
  update({ ...state, open, maximized: open && state.maximized });
}

export function toggleSessionPanelMaximized() {
  if (!state.open) return;
  update({ ...state, maximized: !state.maximized });
}
