import type { ChatFileAttachment, ComposerContextRecord, EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { openItem, sealItem, type SealedItem } from "./protectedItems";
import { accountRevision, onAccountChange } from "../connections/accountChanges";
import type { ItemRef } from "../links/itemRef";
import { readWorkObject, WORK_OBJECT_KIND } from "../objects/workObject";
import { cacheKeys, cacheReady, clearCacheKeys, readCache, writeCache } from "../persistedCache";
import { titlecatAuthReady, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import {
  CHROME_DRAFT_CACHE_PREFIX,
  isChromeProfileCapture,
  isChromeSidePanel,
} from "../chrome-extension/runtime";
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

const prefix = "draft-item:";
const accounts = ["google", "granola", "slack"] as const;

function source(item: DraftItem) {
  const { record } = item;
  if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) return null;
  const object = Option.getOrUndefined(readWorkObject(record.payload));
  if (!object) return null;
  if (isChromeSidePanel() && isChromeProfileCapture(object)) return "chrome";
  if (object.kind === "titlecat-record" && isChromeSidePanel()) return "chrome-record";
  return accounts.find((provider) => kindsByAccount[provider].includes(object.kind)) ?? "titlecat";
}

function context(item: DraftItem) {
  const provider = source(item);
  if (!provider) return;
  return prefix + provider + ":" + item.record.contextId + ":";
}

function associatedData(id: string) {
  if (id.startsWith(CHROME_DRAFT_CACHE_PREFIX) && isChromeSidePanel())
    return JSON.stringify([1, window.location.origin, id]);
  const login = titlecatSessionId();
  if (!login) return;
  const provider = accounts.find((name) => id.startsWith(prefix + name + ":"));
  return JSON.stringify([1, login, id, provider ? accountRevision(provider) : null]);
}

export async function saveDraftItem(item: DraftItem, current: () => boolean) {
  if (typeof indexedDB === "undefined") return;
  const id = context(item);
  if (!id) return;
  const scope = associatedData(id);
  if (!scope) return;
  const epoch = titlecatSessionEpoch();
  const sealed = await sealItem(scope, { item, recovered: isRecoveredPantherFile(item.record) });
  if (sealed && epoch === titlecatSessionEpoch() && current() && associatedData(id) === scope)
    writeCache(id, sealed);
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
  await titlecatAuthReady;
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
      const content = await openItem(scope, sealed);
      if (!content) continue;
      if (
        epoch !== titlecatSessionEpoch() ||
        scope !== associatedData(id) ||
        readCache(id) !== sealed
      )
        continue;
      const { item, recovered } = content as {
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
