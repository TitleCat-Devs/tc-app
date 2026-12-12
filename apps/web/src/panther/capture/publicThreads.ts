import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

type Publication = {
  ref: ScopedThreadRef;
  status: "pending" | "public" | "retry" | "withheld";
  id?: string;
  updatedAt?: number;
};

const threads = new Map<string, Publication>();
const listeners = new Set<() => void>();
const requests = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

onTitlecatSessionReset(() => {
  threads.clear();
  emit();
});

export function usePublication(ref: ScopedThreadRef) {
  return useSyncExternalStore(subscribe, () => threads.get(scopedThreadKey(ref)));
}

export function readPublications(): ReadonlyMap<string, Publication> {
  return threads;
}

export function setPublication(entry: Publication) {
  threads.set(scopedThreadKey(entry.ref), entry);
  emit();
}

export function restorePublications(entries: ReadonlyArray<Publication>) {
  const size = threads.size;
  for (const entry of entries) {
    const key = scopedThreadKey(entry.ref);
    if (!threads.has(key)) threads.set(key, entry);
  }
  if (threads.size !== size) emit();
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
