import type { ItemRef } from "./itemRef";

// One Gmail conversation can match several message IDs across employee mailboxes.
// Only the owner's projection contains the local thread URL.
export function sessionItemGroup(item: ItemRef) {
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
