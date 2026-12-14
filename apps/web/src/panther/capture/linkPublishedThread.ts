import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2ThreadTranscript, ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { activityItem, type ItemRef } from "../links/itemRef";
import { MAX_SESSION_ITEMS } from "../links/itemSessionsApi";
import { isPrivateItemSession, linkItemsToSession } from "../links/itemSessionsStore";
import { readWorkObject, WORK_OBJECT_KIND, workObjectRefs } from "../objects/workObject";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import type { TeamSnapshot } from "./publicThreadApi";
import { readPublications } from "./publicThreads";
import { userAuthored } from "./publicTranscript";

// Only repair attachments from the employee's messages, never from tool output or inherited turns.
// Resolve older single-ID mail and Slack objects to their other authorized matches on upgrade.
function attachedItems(transcript: OrchestrationV2ThreadTranscript) {
  const links = new Map<string, ItemRef>();
  const lookups = new Set<string>();
  for (
    let i = transcript.items.length - 1;
    i >= 0 && links.size + lookups.size < MAX_SESSION_ITEMS;
    i--
  ) {
    const { item, sourceThreadId, visibility } = transcript.items[i]!;
    if (
      item.type !== "user_message" ||
      !userAuthored(item, true) ||
      item.parentItemId ||
      item.deferredWork ||
      visibility !== "local" ||
      sourceThreadId !== transcript.threadId ||
      item.threadId !== transcript.threadId
    )
      continue;
    for (const record of item.context?.records ?? []) {
      if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) continue;
      const object = Option.getOrUndefined(readWorkObject(record.payload));
      if (!object) continue;
      for (const ref of workObjectRefs(object)) {
        const link = activityItem(ref);
        if (!link || links.has(link.id) || links.size + lookups.size >= MAX_SESSION_ITEMS) continue;
        if (link.kind === "slack-message") {
          lookups.add(link.id);
          continue;
        }
        links.set(link.id, link);
        if (link.kind === "email" && !object.emailIds?.length && link.url) {
          const id = /^\/mail\?thread=([a-f0-9]+)$/i.exec(link.url)?.[1];
          if (id) lookups.add("gmail-thread:" + id);
        }
      }
    }
  }
  return { links: [...links.values()], lookups: [...lookups] };
}

const matching = /TIT-\d|\/(?:mail|crm|slack|me|archives|client)[/?]/i;
const retryDelays = [3_000, 30_000, 120_000] as const;

export function linkPublishedThread(
  ref: ScopedThreadRef,
  id: string,
  transcript: OrchestrationV2ThreadTranscript,
  snapshot: TeamSnapshot,
  reads: ReadonlyArray<string>,
  since: number | undefined,
  signal: AbortSignal,
) {
  const key = scopedThreadKey(ref);
  const epoch = titlecatSessionEpoch();
  const valid = () =>
    !signal.aborted &&
    titlecatSessionEpoch() === epoch &&
    readPublications().get(key)?.id === id &&
    !isPrivateItemSession(ref);
  const link = (items: ReadonlyArray<ItemRef>) => {
    if (items.length && valid()) linkItemsToSession(ref, items, "automatic");
  };
  const lookup = new Set(reads);
  if (since === undefined) {
    const recovery = attachedItems(transcript);
    link(recovery.links);
    for (const value of recovery.lookups) lookup.add(value);
  }
  const prompts: string[] = [];
  for (let i = snapshot.messages.length - 1; i >= 0 && prompts.length < MAX_SESSION_ITEMS; i--) {
    const message = snapshot.messages[i]!;
    if (
      message.role === "user" &&
      !message.truncated &&
      (since === undefined || Date.parse(message.timestamp) >= since) &&
      matching.test(message.text)
    )
      prompts.push(message.text);
  }
  if (!lookup.size && !prompts.length) return;
  void import("../links/publishedItems")
    .then(async ({ publishedItems }) => {
      let remaining = [...lookup];
      let attempt = 0;
      async function resolve() {
        if (!valid()) return;
        const retry: string[] = [];
        const items = await publishedItems(
          attempt === 0 ? prompts : [],
          remaining,
          signal,
          (keys) => retry.push(...keys),
        );
        link(items);
        const delay = retryDelays[attempt++];
        if (retry.length && valid() && delay !== undefined) {
          remaining = retry;
          setTimeout(() => void resolve(), delay);
        }
      }
      await resolve();
    })
    .catch(() => undefined);
}
