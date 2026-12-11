import { useSyncExternalStore } from "react";

import { toastManager } from "../../components/ui/toast";
import type { ItemKind, ItemRef } from "../links/itemRef";
import { MAX_SESSION_ITEMS } from "../links/itemSessionsApi";
import type { WorkObject } from "../objects/workObject";

/** What a selected item becomes when it is sent to an agent. */
export interface LoadedItem {
  /** The shared work item it links to; null for one Panther can't name for everyone. */
  readonly ref: ItemRef | null;
  /** Plain text the agent reads. */
  readonly content: string;
  /** The item with who wrote it, when, and its thread, for kinds that have them. */
  readonly object?: WorkObject;
}

/** Something picked on a Workspace page to bring into an agent session. */
export interface SelectableItem {
  /** The same wherever the item shows, so selecting it in one view highlights it in another. */
  readonly key: string;
  readonly kind: ItemKind;
  readonly title: string;
  /** Called when the selection is sent; rows can be gone by then, so this holds what it needs. */
  readonly load: () => Promise<LoadedItem>;
}

// Kept in memory only: a selection lives while you move between pages, not across restarts.
let selection: ReadonlyArray<SelectableItem> = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function set(next: ReadonlyArray<SelectableItem>) {
  selection = next;
  for (const listener of listeners) listener();
}

export function useSelection(): ReadonlyArray<SelectableItem> {
  return useSyncExternalStore(subscribe, () => selection);
}

export function useIsSelected(key: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => key !== null && selection.some((item) => item.key === key),
  );
}

export const readSelection = () => selection;

export function toggleSelected(item: SelectableItem) {
  if (selection.some((selected) => selected.key === item.key)) {
    removeSelected(item.key);
    return;
  }
  if (selection.length >= MAX_SESSION_ITEMS) {
    toastManager.add({
      type: "info",
      title: `A session holds up to ${MAX_SESSION_ITEMS} items`,
      description: "Send or remove some before selecting more.",
    });
    return;
  }
  set([...selection, item]);
}

export function removeSelected(key: string) {
  set(selection.filter((item) => item.key !== key));
}

export function clearSelection() {
  if (selection.length > 0) set([]);
}
