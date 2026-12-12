import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { ComposerContextRecord, ScopedThreadRef } from "@t3tools/contracts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { onAccountChange } from "../connections/accountChanges";
import type { ItemRef } from "../links/itemRef";
import { readWorkObject, WORK_OBJECT_KIND } from "../objects/workObject";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

export const kindsByAccount = {
  granola: ["granola-note"],
  google: ["email", "calendar-event"],
  slack: ["slack-message", "slack-conversation"],
};

const digest = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
const generated = new WeakMap<ComposerContextRecord, string>();
const recovered = new WeakSet<ComposerContextRecord>();

export function markPantherFileContent(
  record: ComposerContextRecord,
  content: string | Uint8Array,
) {
  generated.set(
    record,
    typeof content === "string" ? digest(content) : bytesToHex(sha256(content)),
  );
}

export function markRecoveredPantherFile(record: ComposerContextRecord) {
  recovered.add(record);
}

export function isRecoveredPantherFile(record: ComposerContextRecord) {
  return recovered.has(record);
}

// Each receipt binds one exact wire record to its destination and, for files, its exact bytes.
// Dropping the whole map also invalidates callbacks still awaiting a send acknowledgement.
type Receipts = { proofs: Map<string, string | null>; titles: Map<string, string> };
const receipts = new Map<string, Receipts>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  for (const listener of listeners) listener();
}
onTitlecatSessionReset(() => {
  receipts.clear();
  notify();
});
onAccountChange((source) => {
  for (const kind of kindsByAccount[source]) receipts.delete(kind);
  notify();
});

function loginDigest() {
  try {
    const id = titlecatSessionId();
    return id ? digest(id) : null;
  } catch {
    return null;
  }
}

function sentItem(record: ComposerContextRecord) {
  if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) return;
  return Option.getOrUndefined(readWorkObject(record.payload));
}

function receiptKey(ref: ScopedThreadRef, login: string, hash: string) {
  return digest(JSON.stringify([ref.environmentId, ref.threadId, login, hash]));
}

export function preparePantherReceipt(records: ReadonlyArray<ComposerContextRecord>) {
  const login = records.length ? loginDigest() : null;
  if (!login) return () => {};
  const pending = records.flatMap((record) => {
    const item = sentItem(record);
    if (!item?.kind || !("payload" in record)) return [];
    const { kind, id } = item;
    const file = generated.get(record);
    // Saving a queued edit can retain a file uploaded elsewhere. Only the original sender
    // can vouch for its bytes, so leave that receipt untouched.
    if (
      !file &&
      record.payload &&
      typeof record.payload === "object" &&
      "completeFile" in record.payload
    )
      return [];
    const sent: Receipts = receipts.get(kind) ?? { proofs: new Map(), titles: new Map() };
    receipts.set(kind, sent);
    const title =
      id && (kind === "email" || kind === "shared-mail" || kind === "slack-message")
        ? item.title.replace(/\s+/g, " ").trim().slice(0, 200)
        : undefined;
    return [{ sent, hash: digest(stableStringify(record)), file, id, title }];
  });
  return (ref: ScopedThreadRef) => {
    for (const { sent, hash, file, id, title } of pending) {
      sent.proofs.set(receiptKey(ref, login, hash), file ?? null);
      if (!id || !title) continue;
      const key = receiptKey(ref, login, id);
      sent.titles.delete(key);
      sent.titles.set(key, title);
      if (sent.titles.size > 200) sent.titles.delete(sent.titles.keys().next().value!);
    }
    if (pending.length) notify();
  };
}

// Activity carries generic labels. The sender can recognize recent links from their own
// acknowledged chips without uploading their mail subjects or Slack previews.
export function useSentItemTitle(ref: ScopedThreadRef, item: ItemRef) {
  return useSyncExternalStore(subscribe, () => {
    const titles = receipts.get(item.kind)?.titles;
    const login = titles?.size && loginDigest();
    return (login && titles.get(receiptKey(ref, login, item.id))) || item.title || "Untitled";
  });
}

export function hasPantherReceipt(
  ref: ScopedThreadRef,
  record: ComposerContextRecord,
  fileBytes?: Uint8Array,
): boolean {
  const kind = sentItem(record)?.kind;
  const sent = kind && receipts.get(kind)?.proofs;
  if (!sent) return false;
  const login = loginDigest();
  if (!login) return false;
  const key = receiptKey(ref, login, digest(stableStringify(record)));
  return fileBytes === undefined ? sent.has(key) : sent.get(key) === bytesToHex(sha256(fileBytes));
}
