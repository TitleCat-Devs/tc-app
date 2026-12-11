import type { ScopedThreadRef } from "@t3tools/contracts";

import { isTitlecatSignedIn, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import type { ItemRef } from "./itemRef";
import { postHandoff } from "./itemSessionsApi";

/** Remembers that this employee handed `items` to the session with `prompt`; best effort. */
export function recordHandoff(
  ref: ScopedThreadRef,
  prompt: string,
  items: ReadonlyArray<ItemRef>,
): void {
  const text = prompt.trim();
  if (text === "" || items.length === 0 || !isTitlecatSignedIn()) return;
  void postHandoff({
    environmentId: ref.environmentId,
    threadId: ref.threadId,
    prompt: text,
    items,
  }).catch((error: unknown) => {
    // Until the endpoint is deployed it answers 404, and nothing is lost by skipping one.
    if (titlecatErrorStatus(error) !== 404) console.error("Couldn't record the hand-off", error);
  });
}
