import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AnyRouter } from "@tanstack/react-router";

import { useComposerDraftStore } from "../../composerDraftStore";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useNewThreadHandler, type NewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { readThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { resolveActiveThreadRouteRef, resolveThreadRouteTarget } from "../../threadRoutes";
import { parsePantherHref } from "../panel/pantherSurface";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { isTitlecatPreviewSession } from "../titlecat-site/openTitlecatBrowser";
import { resolveSessionProject } from "./sessionProject";

export function isStandaloneWorkspace(pathname: string) {
  return (
    pathname === "/titlecat" ||
    pathname.startsWith("/titlecat/") ||
    parsePantherHref(pathname) !== null
  );
}

/** In a split view the chat still owns New thread. A maximized workspace owns it instead. */
export function workspaceOwnsNewThread(router: AnyRouter) {
  const match = router.state.matches.at(-1);
  if (match && isStandaloneWorkspace(match.pathname)) return true;
  const params = match?.params;
  if (!params || !("draftId" in params || "threadId" in params)) return false;
  const target = resolveThreadRouteTarget(params);
  if (!target) return false;
  const drafts = useComposerDraftStore.getState();
  const draft = target.kind === "draft" ? drafts.getDraftSession(target.draftId) : null;
  const thread =
    resolveActiveThreadRouteRef(
      target,
      draft,
      target.kind === "draft" ? drafts.getPromotedDraftRedirect(target.draftId) : null,
    ) ?? (draft ? scopeThreadRef(draft.environmentId, draft.threadId) : null);
  if (!thread) return false;
  const { byThreadKey } = useRightPanelStore.getState();
  if (!selectThreadRightPanelState(byThreadKey, thread).maximized) return false;
  const surface = selectActiveRightPanelSurface(byThreadKey, thread);
  return (
    surface?.kind === "panther" ||
    (surface?.kind === "preview" &&
      surface.resourceId !== null &&
      isTitlecatPreviewSession(readThreadPreviewState(thread).sessions[surface.resourceId]))
  );
}

export async function openPantherDraft(
  scratch: ReturnType<typeof useScratchProject>,
  handleNewThread: NewThreadHandler,
  options?: { readonly newThread?: boolean },
) {
  const epoch = titlecatSessionEpoch();
  const project = await resolveSessionProject(scratch);
  if (project === null || epoch !== titlecatSessionEpoch()) return null;
  const ref = scopeProjectRef(project.environmentId, project.id);
  const opened = options?.newThread
    ? await handleNewThread(ref, { freshDraft: true })
    : await handleNewThread(ref);
  if (opened === null || epoch !== titlecatSessionEpoch()) return null;
  // T3 may reuse and remap a draft across machines while navigation is pending.
  const draft = useComposerDraftStore.getState().getDraftSession(opened.draftId);
  if (
    !draft ||
    draft.promotedTo ||
    draft.environmentId !== project.environmentId ||
    draft.projectId !== project.id ||
    draft.threadId !== opened.threadId
  ) {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: "The draft changed. Try opening a new thread.",
      }),
    );
    return null;
  }
  const threadRef = scopeThreadRef(project.environmentId, opened.threadId);
  useRightPanelStore.getState().setMaximized(threadRef, false);
  revealPantherThread(threadRef);
  return { threadRef, draftId: opened.draftId };
}

export function useOpenPantherDraft() {
  const scratch = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  return (options?: { readonly newThread?: boolean }) =>
    openPantherDraft(scratch, handleNewThread, options);
}
