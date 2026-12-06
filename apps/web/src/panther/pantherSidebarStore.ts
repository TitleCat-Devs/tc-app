import { useSyncExternalStore } from "react";

const STORAGE_KEY = "panther:sidebar";

export interface PantherSidebarLayout {
  /** Hides the agent sessions while a section nav fills the sidebar. */
  readonly sessionsCollapsed: boolean;
  /** The section nav's height in px after the user drags the divider; null sizes it to fit. */
  readonly sectionHeight: number | null;
}

const DEFAULT_LAYOUT: PantherSidebarLayout = { sessionsCollapsed: false, sectionHeight: null };

function readLayout(): PantherSidebarLayout {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_LAYOUT;
    const { sessionsCollapsed, sectionHeight } = parsed as Record<string, unknown>;
    return {
      sessionsCollapsed: sessionsCollapsed === true,
      sectionHeight:
        typeof sectionHeight === "number" && Number.isFinite(sectionHeight) ? sectionHeight : null,
    };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

let layout = readLayout();
const listeners = new Set<() => void>();

export function updatePantherSidebarLayout(patch: Partial<PantherSidebarLayout>) {
  layout = { ...layout, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage can be unavailable (private windows); the layout still applies for this session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePantherSidebarLayout<A>(select: (layout: PantherSidebarLayout) => A): A {
  return useSyncExternalStore(subscribe, () => select(layout));
}
