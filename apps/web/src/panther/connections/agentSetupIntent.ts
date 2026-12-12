import { useSyncExternalStore } from "react";

import { randomUUID } from "../../lib/utils";
import { subscribeTitlecatAuth, titlecatSessionId } from "../titlecat/titlecatAdmin";

let intent: string | null = null;
const listeners = new Set<() => void>();

function setIntent(next: string | null) {
  if (intent === next) return;
  intent = next;
  for (const listener of listeners) listener();
}

// Only the window that completed the approved desktop login receives the intent.
if (typeof window !== "undefined") {
  let session = titlecatSessionId();
  subscribeTitlecatAuth((includeTools) => {
    const next = titlecatSessionId();
    if (includeTools || next !== session) setIntent(includeTools && next ? randomUUID() : null);
    session = next;
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function finishAgentSetupIntent(id: string) {
  if (intent === id) setIntent(null);
}

export function useAgentSetupIntent() {
  return useSyncExternalStore(subscribe, () => intent);
}
