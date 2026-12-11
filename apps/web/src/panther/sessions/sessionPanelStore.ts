import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "panther:session-panel";

/** The `active` key of the tab that starts a new session. */
export const NEW_SESSION_TAB = "new";

/** The sessions open beside every Panther page, so a session stays put while you move between them. */
export interface SessionPanelState {
  readonly open: boolean;
  readonly maximized: boolean;
  readonly tabs: ReadonlyArray<ScopedThreadRef>;
  /** Whether the new-session tab is open; it sits after the session tabs. */
  readonly newTab: boolean;
  /** Key of the shown tab, by `scopedThreadKey` or `NEW_SESSION_TAB`; null when none is open. */
  readonly active: string | null;
}

const EMPTY: SessionPanelState = {
  open: false,
  maximized: false,
  tabs: [],
  newTab: false,
  active: null,
};

function readState(): SessionPanelState {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return EMPTY;
    const { open, tabs, newTab, active } = parsed as Record<string, unknown>;
    const refs = Array.isArray(tabs)
      ? tabs.flatMap((tab: unknown) => {
          const { environmentId, threadId } = (tab ?? {}) as Record<string, unknown>;
          return typeof environmentId === "string" && typeof threadId === "string"
            ? [scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId))]
            : [];
        })
      : [];
    const keys = tabKeys({ tabs: refs, newTab: newTab === true });
    return {
      open: open === true,
      maximized: false,
      tabs: refs,
      newTab: newTab === true,
      active: typeof active === "string" && keys.includes(active) ? active : (keys[0] ?? null),
    };
  } catch {
    return EMPTY;
  }
}

let state = readState();
const listeners = new Set<() => void>();
let newSessionDraft = "";

function update(next: SessionPanelState) {
  state = next;
  try {
    const { open, tabs, newTab, active } = next;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ open, tabs, newTab, active }));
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

export function readSessionPanelActive(): string | null {
  return state.active;
}

/** Tab keys in strip order. */
function tabKeys(panel: Pick<SessionPanelState, "tabs" | "newTab">): ReadonlyArray<string> {
  const keys = panel.tabs.map(scopedThreadKey);
  return panel.newTab ? [...keys, NEW_SESSION_TAB] : keys;
}

/** Shows `ref` in the panel, opening it, and adds a tab when it isn't open yet. */
export function openSessionInPanel(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  const tabs = state.tabs.some((tab) => scopedThreadKey(tab) === key)
    ? state.tabs
    : [...state.tabs, ref];
  update({ ...state, open: true, tabs, active: key });
}

/** Opens the panel on the new-session tab, adding it when it isn't open yet. */
export function openNewSessionTab() {
  update({ ...state, open: true, newTab: true, active: NEW_SESSION_TAB });
}

/** The new-session tab became `ref`: the session takes its place. */
export function replaceNewSessionTab(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  const tabs = state.tabs.some((tab) => scopedThreadKey(tab) === key)
    ? state.tabs
    : [...state.tabs, ref];
  newSessionDraft = "";
  update({ ...state, open: true, tabs, newTab: false, active: key });
}

export function selectSessionTab(key: string) {
  update({ ...state, active: key });
}

/** Closes a tab and shows its neighbour; closing the last one closes the panel. */
export function closeSessionTab(key: string) {
  const keys = tabKeys(state);
  const index = keys.indexOf(key);
  if (index === -1) return;
  const remaining = keys.toSpliced(index, 1);
  const tabs =
    key === NEW_SESSION_TAB ? state.tabs : state.tabs.filter((tab) => scopedThreadKey(tab) !== key);
  if (key === NEW_SESSION_TAB) newSessionDraft = "";
  const active =
    state.active === key
      ? (remaining[Math.min(index, remaining.length - 1)] ?? null)
      : state.active;
  update({
    ...state,
    tabs,
    newTab: state.newTab && key !== NEW_SESSION_TAB,
    active,
    open: state.open && remaining.length > 0,
  });
}

export function setSessionPanelOpen(open: boolean) {
  update({ ...state, open, maximized: open && state.maximized });
}

export function toggleSessionPanelMaximized() {
  if (!state.open) return;
  update({ ...state, maximized: !state.maximized });
}

/** What was typed in the new-session tab, kept while another tab is shown. */
export function readNewSessionDraft(): string {
  return newSessionDraft;
}

export function writeNewSessionDraft(text: string) {
  newSessionDraft = text;
}
