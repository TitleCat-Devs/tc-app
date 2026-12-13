import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { SessionStatus } from "../links/itemSessionsApi";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

export type Publication = {
  ref: ScopedThreadRef;
  status: "pending" | "public" | "retry";
  id?: string;
  version?: number;
  updatedAt?: number;
  activity?: SessionStatus;
  completed?: boolean;
  settled?: boolean;
  archive?: "backfill" | "ready" | "upload";
  archiveStamp?: string;
  incomplete?: boolean;
  repair?: boolean;
};

const threads = new Map<string, Publication>();
const listeners = new Set<() => void>();
const requests = new Set<() => void>();
const pendingPrefix = "panther:pending-share:";

function emit() {
  for (const listener of listeners) listener();
}
export function onPublicationChange(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

onTitlecatSessionReset(() => {
  threads.clear();
  emit();
});

export function usePublication(ref: ScopedThreadRef) {
  return useSyncExternalStore(onPublicationChange, () => threads.get(scopedThreadKey(ref)));
}

export function readPublications(): ReadonlyMap<string, Publication> {
  return threads;
}

function remember(ref: ScopedThreadRef, pending: boolean) {
  try {
    const login = titlecatSessionId();
    if (!login) return;
    const key = pendingPrefix + JSON.stringify([login, ref.environmentId, ref.threadId]);
    if (pending) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // When storage is unavailable, the in-memory queue and server index still work.
  }
}

export function setPublication(entry: Publication) {
  threads.set(scopedThreadKey(entry.ref), entry);
  remember(entry.ref, entry.status !== "public");
  emit();
}

export function forgetPublication(ref: ScopedThreadRef) {
  remember(ref, false);
  if (threads.delete(scopedThreadKey(ref))) emit();
}

// A new thread might have no server copy at all if the first upload failed before a restart.
// Persist only acknowledged thread identities, scoped to this login. Never store conversation text.
export function restorePendingPublications() {
  const login = titlecatSessionId();
  if (!login) return;
  let keys: string[];
  try {
    keys = Object.keys(localStorage);
  } catch {
    return;
  }
  for (const key of keys) {
    if (!key.startsWith(pendingPrefix)) continue;
    try {
      const row: unknown = JSON.parse(key.slice(pendingPrefix.length));
      if (
        !Array.isArray(row) ||
        row.length !== 3 ||
        row[0] !== login ||
        typeof row[1] !== "string" ||
        typeof row[2] !== "string"
      )
        continue;
      const ref = scopeThreadRef(EnvironmentId.make(row[1]), ThreadId.make(row[2]));
      const id = scopedThreadKey(ref);
      if (!threads.has(id)) threads.set(id, { ref, status: "pending", repair: true });
    } catch {
      // Ignore a malformed entry without losing the remaining queue.
    }
  }
  emit();
}

export function restorePublications(entries: ReadonlyArray<Publication>) {
  for (const entry of entries) {
    const key = scopedThreadKey(entry.ref);
    const existing = threads.get(key);
    if (!existing) threads.set(key, entry);
    else if (!existing.id && entry.id)
      threads.set(key, { ...entry, status: existing.status, repair: true });
  }
  emit();
}

export function onRequestPublication(run: () => void) {
  requests.add(run);
  return () => requests.delete(run);
}

/** A send receipt or explicit sharing action establishes ownership. A sidebar row alone never does. */
export function requestPublication(ref: ScopedThreadRef) {
  if (typeof window === "undefined" || !titlecatSessionId()) return;
  const existing = threads.get(scopedThreadKey(ref));
  setPublication({ ...existing, ref, status: "pending" });
  for (const run of requests) run();
}
