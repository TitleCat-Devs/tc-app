import type { ItemKind, ItemRef } from "../links/itemRef";
import { workObject, type WorkObject } from "../objects/workObject";
import type { SelectableItem } from "../selection/selectionStore";

const KIND_NOUNS: Partial<Record<ItemKind, string>> = {
  email: "Email",
  "slack-message": "Slack message",
  "slack-conversation": "Slack conversation",
  "crm-issue": "CRM issue",
  "crm-company": "Company",
  "crm-person": "Person",
  "calendar-event": "Meeting",
  "sentry-issue": "Sentry issue",
};

export const kindNoun = (kind: ItemKind) => KIND_NOUNS[kind] ?? "Item";

export interface SentItem {
  readonly object: WorkObject;
  /** The shared work item it links to; null for one Panther can't name for everyone. */
  readonly ref: ItemRef | null;
}

/** Reads every item; one that can't be read still goes, as its title, and is named in `failed`. */
export async function loadSelection(items: ReadonlyArray<SelectableItem>) {
  const results = await Promise.allSettled(items.map((item) => item.load()));
  const sent: SentItem[] = [];
  const failed: string[] = [];
  for (const [index, result] of results.entries()) {
    const item = items[index]!;
    if (result.status === "fulfilled") {
      const { ref, content, object } = result.value;
      sent.push({
        ref,
        object: object ?? workObject({ kind: item.kind, title: item.title, ref, body: content }),
      });
    } else {
      failed.push(item.title);
      sent.push({
        ref: null,
        object: workObject({
          kind: item.kind,
          title: item.title,
          ref: null,
          body: "(Couldn't be loaded.)",
        }),
      });
    }
  }
  const byId = new Map<string, ItemRef>();
  for (const { ref } of sent) if (ref !== null) byId.set(ref.id, ref);
  return { sent, refs: [...byId.values()], failed };
}
