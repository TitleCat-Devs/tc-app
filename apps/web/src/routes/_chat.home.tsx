import { createFileRoute } from "@tanstack/react-router";

import { HomePage } from "../panther/home/HomePage";
import { isAttentionGroupId, type AttentionGroupId } from "../panther/home/homeLogic";

export interface HomeSearch {
  /** One attention group shown in full; absent shows the overview. */
  readonly view?: AttentionGroupId | undefined;
}

export const Route = createFileRoute("/_chat/home")({
  validateSearch: (raw: Record<string, unknown>): HomeSearch => ({
    view: isAttentionGroupId(raw.view) ? raw.view : undefined,
  }),
  component: HomePage,
});
