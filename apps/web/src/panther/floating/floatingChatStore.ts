import type { ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

/** The floating chat card: whether it is open, and the session it shows, if any. */
export interface FloatingChatState {
  readonly open: boolean;
  readonly session: ScopedThreadRef | null;
  /** The unsent request for a new session, kept while the card is closed or the page changes. */
  readonly draft: string;
}

let state: FloatingChatState = { open: false, session: null, draft: "" };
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

export const readFloatingChatOpen = () => state.open;

export const setFloatingChatOpen = (open: boolean) => update({ open });

export const setFloatingChatDraft = (draft: string) => update({ draft });

export const showSessionInFloatingChat = (session: ScopedThreadRef | null) =>
  update({ session, open: true });
