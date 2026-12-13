import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { addBrowserSurface } from "../../components/preview/addBrowserSurface";
import { toastManager } from "../../components/ui/toast";
import {
  clearThreadPreviewState,
  previewThreadRefsAtom,
  readThreadPreviewState,
  setActivePreviewTab,
} from "../../previewStateStore";
import { useRightPanelStore, type RightPanelSurface } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope } from "../../state/session";
import { openTitlecatBrowserTab } from "../titlecat-site/openTitlecatBrowser";
import {
  defaultPantherSurfaceTarget,
  supportsWorkBrowser,
  type PantherLauncherSectionId,
} from "./pantherSurface";
import { isWorkspaceBrowser, workspaceBrowserRef } from "./workspaceBrowser";

export function releaseWorkspaceBrowsers(owner: ScopedThreadRef["threadId"]) {
  for (const ref of appAtomRegistry.get(previewThreadRefsAtom).values()) {
    if (ref.threadId !== owner || !readThreadPreviewState(ref).snapshot) continue;
    clearThreadPreviewState(ref);
    if (readEnvironmentScope(ref.environmentId, AuthPreviewOperateScope)) {
      void runAtomCommand(appAtomRegistry, previewEnvironment.close, {
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId },
      });
    }
  }
}

function openWorkspacePreview(ref: ScopedThreadRef, duplicateFrom?: PreviewSessionSnapshot) {
  const { environmentId } = ref;
  if (
    !isPreviewAvailableFor(environmentId) ||
    !readEnvironmentScope(environmentId, AuthPreviewOperateScope)
  )
    return;
  void addBrowserSurface({
    threadRef: workspaceBrowserRef(environmentId),
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    ...(duplicateFrom ? { duplicateFrom } : {}),
  }).then((result) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: "Couldn’t open a persistent browser" });
    }
  });
}

export function duplicatePersistentBrowser(ref: ScopedThreadRef, surface: RightPanelSurface) {
  if (!isWorkspaceBrowser(surface)) return;
  const snapshot = readThreadPreviewState(workspaceBrowserRef(ref.environmentId)).sessions[
    surface.resourceId
  ];
  if (snapshot) openWorkspacePreview(ref, snapshot);
}

export function openWorkspaceTab(
  ref: ScopedThreadRef,
  section: PantherLauncherSectionId,
  reuseExisting = false,
) {
  if (section === "titlecat") {
    openTitlecatBrowserTab(ref, { reuseExisting });
  } else if (section === "persistent-browser" && !supportsWorkBrowser()) {
    openWorkspacePreview(ref);
  } else {
    useRightPanelStore
      .getState()
      .openPanther(ref, defaultPantherSurfaceTarget(section), { preserveExistingHref: true });
  }
}

export function selectWorkspaceTab(ref: ScopedThreadRef, surface: RightPanelSurface) {
  useRightPanelStore.getState().activateSurface(ref, surface.id);
  if (isWorkspaceBrowser(surface))
    setActivePreviewTab(workspaceBrowserRef(ref.environmentId), surface.resourceId);
}
