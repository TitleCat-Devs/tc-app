import type { ScopedThreadRef } from "@t3tools/contracts";

import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { toastManager } from "../../components/ui/toast";
import { readThreadShell } from "../../state/entities";
import type { ItemRef } from "../links/itemRef";
import type { WorkObject } from "../objects/workObject";
import { useOpenPantherDraft } from "../sessions/newThread";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { attachWorkObjectsToComposer, hasPantherDraftContext } from "./pantherComposerContextStore";
import { usePantherPanelHost } from "./pantherRouter";

function addPrompt(target: ComposerThreadTarget, prompt: string | undefined) {
  if (!prompt) return;
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(target)?.prompt;
  if (!current || current.includes(prompt)) return;
  store.setPrompt(target, current + (current.endsWith("\n") ? "" : "\n") + prompt);
}

/**
 * Adds work items to the open composer, or starts an unsent draft on Shift-click or outside a thread.
 */
export function useAddItemsToThread() {
  const panelHost = usePantherPanelHost();
  const openDraft = useOpenPantherDraft();

  return async (input: {
    readonly objects: ReadonlyArray<WorkObject>;
    readonly links?: ReadonlyArray<ItemRef> | undefined;
    readonly prompt?: string | undefined;
    readonly isCurrent?: () => boolean;
    readonly singleSource?: boolean;
    readonly newThread?: boolean;
  }): Promise<ScopedThreadRef | null> => {
    const { objects, links, prompt, isCurrent } = input;
    if (objects.length === 0 || isCurrent?.() === false) return null;

    if (panelHost && !panelHost.active) return null;
    const draft =
      panelHost && useComposerDraftStore.getState().getComposerDraft(panelHost.composerDraftTarget);
    // A reply belongs to one conversation. Leave previous chats and unrelated unsent work intact.
    const separate =
      input.singleSource &&
      panelHost &&
      (readThreadShell(panelHost.threadRef) || hasPantherDraftContext(draft?.prompt));
    if (panelHost && !input.newThread && !separate) {
      // The panel host also reveals its composer if the workspace was maximized.
      panelHost.attachToThread({ objects, links });
      addPrompt(panelHost.composerDraftTarget, prompt);
      return panelHost.threadRef;
    }

    const epoch = titlecatSessionEpoch();
    const opened = await (input.newThread ? openDraft({ newThread: true }) : openDraft());
    if (opened === null || epoch !== titlecatSessionEpoch() || isCurrent?.() === false) return null;
    if (
      (input.singleSource || input.newThread) &&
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
    addPrompt(opened.draftId, prompt);
    return opened.threadRef;
  };
}
