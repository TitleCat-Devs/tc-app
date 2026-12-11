import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { isTitlecatSignedIn, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import type { ItemRef } from "./itemRef";
import { fetchHandoffSuggestions, postHandoff } from "./itemSessionsApi";

// Each hand-off's prompt is recorded, so the next similar item suggests it.

/** Remembers that this employee handed `items` to the session with `prompt`; best effort. */
export function recordHandoff(
  ref: ScopedThreadRef,
  prompt: string,
  items: ReadonlyArray<ItemRef>,
): void {
  const text = prompt.trim();
  if (text === "" || items.length === 0 || !isTitlecatSignedIn()) return;
  void postHandoff({
    environmentId: ref.environmentId,
    threadId: ref.threadId,
    prompt: text,
    items,
  }).then(
    () => forgetSuggestions(),
    (error: unknown) => {
      // Until the endpoint is deployed it answers 404, and nothing is lost by skipping one.
      if (titlecatErrorStatus(error) !== 404) console.error("Couldn't record the hand-off", error);
    },
  );
}

const RETRY_UNAVAILABLE_MS = 10 * 60_000;
const KEPT_SUGGESTIONS = 100;
const EMPTY: ReadonlyArray<string> = [];

const suggestions = new Map<string, ReadonlyArray<string>>();
const loading = new Set<string>();
// Item sets on screen, so a recorded hand-off can refresh their suggestions.
const held = new Map<string, { count: number; items: ReadonlyArray<ItemRef> }>();
let unavailableUntil = 0;

const listeners = new Set<() => void>();
function notify() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function forgetSuggestions() {
  suggestions.clear();
  notify();
  for (const [key, { items }] of held) loadSuggestions(key, items);
}

const suggestionKey = (items: ReadonlyArray<ItemRef>) =>
  items
    .map((item) => item.id)
    .toSorted()
    .join("\n");

function loadSuggestions(key: string, items: ReadonlyArray<ItemRef>) {
  if (suggestions.has(key) || loading.has(key)) return;
  if (Date.now() < unavailableUntil || !isTitlecatSignedIn()) return;
  loading.add(key);
  void fetchHandoffSuggestions(items)
    .then(
      (prompts) => prompts,
      (error: unknown) => {
        if (titlecatErrorStatus(error) === 404)
          unavailableUntil = Date.now() + RETRY_UNAVAILABLE_MS;
        return EMPTY;
      },
    )
    .then((prompts) => {
      loading.delete(key);
      suggestions.set(key, prompts.length === 0 ? EMPTY : prompts);
      for (const old of suggestions.keys()) {
        if (suggestions.size <= KEPT_SUGGESTIONS) break;
        if (!held.has(old)) suggestions.delete(old);
      }
      notify();
    });
}

function holdSuggestions(key: string, items: ReadonlyArray<ItemRef>) {
  const entry = held.get(key);
  held.set(key, { count: (entry?.count ?? 0) + 1, items });
  loadSuggestions(key, items);
  return () => {
    const current = held.get(key);
    if (current === undefined) return;
    if (current.count > 1) held.set(key, { ...current, count: current.count - 1 });
    else held.delete(key);
  };
}

/** This employee's past prompts for items like these, best first; empty while unknown. */
export function useHandoffSuggestions(items: ReadonlyArray<ItemRef>): ReadonlyArray<string> {
  const key = suggestionKey(items);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the admin server for suggestions while the items are on screen
  useEffect(() => (key === "" ? undefined : holdSuggestions(key, items)), [key, items]);
  return useSyncExternalStore(subscribe, () => suggestions.get(key) ?? EMPTY);
}
