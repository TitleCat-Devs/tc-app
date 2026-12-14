import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import {
  subscribeTitlecatAuth,
  titlecatSessionId,
  withdrawPendingAgentConsent,
} from "../titlecat/titlecatAdmin";

// Disconnect survives restarts until the next approved desktop sign-in.
const OPT_OUT_KEY = "panther:agent-tools-disconnected";
export function readAutomaticAgentAccess() {
  return !readLocalStorageValue(OPT_OUT_KEY, false, Schema.Boolean);
}

export function useAutomaticAgentAccess() {
  const [disconnected] = useLocalStorage(OPT_OUT_KEY, false, Schema.Boolean);
  return !disconnected;
}

export function setAgentToolsDisconnected(disconnected: boolean) {
  if (disconnected) {
    withdrawPendingAgentConsent();
    setIntent(null);
  }
  writeLocalStorageValue(OPT_OUT_KEY, disconnected, false, Schema.Boolean);
}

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
    if (includeTools && next) {
      setAgentToolsDisconnected(false);
      setIntent(randomUUID());
    } else if (next !== session) {
      setIntent(null);
    }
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
