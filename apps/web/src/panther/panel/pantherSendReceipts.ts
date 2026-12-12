import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { ComposerContextRecord, ScopedThreadRef } from "@t3tools/contracts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Option from "effect/Option";

import { onAccountChange } from "../connections/accountChanges";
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

export function markPantherFileContent(record: ComposerContextRecord, text: string) {
  generated.set(record, digest(text));
}

export function markRecoveredPantherFile(record: ComposerContextRecord) {
  recovered.add(record);
}

export function isRecoveredPantherFile(record: ComposerContextRecord) {
  return recovered.has(record);
}

// Each receipt binds one exact wire record to its destination and, for files, its UTF-8 bytes.
// Dropping the whole map also invalidates callbacks still awaiting a send acknowledgement.
const receipts = new Map<string, Map<string, string | null>>();
onTitlecatSessionReset(() => receipts.clear());
onAccountChange((source) => {
  for (const kind of kindsByAccount[source]) receipts.delete(kind);
});

function loginDigest() {
  try {
    const id = titlecatSessionId();
    return id ? digest(id) : null;
  } catch {
    return null;
  }
}

function itemKind(record: ComposerContextRecord) {
  if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) return;
  return Option.getOrUndefined(readWorkObject(record.payload))?.kind;
}

function receiptKey(ref: ScopedThreadRef, login: string, hash: string) {
  return digest(JSON.stringify([ref.environmentId, ref.threadId, login, hash]));
}

export function preparePantherReceipt(records: ReadonlyArray<ComposerContextRecord>) {
  const login = records.length ? loginDigest() : null;
  if (!login) return () => {};
  const pending = records.flatMap((record) => {
    const kind = itemKind(record);
    if (!kind || !("payload" in record)) return [];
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
    const sent = receipts.get(kind) ?? new Map<string, string | null>();
    receipts.set(kind, sent);
    return [{ sent, hash: digest(stableStringify(record)), file }];
  });
  return (ref: ScopedThreadRef) => {
    for (const { sent, hash, file } of pending) {
      sent.set(receiptKey(ref, login, hash), file ?? null);
    }
  };
}

export function hasPantherReceipt(
  ref: ScopedThreadRef,
  record: ComposerContextRecord,
  fileBytes?: Uint8Array,
): boolean {
  const kind = itemKind(record);
  const sent = kind && receipts.get(kind);
  if (!sent) return false;
  const login = loginDigest();
  if (!login) return false;
  const key = receiptKey(ref, login, digest(stableStringify(record)));
  return fileBytes === undefined ? sent.has(key) : sent.get(key) === bytesToHex(sha256(fileBytes));
}
