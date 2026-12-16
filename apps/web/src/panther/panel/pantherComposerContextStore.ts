import {
  type ChatAttachment,
  type ChatFileAttachment,
  type ComposerContextRecord,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { isPrivateMarker } from "../capture/capturePrivacy";
import { requestPublication } from "../capture/publicThreads";
import {
  CHROME_CAPTURE_OBJECT_KIND,
  isChromeProfileCapture,
  isChromeSidePanel,
} from "../chrome-extension/runtime";
import { readThreadShell } from "../../state/entities";
import { onAccountChange } from "../connections/accountChanges";
import { activityItem, type ItemRef } from "../links/itemRef";
import {
  isPrivateItemSession,
  linkItemsToSession,
  makeItemSessionPrivate,
} from "../links/itemSessionsStore";
import {
  chipTitle,
  isPrivateWorkItem,
  readWorkObject,
  workObjectPayload,
  workObjectRecord,
  WORK_OBJECT_KIND,
  type WorkObject,
} from "../objects/workObject";
import { linkChromeItems } from "../chrome-extension/webItemLinks";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import {
  hasPantherReceipt,
  kindsByAccount,
  preparePantherReceipt,
  recoverPantherReceipts,
} from "./pantherSendReceipts";
import { forgetDraftItem, loadDraftItems, saveDraftItem, type DraftItem } from "./draftItemCache";
import { fileFor, planWorkItemFiles, queuedItemFile, workItemUploads } from "./workItemFiles";

const attachments = new Map<string, DraftItem>();
// An earlier submission may still be recoverable from a failed-send toast.
const submitted = new WeakSet<ComposerContextRecord>();
const listeners = new Set<() => void>();
let stopWatchingDrafts: (() => void) | undefined;

const stored = new Map<string, DraftItem>();
function saveChanges() {
  const drafts = useComposerDraftStore.getState().draftsByThreadKey;
  for (const [id, item] of stored) {
    if (attachments.get(id) === item && drafts[item.targetKey]?.prompt.includes(id)) continue;
    stored.delete(id);
    forgetDraftItem(item);
  }
  for (const [id, item] of attachments) {
    if (stored.has(id) || !drafts[item.targetKey]?.prompt.includes(id)) continue;
    stored.set(id, item);
    void saveDraftItem(item, () => stored.get(id) === item).catch(() => undefined);
  }
}

function notify() {
  saveChanges();
  if (attachments.size) stopWatchingDrafts ??= useComposerDraftStore.subscribe(syncDrafts);
  else {
    stopWatchingDrafts?.();
    stopWatchingDrafts = undefined;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

onTitlecatSessionReset(() => {
  if (isChromeSidePanel()) {
    for (const [id, { record }] of attachments) {
      const object = "payload" in record && Option.getOrUndefined(readWorkObject(record.payload));
      if (!object || !isChromeProfileCapture(object)) attachments.delete(id);
    }
  } else attachments.clear();
  notify();
});

onAccountChange((source) => {
  let changed = false;
  for (const [id, { record }] of attachments) {
    if (!("payload" in record)) continue;
    const item = Option.getOrUndefined(readWorkObject(record.payload));
    if (item && kindsByAccount[source].includes(item.kind)) {
      attachments.delete(id);
      changed = true;
    }
  }
  if (changed) notify();
});

// Promotion can move a newer prompt while the first turn is awaiting acknowledgement.
// Only that prompt moves. Pending sends still own their records until confirmed or retried.
const syncDrafts: Parameters<typeof useComposerDraftStore.subscribe>[0] = (state, previous) => {
  if (!attachments.size) return;
  if (state.draftThreadsByThreadKey === previous.draftThreadsByThreadKey) {
    if (state.draftsByThreadKey !== previous.draftsByThreadKey) saveChanges();
    return;
  }
  let changed = false;
  for (const [id, item] of attachments) {
    const draft = previous.draftThreadsByThreadKey[item.targetKey];
    if (!draft) continue;
    const current = state.draftThreadsByThreadKey[item.targetKey];
    if (current) {
      if (current.environmentId !== draft.environmentId) changed = true;
      continue;
    }
    const promoted = draft.promotedTo;
    if (
      promoted &&
      promoted === state.promotedDraftRedirects[item.targetKey] &&
      promoted.environmentId === item.environmentId
    ) {
      const targetKey = composerTargetKey(promoted);
      if (state.draftsByThreadKey[targetKey]?.prompt.includes(id))
        attachments.set(id, { ...item, targetKey });
    } else {
      attachments.delete(id);
      changed = true;
    }
  }
  if (changed) notify();
  else saveChanges();
};

let restored = false;
async function restoreDraftItems() {
  const references = new Map<string, string>();
  for (const [targetKey, draft] of Object.entries(
    useComposerDraftStore.getState().draftsByThreadKey,
  )) {
    if (!draft.prompt.includes(WORK_OBJECT_KIND)) continue;
    for (const id of referencedItems(draft.prompt)) references.set(id, targetKey);
  }
  await loadDraftItems(references, (item) => {
    const id = item.record.contextId;
    const draft = useComposerDraftStore.getState().draftsByThreadKey[item.targetKey];
    if (attachments.has(id) || !draft || !referencedItems(draft.prompt).has(id)) return;
    attachments.set(id, item);
    stored.set(id, item);
    notify();
  });
}

export const draftItemsReady = restoreDraftItems()
  .catch(() => undefined)
  .finally(() => {
    restored = true;
    notify();
  });

export function useDraftItemsReady() {
  return useSyncExternalStore(subscribe, () => restored);
}

export function usePantherDraftContextRecord(contextId: string): ComposerContextRecord | undefined {
  return useSyncExternalStore(
    subscribe,
    () => attachments.get(contextId)?.record,
    () => undefined,
  );
}

// Render the local title of an attachment-only draft without putting it into T3's persisted preview.
export function usePantherDraftTitle(target: ComposerThreadTarget, prompt: string) {
  const refs = prompt.includes(WORK_OBJECT_KIND) ? collectComposerContextReferences(prompt) : [];
  const first = refs[0];
  const attachment = useSyncExternalStore(
    subscribe,
    () => first && attachments.get(first.contextId),
    () => undefined,
  );
  if (
    !attachment ||
    !first ||
    attachment.targetKey !== composerTargetKey(target) ||
    attachment.environmentId !== draftEnvironment(target) ||
    !("payload" in attachment.record)
  )
    return undefined;
  let offset = 0;
  for (const ref of refs) {
    if (ref.kind !== WORK_OBJECT_KIND || prompt.slice(offset, ref.start).trim()) return undefined;
    offset = ref.end;
  }
  if (prompt.slice(offset).trim()) return undefined;
  const item = Option.getOrUndefined(readWorkObject(attachment.record.payload));
  if (!item) return undefined;
  const title = chipTitle(item).replace(/\s+/g, " ").trim();
  return refs.length > 1 ? title + " +" + (refs.length - 1) : title;
}

/** Keep the body on this client until the employee sends the draft. No presence or prompt report. */
export function attachWorkObjectsToComposer(input: {
  readonly target: ComposerThreadTarget;
  readonly threadRef: ScopedThreadRef;
  readonly objects: ReadonlyArray<WorkObject>;
  readonly links?: ReadonlyArray<ItemRef> | undefined;
}) {
  const { target, objects, links = [] } = input;
  if (objects.length === 0) return;
  const targetKey = composerTargetKey(target);
  const store = useComposerDraftStore.getState();
  const referenced = referencedItems(store.getComposerDraft(target)?.prompt ?? "");
  const payloads: unknown[] = [];
  for (const id of referenced) {
    const item = attachments.get(id);
    if (
      item?.targetKey === targetKey &&
      item.environmentId === input.threadRef.environmentId &&
      "payload" in item.record
    )
      payloads.push(item.record.payload);
  }
  const records: ComposerContextRecord[] = [];
  for (const object of objects) {
    const record = workObjectRecord(object);
    if ("payload" in record) {
      // A repeated click on a whole transcript should not double the input. Different excerpts still belong together.
      if (payloads.some((value) => Equal.equals(value, record.payload))) continue;
      payloads.push(record.payload);
    }
    const related = links
      .filter((item) => objects.length === 1 || item.id === object.id)
      .map((item) =>
        isChromeSidePanel() &&
        (item.kind === "titlecat-record" || item.kind === CHROME_CAPTURE_OBJECT_KIND) &&
        item.id === object.id
          ? item
          : activityItem(item),
      )
      .filter((item) => item !== null);
    attachments.set(record.contextId, {
      targetKey,
      environmentId: input.threadRef.environmentId,
      record,
      links: related,
    });
    records.push(record);
  }
  if (!records.length) {
    toastManager.add(stackedThreadToast({ type: "info", title: "Already in this draft" }));
    return;
  }
  notify();
  store.insertInlineReferences(
    target,
    records.map(({ kind, contextId, label }) => ({ kind, contextId, label })),
  );
  toastManager.add(
    stackedThreadToast({
      type: "success",
      title: records.length === 1 ? "Added to draft" : `Added ${records.length} items to draft`,
    }),
  );
}

/** Existing queued chips came from the server. They already have a link, if any. */
export function restoreQueuedPantherContexts(
  target: ComposerThreadTarget,
  ref: ScopedThreadRef,
  records: ReadonlyArray<ComposerContextRecord>,
  files: ReadonlyArray<ChatAttachment>,
) {
  clearPantherDraftContexts(target);
  const restore = (items: ReadonlyArray<ComposerContextRecord>) =>
    registerRestoredPantherContexts(target, ref.environmentId, items, (record) =>
      queuedItemFile(record, records, files),
    );
  const current = records.filter((record) => record.kind === WORK_OBJECT_KIND);
  restore(current.filter((record) => hasPantherReceipt(ref, record)));
  const missing = current.filter((record) => !hasPantherReceipt(ref, record));
  if (!missing.length) return;
  void recoverPantherReceipts(ref, missing).then(() => {
    const prompt = useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
    const referenced = referencedItems(prompt);
    restore(
      missing.filter(
        (record) => referenced.has(record.contextId) && hasPantherReceipt(ref, record),
      ),
    );
  });
}

export function registerRestoredPantherContexts(
  target: ComposerThreadTarget,
  environmentId: EnvironmentId,
  records: ReadonlyArray<ComposerContextRecord>,
  file?: (record: ComposerContextRecord) => ChatFileAttachment | undefined,
) {
  const targetKey = composerTargetKey(target);
  let changed = false;
  for (const record of records) {
    if (
      record.kind !== WORK_OBJECT_KIND ||
      !("payload" in record) ||
      attachments.has(record.contextId)
    )
      continue;
    const object = Option.getOrUndefined(readWorkObject(record.payload));
    if (!object) continue;
    // Older private records can predate the archive marker. Keep it even when the item is clipped.
    const normalized =
      (object.complete || isPrivateWorkItem(object)) &&
      !isPrivateMarker(JSON.stringify(record.payload))
        ? {
            ...record,
            payload: object.complete
              ? { ...object, archive: "[private]" }
              : workObjectPayload(object),
          }
        : record;
    attachments.set(record.contextId, {
      targetKey,
      environmentId,
      record: normalized,
      links: [],
      queuedFile: file?.(record),
    });
    changed = true;
  }
  if (changed) notify();
}

/** When T3 recovers an interrupted queue edit into an empty composer, move only its live chips. */
export function recoverPantherDraftContexts(
  from: ComposerThreadTarget,
  to: ComposerThreadTarget | null,
) {
  if (attachments.size === 0) return;
  const source = composerTargetKey(from);
  const prompt =
    to === null ? "" : (useComposerDraftStore.getState().getComposerDraft(to)?.prompt ?? "");
  const referenced = referencedItems(prompt);
  let changed = false;
  for (const [id, item] of attachments) {
    if (item.targetKey !== source) continue;
    if (to !== null && referenced.has(id))
      attachments.set(id, { ...item, targetKey: composerTargetKey(to) });
    else attachments.delete(id);
    changed = true;
  }
  if (changed) notify();
}

export function hasPantherDraftContext(prompt: string | undefined) {
  return !!prompt?.includes(WORK_OBJECT_KIND) && referencedItems(prompt).size > 0;
}

export function usePrivateDraft(ref: ScopedThreadRef | null) {
  return useComposerDraftStore(
    (state) => ref !== null && state.getDraftSessionByRef(ref)?.pantherPrivate === true,
  );
}

export function useHasPantherDraftContext(target: ComposerThreadTarget | null) {
  return useComposerDraftStore(
    (state) => target !== null && hasPantherDraftContext(state.getComposerDraft(target)?.prompt),
  );
}

// A draft id survives a change of machine. Keep the original environment on each record.
function draftEnvironment(target: ComposerThreadTarget) {
  return typeof target === "string"
    ? useComposerDraftStore.getState().getDraftSession(target)?.environmentId
    : target.environmentId;
}

function referencedItems(prompt: string) {
  return new Set<string>(
    collectComposerContextReferences(prompt)
      .filter(({ kind }) => kind === WORK_OBJECT_KIND)
      .map(({ contextId }) => contextId),
  );
}

function unavailable(title: string, description: string) {
  toastManager.add(stackedThreadToast({ type: "warning", title, description }));
  return null;
}

/** Missing context must never silently turn a request into an ungrounded agent action. */
export function readPantherDraftContextRecords(
  target: ComposerThreadTarget,
  prompt: string,
  destination?: EnvironmentId,
): ReadonlyArray<ComposerContextRecord> | null {
  if (!prompt.includes(WORK_OBJECT_KIND)) return [];
  const targetKey = composerTargetKey(target);
  const environmentId = draftEnvironment(target);
  const ids = referencedItems(prompt);
  if (ids.size === 0) return [];
  const records: ComposerContextRecord[] = [];
  for (const id of ids) {
    const item = attachments.get(id);
    if (!item || item.targetKey !== targetKey || !("payload" in item.record)) {
      return unavailable(
        "An attachment is no longer available",
        "Remove its chip and add the item again from your current account.",
      );
    }
    if (
      (destination && item.environmentId !== destination) ||
      (environmentId && item.environmentId !== environmentId)
    ) {
      return unavailable(
        "An attachment belongs to another machine",
        "Switch back to its original machine or remove the item and add it again here.",
      );
    }
    records.push(item.record);
  }
  return records;
}

export function clearPantherDraftContexts(
  target: ComposerThreadTarget,
  records?: ReadonlyArray<ComposerContextRecord>,
) {
  if (attachments.size === 0) return;
  const key = composerTargetKey(target);
  const ids = records ? new Set<string>(records.map((record) => record.contextId)) : null;
  let changed = false;
  for (const [id, item] of attachments) {
    if (item.targetKey === key && (ids === null || ids.has(id))) {
      attachments.delete(id);
      changed = true;
    }
  }
  if (changed) notify();
}

/** A fanout can have several acknowledgements and still need every chip for a failed target. */
export function preparePantherDraftSend(
  target: ComposerThreadTarget,
  text: string,
  environmentId: EnvironmentId,
  existing?: ReadonlyArray<ChatAttachment>,
) {
  const originals = readPantherDraftContextRecords(target, text, environmentId);
  if (!originals) return null;
  const recovered: ChatFileAttachment[] = [];
  for (const record of originals) {
    if (!fileFor(record)) continue;
    const queued = attachments.get(record.contextId)?.queuedFile;
    if (!queued || (existing && !existing.some((file) => file.id === queued.id)))
      return unavailable(
        "A complete text file is missing",
        "Remove the chip and attach the original item again.",
      );
    // T3 already carries this file during an edit. If the run starts mid-edit, the thread draft needs it.
    if (!existing) recovered.push(queued);
  }
  const plan = planWorkItemFiles(originals, text);
  if (!plan)
    return unavailable("Too much context for one message", "Send these items in smaller groups.");
  const { records, files } = plan;
  const receipt = preparePantherReceipt(records);
  const store = useComposerDraftStore.getState();
  const draftId = typeof target === "string" ? target : store.getDraftIdByRef(target);
  // A visibility change during upload must survive promotion, which can remove the draft before acknowledgement.
  let draft = draftId && store.getDraftSession(draftId);
  const stop =
    draftId && draft
      ? useComposerDraftStore.subscribe((state) => {
          const current = state.draftThreadsByThreadKey[draftId];
          if (current) draft = current;
          else stop?.();
        })
      : undefined;
  const releasable = [...records];
  if (attachments.size) {
    const key = composerTargetKey(target);
    const ids = new Set(records.map((record) => record.contextId));
    for (const item of attachments.values()) {
      if (item.targetKey !== key) continue;
      if (ids.has(item.record.contextId)) submitted.add(item.record);
      else if (!submitted.has(item.record)) releasable.push(item.record);
    }
  }
  const epoch = titlecatSessionEpoch();
  const links = records.flatMap((record) => attachments.get(record.contextId)?.links ?? []);
  const sameSession = () => epoch === titlecatSessionEpoch();
  const isCurrent = (destination = environmentId) => {
    if (!records.length) return !draft?.pantherPrivate || sameSession();
    return (
      sameSession() &&
      environmentId === destination &&
      (draftEnvironment(target) ?? environmentId) === destination &&
      records.every(
        ({ contextId }) => attachments.get(contextId)?.targetKey === composerTargetKey(target),
      )
    );
  };
  const uploads = workItemUploads(files, environmentId, isCurrent, subscribe, recovered);
  return {
    ...uploads,
    [Symbol.dispose]() {
      stop?.();
      uploads[Symbol.dispose]();
    },
    records,
    isCurrent,
    acknowledge(ref: ScopedThreadRef) {
      if (!sameSession() || ref.environmentId !== environmentId) return;
      receipt(ref);
      if (draft?.pantherPrivate) {
        makeItemSessionPrivate(ref);
        return;
      }
      if (isPrivateItemSession(ref)) return;
      if (isChromeSidePanel()) {
        void linkChromeItems(ref, links, readThreadShell(ref)?.title).catch(() => {
          if (sameSession())
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Couldn’t save every work item link",
              }),
            );
        });
        return;
      }
      requestPublication(ref);
      if (links.length > 0) linkItemsToSession(ref, links, "explicit");
    },
    release() {
      if (!releasable.length || !sameSession()) return;
      const current = useComposerDraftStore.getState().getComposerDraft(target);
      const retained = referencedItems(current?.prompt ?? "");
      clearPantherDraftContexts(
        target,
        releasable.filter((record) => !retained.has(record.contextId)),
      );
    },
  };
}

export type PantherDraftSend = NonNullable<ReturnType<typeof preparePantherDraftSend>>;
