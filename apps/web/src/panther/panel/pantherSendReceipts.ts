import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { ComposerContextRecord, ScopedThreadRef } from "@t3tools/contracts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { accountRevision, onAccountChange } from "../connections/accountChanges";
import type { ItemRef } from "../links/itemRef";
import { readWorkObject, WORK_OBJECT_KIND } from "../objects/workObject";
import { cacheReady, clearCacheKeys, readCache, writeCache } from "../persistedCache";
import { fetchConnections } from "../titlecat/workspaceApi";
import { openItem, sealItem, type SealedItem } from "./protectedItems";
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
  clearCacheKeys("sent-item:" + source + ":");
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

const accounts = ["google", "granola", "slack"] as const;

function receiptStore(kind: string) {
  let sent = receipts.get(kind);
  if (!sent) {
    sent = { proofs: new Map(), titles: new Map() };
    receipts.set(kind, sent);
  }
  return sent;
}

function savedProof(kind: string, key: string, sent: Receipts, login: string) {
  const account = accounts.find((name) => kindsByAccount[name].includes(kind));
  const id = "sent-item:" + (account ?? "titlecat") + ":" + key;
  const revision = account ? accountRevision(account) : null;
  const scope = JSON.stringify([1, id, revision]);
  const current = () =>
    receipts.get(kind) === sent &&
    login === loginDigest() &&
    (!account || revision === accountRevision(account));
  return { id, scope, current, account };
}

// Only a digest of the already acknowledged wire item and (if present) uploaded
// bytes survives a reload. Never persist subjects, source URLs or file contents.
async function saveProof(
  kind: string,
  key: string,
  sent: Receipts,
  login: string,
  file: string | null,
) {
  if (typeof indexedDB === "undefined") return;
  const { id, scope, current } = savedProof(kind, key, sent, login);
  const sealed = await sealItem(scope, { file, expires: Date.now() + 30 * 86_400_000 });
  if (sealed && current() && sent.proofs.get(key) === file) writeCache(id, sealed);
}

export async function recoverPantherReceipts(
  ref: ScopedThreadRef,
  records: ReadonlyArray<ComposerContextRecord>,
) {
  const login = loginDigest();
  if (!login || typeof indexedDB === "undefined") return;
  let workspace: ReturnType<typeof fetchConnections> | undefined;
  let granola: Promise<boolean> | undefined;
  await Promise.all(
    records.map(async (record) => {
      const item = sentItem(record);
      if (!item || hasPantherReceipt(ref, record)) return;
      try {
        const sent = receiptStore(item.kind);
        const key = receiptKey(ref, login, digest(stableStringify(record)));
        const { id, scope, current, account } = savedProof(item.kind, key, sent, login);
        await cacheReady;
        const sealed = readCache<SealedItem>(id);
        if (!sealed || !current()) return;
        const value = await openItem(scope, sealed);
        if (
          !value ||
          typeof value !== "object" ||
          !("file" in value) ||
          (value.file !== null &&
            (typeof value.file !== "string" || !/^[a-f0-9]{64}$/.test(value.file))) ||
          !("expires" in value) ||
          typeof value.expires !== "number" ||
          value.expires <= Date.now() ||
          !current()
        )
          return;
        if (account === "granola") {
          granola ??= import("../granola/granola").then(({ checkGranolaConnection }) =>
            checkGranolaConnection(),
          );
          if (!(await granola)) return;
        } else {
          const connections = await (workspace ??= fetchConnections());
          if (!connections.employee || !current()) return;
          if (
            account &&
            (!connections[account].connected ||
              connections[account].unavailable ||
              connections[account].missingScopes?.length)
          )
            return;
          if (!current()) return;
          if (item.kind === "shared-mail") {
            const { mailReference, resolveMailReference } = await import("../links/mailReference");
            const source = item.url && mailReference(item.url);
            if (
              !source ||
              !current() ||
              !(await resolveMailReference(source, AbortSignal.timeout(12_000))).some(
                (match) => match.id === item.id,
              )
            )
              return;
          }
          if (item.kind === "slack-message" && item.id) {
            const { resolveWorkspaceReference } = await import("../links/workspaceReference");
            if (
              !current() ||
              !(await resolveWorkspaceReference(item.id, AbortSignal.timeout(12_000))).some(
                (match) => match.id === item.id,
              )
            )
              return;
          }
        }
        if (current() && readCache(id) === sealed && value.expires > Date.now())
          sent.proofs.set(key, value.file);
      } catch {
        // Locked storage, a revoked connection or a malformed proof requires a fresh attachment.
      }
    }),
  );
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
    const sent = receiptStore(kind);
    const title =
      id && (kind === "email" || kind === "shared-mail" || kind === "slack-message")
        ? item.title.replace(/\s+/g, " ").trim().slice(0, 200)
        : undefined;
    return [{ kind, sent, hash: digest(stableStringify(record)), file, id, title }];
  });
  return (ref: ScopedThreadRef) => {
    for (const { kind, sent, hash, file, id, title } of pending) {
      if (sent !== receipts.get(kind) || loginDigest() !== login) continue;
      const proof = receiptKey(ref, login, hash);
      sent.proofs.set(proof, file ?? null);
      void saveProof(kind, proof, sent, login, file ?? null).catch(() => undefined);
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
