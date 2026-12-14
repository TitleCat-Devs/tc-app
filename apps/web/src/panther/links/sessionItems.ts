import type { ItemRef } from "./itemRef";

// Only the owner receives the canonical Gmail path or Slack parent used to group matches.
export function sessionItemGroup(item: ItemRef) {
  if (item.kind === "slack-message" && item.slackRootId) return item.slackRootId;
  return item.kind === "email" && item.url && /^\/mail\?thread=[a-f\d]{1,16}$/i.test(item.url)
    ? item.url.toLowerCase()
    : item.id;
}

export function distinctSessionItems(items: ReadonlyArray<ItemRef>): ReadonlyArray<ItemRef> {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = sessionItemGroup(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
