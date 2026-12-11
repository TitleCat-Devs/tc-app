import { useSyncExternalStore } from "react";

/** The floating quick-prompt card: whether it is open, and its unsent prompt draft. */
export interface FloatingChatState {
  readonly open: boolean;
  /** The unsent prompt, kept while the card is closed or the page changes. */
  readonly draft: string;
}

let state: FloatingChatState = { open: false, draft: "" };
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function update(next: Partial<FloatingChatState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function useFloatingChat<A>(select: (state: FloatingChatState) => A): A {
  return useSyncExternalStore(subscribe, () => select(state));
}

export const setFloatingChatOpen = (open: boolean) => update({ open });

export const setFloatingChatDraft = (draft: string) => update({ draft });
