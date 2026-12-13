import type { ScopedThreadRef } from "@t3tools/contracts";

import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { toastManager } from "../../components/ui/toast";
import type { ItemRef } from "../links/itemRef";
import type { WorkObject } from "../objects/workObject";
import { useOpenPantherDraft } from "../sessions/newThread";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { attachWorkObjectsToComposer } from "./pantherComposerContextStore";
import { usePantherPanelHost } from "./pantherRouter";

/**
 * Adds work items to the open composer, or starts an unsent draft on Shift-click or outside a thread.
 */
export function useAddItemsToThread() {
  const panelHost = usePantherPanelHost();
  const openDraft = useOpenPantherDraft();

  return async (input: {
    readonly objects: ReadonlyArray<WorkObject>;
    readonly links?: ReadonlyArray<ItemRef> | undefined;
    readonly isCurrent?: () => boolean;
    readonly newThread?: boolean;
  }): Promise<ScopedThreadRef | null> => {
    const { objects, links, isCurrent } = input;
    if (objects.length === 0 || isCurrent?.() === false) return null;

    if (panelHost && !panelHost.active) return null;
    if (panelHost?.threadRef && !input.newThread) {
      // The panel host also reveals its composer if the workspace was maximized.
      panelHost.attachToThread({ objects, links });
      return panelHost.threadRef;
    }

    const epoch = titlecatSessionEpoch();
    const opened = await (input.newThread ? openDraft({ newThread: true }) : openDraft());
    if (opened === null || epoch !== titlecatSessionEpoch() || isCurrent?.() === false) return null;
    if (
      input.newThread &&
      composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(opened.draftId))
    ) {
      toastManager.add({
        type: "warning",
        title: "This draft changed",
        description: "Nothing was added. Start a new draft and try again.",
      });
      return null;
    }
    attachWorkObjectsToComposer({
      target: opened.draftId,
      threadRef: opened.threadRef,
      objects,
      links,
    });
    return opened.threadRef;
  };
}
