import type { ComposerContextRecord, ScopedThreadRef } from "@t3tools/contracts";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { useSyncExternalStore } from "react";

import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { readThreadShell } from "../../state/entities";
import type { ItemRef } from "../links/itemRef";
import { linkItemsToSession } from "../links/itemSessionsStore";
import { workObjectRecord, WORK_OBJECT_KIND, type WorkObject } from "../objects/workObject";

// Draft `panther-item` context records attached from Panther's right-panel workspace tabs into the
// left thread's T3 composer. Kept in a Panther-owned store so upstream composerDraftStore needs
// only minimal hooks.

const byTargetKey = new Map<string, Map<string, ComposerContextRecord>>();
const byContextId = new Map<string, ComposerContextRecord>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Looks up a draft `panther-item` record by contextId so TipTap chips render rich WorkObjectCards. */
export function usePantherDraftContextRecord(contextId: string): ComposerContextRecord | undefined {
  return useSyncExternalStore(
    subscribe,
    () => byContextId.get(contextId),
    () => byContextId.get(contextId),
  );
}

/**
 * Attaches one or more `WorkObject`s as real inline `panther-item` chips in the target thread's
 * composer and links any shared `ItemRef`s to that thread for teammate presence.
 */
export function attachWorkObjectsToComposer(input: {
  readonly target: ComposerThreadTarget;
  readonly threadRef: ScopedThreadRef;
  readonly objects: ReadonlyArray<WorkObject>;
  readonly links?: ReadonlyArray<ItemRef> | undefined;
}) {
  const { target, threadRef, objects, links } = input;
  if (objects.length === 0) return;

  const key = composerTargetKey(target);
  const bucket = byTargetKey.get(key) ?? new Map<string, ComposerContextRecord>();
  byTargetKey.set(key, bucket);

  const records = objects.map((object) => workObjectRecord(object));
  for (const record of records) {
    bucket.set(record.contextId, record);
    byContextId.set(record.contextId, record);
  }
  notify();

  useComposerDraftStore.getState().insertInlineReferences(
    target,
    records.map((record) => ({
      kind: record.kind,
      contextId: record.contextId,
      label: record.label,
    })),
  );

  if (links && links.length > 0) {
    const title = readThreadShell(threadRef)?.title || objects[0]?.title || "Thread";
    linkItemsToSession(threadRef, links, { title, status: "idle" });
  }

  toastManager.add(
    stackedThreadToast({
      type: "success",
      title:
        objects.length === 1
          ? `Added "${objects[0]!.title}" to thread`
          : `Added ${objects.length} items to thread`,
    }),
  );
}

/** Returns every `panther-item` draft record still referenced in `prompt` when sending a turn. */
export function readPantherDraftContextRecords(
  target: ComposerThreadTarget,
  prompt: string,
): ReadonlyArray<ComposerContextRecord> {
  const bucket = byTargetKey.get(composerTargetKey(target));
  const referenced = collectComposerContextReferences(prompt).filter(
    (occurrence) => occurrence.kind === WORK_OBJECT_KIND,
  );
  if (referenced.length === 0) return [];

  const seen = new Set<string>();
  const records: ComposerContextRecord[] = [];
  for (const occurrence of referenced) {
    if (seen.has(occurrence.contextId)) continue;
    seen.add(occurrence.contextId);
    const record = bucket?.get(occurrence.contextId) ?? byContextId.get(occurrence.contextId);
    if (record !== undefined) records.push(record);
  }
  return records;
}

/** Clears stored draft records for `target` after its message is sent or cleared. */
export function clearPantherDraftContexts(target: ComposerThreadTarget) {
  const key = composerTargetKey(target);
  const removed = byTargetKey.get(key);
  if (!removed) return;
  byTargetKey.delete(key);
  const stillReferenced = new Set<string>();
  for (const bucket of byTargetKey.values()) {
    for (const id of bucket.keys()) stillReferenced.add(id);
  }
  for (const id of removed.keys()) {
    if (!stillReferenced.has(id)) byContextId.delete(id);
  }
  notify();
}
