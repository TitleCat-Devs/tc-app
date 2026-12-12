import type { ScopedThreadRef } from "@t3tools/contracts";

import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import type { ItemRef } from "../links/itemRef";
import type { WorkObject } from "../objects/workObject";
import { useOpenPantherDraft } from "../sessions/newThread";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { attachWorkObjectsToComposer } from "./pantherComposerContextStore";
import { usePantherPanelHost } from "./pantherRouter";

function addPrompt(target: ComposerThreadTarget, prompt: string | undefined) {
  if (!prompt) return;
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(target)?.prompt;
  if (!current || current.includes(prompt)) return;
  store.setPrompt(target, current + (current.endsWith("\n") ? "" : "\n") + prompt);
}

/**
 * Adds work items as `panther-item` chips to the open thread's composer when inside a thread's
 * right panel, or opens a new draft thread (without auto-sending) and attaches them there.
 */
export function useAddItemsToThread() {
  const panelHost = usePantherPanelHost();
  const openDraft = useOpenPantherDraft();

  return async (input: {
    readonly objects: ReadonlyArray<WorkObject>;
    readonly links?: ReadonlyArray<ItemRef> | undefined;
    readonly prompt?: string | undefined;
    readonly isCurrent?: () => boolean;
  }): Promise<ScopedThreadRef | null> => {
    const { objects, links, prompt, isCurrent } = input;
    if (objects.length === 0 || isCurrent?.() === false) return null;

    if (panelHost !== null) {
      if (!panelHost.active) return null;
      // The panel host also reveals its composer if the workspace was maximized.
      panelHost.attachToThread({ objects, links });
      addPrompt(panelHost.composerDraftTarget, prompt);
      return panelHost.threadRef;
    }

    const epoch = titlecatSessionEpoch();
    const opened = await openDraft();
    if (opened === null || epoch !== titlecatSessionEpoch() || isCurrent?.() === false) return null;
    attachWorkObjectsToComposer({
      target: opened.draftId,
      threadRef: opened.threadRef,
      objects,
      links,
    });
    addPrompt(opened.draftId, prompt);
    return opened.threadRef;
  };
}
