import { hexToBytes } from "@noble/hashes/utils.js";
import type { ChatFileAttachment, ComposerContextRecord, EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { accountRevision, onAccountChange } from "../connections/accountChanges";
import type { ItemRef } from "../links/itemRef";
import { readWorkObject, WORK_OBJECT_KIND } from "../objects/workObject";
import { cacheKeys, cacheReady, clearCacheKeys, readCache, writeCache } from "../persistedCache";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import {
  isRecoveredPantherFile,
  kindsByAccount,
  markRecoveredPantherFile,
} from "./pantherSendReceipts";

export interface DraftItem {
  readonly targetKey: string;
  readonly environmentId: EnvironmentId;
  readonly record: ComposerContextRecord;
  readonly queuedFile?: ChatFileAttachment | undefined;
  readonly links: ReadonlyArray<ItemRef>;
}

interface SealedItem {
  readonly key: CryptoKey | string;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly content: ArrayBuffer;
}

const prefix = "draft-item:";
const accounts = ["google", "granola", "slack"] as const;
const encoder = new TextEncoder();
const cipher = "AES-GCM";

function source(item: DraftItem) {
  const { record } = item;
  if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) return null;
  const object = Option.getOrUndefined(readWorkObject(record.payload));
  if (!object) return null;
  return accounts.find((provider) => kindsByAccount[provider].includes(object.kind)) ?? "titlecat";
}

function context(item: DraftItem) {
  const provider = source(item);
  if (!provider) return;
  return prefix + provider + ":" + item.record.contextId + ":";
}

function associatedData(id: string) {
  const login = titlecatSessionId();
  if (!login) return;
  const provider = accounts.find((name) => id.startsWith(prefix + name + ":"));
  return JSON.stringify([1, login, id, provider ? accountRevision(provider) : null]);
}

async function material(stored?: SealedItem) {
  const bridge = window.desktopBridge;
  if (bridge) {
    if (!bridge.pantherDraftKey || (stored && typeof stored.key !== "string")) return;
    const wrapped = stored && typeof stored.key === "string" ? stored.key : undefined;
    const pair = await bridge.pantherDraftKey(wrapped);
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(hexToBytes(pair.key)),
      cipher,
      false,
      ["encrypt", "decrypt"],
    );
    return { key, save: pair.wrapped };
  }
  const key = stored
    ? stored.key
    : await crypto.subtle.generateKey({ name: cipher, length: 256 }, false, ["encrypt", "decrypt"]);
  if (!(key instanceof CryptoKey) || key.extractable) return;
  return { key, save: key };
}

export async function saveDraftItem(item: DraftItem, current: () => boolean) {
  if (typeof indexedDB === "undefined") return;
  const id = context(item);
  if (!id) return;
  const scope = associatedData(id);
  if (!scope) return;
  const epoch = titlecatSessionEpoch();
  const keys = await material();
  if (!keys || !current()) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const content = await crypto.subtle.encrypt(
    { name: cipher, iv, additionalData: encoder.encode(scope) },
    keys.key,
    encoder.encode(JSON.stringify({ item, recovered: isRecoveredPantherFile(item.record) })),
  );
  if (epoch === titlecatSessionEpoch() && current() && associatedData(id) === scope)
    writeCache(id, { key: keys.save, iv, content } satisfies SealedItem);
}

export function forgetDraftItem(item: DraftItem) {
  const id = context(item);
  if (id) clearCacheKeys(id);
}

onAccountChange((provider) => clearCacheKeys(prefix + provider + ":"));

/** Only decrypt an item if the matching opaque chip is still present in a local draft. */
export async function loadDraftItems(
  references: ReadonlyMap<string, string>,
  restore: (item: DraftItem) => void,
) {
  if (typeof indexedDB === "undefined" || !references.size) return;
  const epoch = titlecatSessionEpoch();
  await cacheReady;
  for (const id of cacheKeys(prefix)) {
    if (epoch !== titlecatSessionEpoch()) return;
    const contextId = id.slice(id.indexOf(":", prefix.length) + 1, -1);
    const target = references.get(contextId);
    if (!target) continue;
    try {
      const sealed = readCache<SealedItem>(id);
      const scope = associatedData(id);
      if (!sealed || !scope) continue;
      const keys = await material(sealed);
      if (!keys) continue;
      const content = await crypto.subtle.decrypt(
        { name: cipher, iv: sealed.iv, additionalData: encoder.encode(scope) },
        keys.key,
        sealed.content,
      );
      if (
        epoch !== titlecatSessionEpoch() ||
        scope !== associatedData(id) ||
        readCache(id) !== sealed
      )
        continue;
      const { item, recovered } = JSON.parse(new TextDecoder().decode(content)) as {
        item: DraftItem;
        recovered: boolean;
      };
      if (item.targetKey !== target || context(item) !== id || !Array.isArray(item.links)) continue;
      if (recovered) markRecoveredPantherFile(item.record);
      restore(item);
    } catch {
      // A damaged snapshot or a locked keychain must leave the chip unresolved.
    }
  }
}
