import { useSyncExternalStore } from "react";

import {
  readEmployeeItem,
  subscribeTitlecatEmployee,
  writeEmployeeItem,
} from "../titlecat/titlecatSession";

// Each employee's composer preferences on this device, like Slack's own: whether the formatting
// bar shows, the emoji skin tone and the emoji this person uses most.

const STORAGE_KEY = "panther:slack-composer";
const MAX_FREQUENT = 36;

export interface ComposerPrefs {
  readonly showFormatting: boolean;
  /** Slack skin tone 2–6, or 1 for the default yellow. */
  readonly skinTone: number;
  /** Emoji names with use counts, most used first. */
  readonly frequent: ReadonlyArray<readonly [string, number]>;
}

const DEFAULT_PREFS: ComposerPrefs = { showFormatting: true, skinTone: 1, frequent: [] };

function read(): ComposerPrefs {
  try {
    const raw = readEmployeeItem(STORAGE_KEY);
    if (raw === null) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<ComposerPrefs>;
    return {
      showFormatting: parsed.showFormatting ?? DEFAULT_PREFS.showFormatting,
      skinTone:
        typeof parsed.skinTone === "number" && parsed.skinTone >= 1 && parsed.skinTone <= 6
          ? parsed.skinTone
          : DEFAULT_PREFS.skinTone,
      frequent: Array.isArray(parsed.frequent)
        ? parsed.frequent.filter(
            (entry): entry is [string, number] =>
              Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number",
          )
        : [],
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

let prefs: ComposerPrefs | null = null;
const listeners = new Set<() => void>();

subscribeTitlecatEmployee(() => {
  prefs = null;
  for (const listener of listeners) listener();
});

const snapshot = () => (prefs ??= read());

function update(change: (current: ComposerPrefs) => ComposerPrefs) {
  prefs = change(snapshot());
  writeEmployeeItem(STORAGE_KEY, JSON.stringify(prefs));
  for (const listener of listeners) listener();
}

export function useComposerPrefs(): ComposerPrefs {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, snapshot);
}

export function setShowFormatting(showFormatting: boolean) {
  update((current) => ({ ...current, showFormatting }));
}

export function setSkinTone(skinTone: number) {
  update((current) => ({ ...current, skinTone }));
}

let lastUse: { readonly name: string; readonly at: number } | null = null;

/**
 * Counts an emoji used in a message or a reaction toward Frequently Used; the skin tone is kept
 * separately. A reaction picked in the picker reports twice, so the second report is dropped.
 */
export function recordEmojiUse(name: string) {
  const base = name.split("::")[0] ?? name;
  const now = Date.now();
  if (lastUse?.name === base && now - lastUse.at < 1000) return;
  lastUse = { name: base, at: now };
  update((current) => {
    const counts = new Map(current.frequent);
    counts.set(base, (counts.get(base) ?? 0) + 1);
    const frequent = [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_FREQUENT);
    return { ...current, frequent };
  });
}
