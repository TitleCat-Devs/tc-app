import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import type { ItemRef } from "../links/itemRef";
import type { WorkObject } from "../objects/workObject";
import { useSessionProject } from "../sessions/sessionProject";
import { attachWorkObjectsToComposer } from "./pantherComposerContextStore";
import { usePantherPanelHost } from "./pantherRouter";

/**
 * Adds work items as `panther-item` chips to the open thread's composer when inside a thread's
 * right panel, or opens a new draft thread (without auto-sending) and attaches them there.
 */
export function useAddItemsToThread() {
  const panelHost = usePantherPanelHost();
  const sessionProject = useSessionProject();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();

  return async (input: {
    readonly objects: ReadonlyArray<WorkObject>;
    readonly links?: ReadonlyArray<ItemRef> | undefined;
  }): Promise<ScopedThreadRef | null> => {
    const { objects, links } = input;
    if (objects.length === 0) return null;

    if (panelHost !== null) {
      const panelState = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        panelHost.threadRef,
      );
      if (panelState.maximized !== true) {
        panelHost.attachToThread({ objects, links });
        return panelHost.threadRef;
      }
    }

    const project = await sessionProject();
    const projectRef =
      project !== null ? scopeProjectRef(project.environmentId, project.id) : defaultProjectRef;
    if (projectRef === null) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Couldn't open a thread",
          description: "Add or connect a project first.",
        }),
      );
      return null;
    }

    const opened = await handleNewThread(projectRef);
    if (opened === null) return null;

    const threadRef = scopeThreadRef(projectRef.environmentId, opened.threadId);
    useRightPanelStore.getState().setMaximized(threadRef, false);
    attachWorkObjectsToComposer({
      target: opened.draftId,
      threadRef,
      objects,
      links,
    });
    return threadRef;
  };
}
