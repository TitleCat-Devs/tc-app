import type { ItemKind, ItemRef } from "../links/itemRef";
import { workObject, type WorkObject } from "../objects/workObject";
import { useStartPantherSession } from "../sessions/startSession";
import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH, type PantherBriefKind } from "./briefPrompt";
import type { BriefItem } from "./briefStore";

export const ITEM_NOUN: Record<PantherBriefKind, string> = {
  "mail-thread": "email",
  "calendar-event": "meeting",
  "slack-catch-up": "conversation",
  issue: "issue",
  company: "company",
  daily: "day",
};

export interface AskThreadOptions {
  /** How the agent should behave; replaces the read-only workspace rules. */
  readonly rules?: ReadonlyArray<string>;
  /** The thread title; defaults to the question. */
  readonly title?: string;
  /** Work items the session is about, so teammates see who is on them. */
  readonly links?: ReadonlyArray<ItemRef>;
  /** What the first message carries; defaults to the item as one object. */
  readonly objects?: ReadonlyArray<WorkObject>;
}

const BRIEF_ITEM_KINDS: Record<PantherBriefKind, ItemKind> = {
  "mail-thread": "email",
  "calendar-event": "calendar-event",
  "slack-catch-up": "slack-conversation",
  issue: "crm-issue",
  company: "crm-company",
  daily: "day",
};

/** A brief item as the object a session carries, named by the work item it is about. */
function briefObject(item: BriefItem, ref: ItemRef | null): WorkObject {
  const noun = ITEM_NOUN[item.kind];
  return workObject({
    kind: ref?.kind ?? BRIEF_ITEM_KINDS[item.kind],
    title: item.title || "(untitled)",
    ref,
    body: item.context.slice(-PANTHER_BRIEF_CONTEXT_MAX_LENGTH),
    details: { source: noun.charAt(0).toUpperCase() + noun.slice(1) },
  });
}

/**
 * Starts a real agent thread about `item` and opens it in T3's thread view. Without a ready model
 * it opens a draft with the same prompt, so the user can pick one there.
 */
export function useAskThread() {
  const startSession = useStartPantherSession();

  return async (
    item: BriefItem,
    question: string,
    options: AskThreadOptions = {},
  ): Promise<boolean> => {
    const objects = options.objects ?? [briefObject(item, options.links?.[0] ?? null)];
    const ref = await startSession({
      prompt: question,
      objects,
      ...(options.links === undefined ? {} : { links: options.links }),
      ...(options.rules === undefined ? {} : { rules: options.rules }),
      ...(options.title === undefined ? {} : { title: options.title }),
    });
    return ref !== null;
  };
}
