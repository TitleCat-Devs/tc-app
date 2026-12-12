import { mailboxSignal } from "../mail/mailSync";
import { slackAccountSignal } from "../slack/slackStore";
import type { ItemRef } from "./itemRef";
import { mailReference, resolveMailReference } from "./mailReference";
import { resolveWorkspaceReference, workspaceReference } from "./workspaceReference";

const MAX_MENTIONS = 50;

// Only the employee's visible prose. Ignore code, quotations and embedded links inside other URLs.
function* mentions(prompt: string) {
  let fence: string | undefined;
  for (const raw of prompt.split("\n")) {
    const line = raw.trim();
    const marker = /^(~{3,}|`{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence || line.startsWith(">") || /^(?: {4}|\t)/.test(raw)) continue;
    const prose = line
      .replace(/`[^`]*`/g, " ")
      .replace(/\[[^\]]*\]\((\S+?)\)(?=[.,!?;:]?(?:\s|$))/g, " $1 ");
    for (const token of prose.split(/\s+/)) {
      const value = token.replace(/^[<(]+/, "").replace(/[>),.?!;:]+$/, "");
      if (!/^(?:tit-\d|https:\/\/|\/|users\/me\/|gmail\/v1\/)/i.test(value)) continue;
      const key = mailReference(value) ?? workspaceReference(value);
      if (key) yield key;
    }
  }
}

export async function publishedItems(
  prompts: ReadonlyArray<string>,
  reads: ReadonlyArray<string>,
  signal: AbortSignal,
  onRetry?: (keys: ReadonlyArray<string>) => void,
): Promise<ReadonlyArray<ItemRef>> {
  const keys = new Set(reads.filter((key) => key.length <= 80));
  for (const prompt of prompts) {
    for (const key of mentions(prompt)) {
      if (keys.size >= MAX_MENTIONS) break;
      keys.add(key);
    }
    if (keys.size >= MAX_MENTIONS) break;
  }
  const targets = [...keys].slice(0, MAX_MENTIONS);
  const retry: string[] = [];
  const items = new Map<string, ItemRef>();
  const mail = targets.some((key) => key.startsWith("gmail-")) ? mailboxSignal() : undefined;
  const slack = targets.some((key) => key.startsWith("slack:")) ? slackAccountSignal() : undefined;
  // Limit provider traffic even when repairing a long conversation. One failed lookup
  // must not erase the other verified links or hold up a later transcript update.
  async function next() {
    while (targets.length && !signal.aborted) {
      const key = targets.shift()!;
      const account = key.startsWith("gmail-")
        ? mail
        : key.startsWith("slack:")
          ? slack
          : undefined;
      if (account?.aborted) continue;
      const resolve = /^(?:gmail-thread|gmail-message|shared-mail|support-mail):/.test(key)
        ? resolveMailReference
        : resolveWorkspaceReference;
      try {
        const deadline = AbortSignal.timeout(15_000);
        const current = AbortSignal.any(account ? [signal, account, deadline] : [signal, deadline]);
        for (const item of await resolve(key, current)) items.set(item.id, item);
      } catch {
        if (!account?.aborted && !signal.aborted) retry.push(key);
      }
    }
  }
  await Promise.all([next(), next()]);
  if (signal.aborted) return [];
  const valid = (key: string) =>
    !(key.startsWith("gmail-") && mail?.aborted) && !(key.startsWith("slack:") && slack?.aborted);
  if (retry.length) onRetry?.(retry.filter(valid));
  return [...items.values()].filter(
    (item) =>
      !(item.kind === "email" && mail?.aborted) &&
      !(item.kind === "slack-message" && slack?.aborted),
  );
}
