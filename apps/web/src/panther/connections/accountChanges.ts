import { randomUUID } from "../../lib/utils";
import type { ConnectionProvider } from "../titlecat/workspaceApi";

type Source = ConnectionProvider | "granola";
type Listener = (source: Source, reason: "changed" | "rejected" | "other-window") => void;
const listeners = new Set<Listener>();
const keys: Record<Source, string> = {
  granola: "panther:granola-change",
  google: "panther:provider-change:google",
  slack: "panther:provider-change:slack",
};

export function accountRevision(source: Source) {
  return localStorage.getItem(keys[source]);
}

export function onAccountChange(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function accountChanged(source: Source, reason: "changed" | "rejected" = "changed") {
  for (const listener of listeners) listener(source, reason);
  // Only successful credential changes apply to other windows. A rejection may
  // be a late response from a window that hasn't seen a new credential yet.
  if (reason === "rejected") return;
  try {
    localStorage.setItem(keys[source], randomUUID());
  } catch {
    // This window has already dropped the old account.
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    for (const source of ["granola", "google", "slack"] as const) {
      if (event.key === keys[source]) {
        for (const listener of listeners) listener(source, "other-window");
      }
    }
  });
}
