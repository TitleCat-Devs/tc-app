import { mailboxSignal } from "../mail/mailSync";
import { slackAccountSignal } from "../slack/slackStore";
import type { ItemRef } from "./itemRef";
import { mailReference, resolveMailReference } from "./mailReference";
import { resolveWorkspaceReference, workspaceReference } from "./workspaceReference";

const MAX_MENTIONS = 3;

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
  readKey: string | undefined,
  signal: AbortSignal,
): Promise<ReadonlyArray<ItemRef>> {
  const keys = new Set<string>();
  for (const prompt of prompts) {
    for (const key of mentions(prompt)) {
      keys.add(key);
      if (keys.size > MAX_MENTIONS) break;
    }
    if (keys.size > MAX_MENTIONS) break;
  }
  // Don't turn a pasted report into a burst of lookups or a misleading partial selection.
  if (keys.size > MAX_MENTIONS) keys.clear();
  if (readKey && readKey.length <= 80) keys.add(readKey);
  const targets = [...keys];
  const current = AbortSignal.any([
    signal,
    ...(targets.some((key) => key.startsWith("gmail-")) ? [mailboxSignal()] : []),
    ...(targets.some((key) => key.startsWith("slack:")) ? [slackAccountSignal()] : []),
  ]);
  const items = await Promise.all(
    targets.map(async (key) => {
      const resolve = /^(?:gmail-thread|gmail-message|shared-mail):/.test(key)
        ? resolveMailReference
        : resolveWorkspaceReference;
      try {
        return await resolve(key, current);
      } catch {
        return [];
      }
    }),
  );
  return current.aborted ? [] : items.flat();
}
