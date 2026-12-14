import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { readEnvironment } from "../../state/environments";
import { isStandaloneWorkspace } from "./workspaceNavigation";
import { PANTHER_SECTIONS } from "./pantherSurface";

const NON_THREAD_PREFIXES = new Set([
  ...PANTHER_SECTIONS,
  "titlecat",
  "browser",
  "settings",
  "usage",
  "setup",
  "pair",
  "new",
  "issues",
  "pull-requests",
  "workflows",
  "linked",
  "titlecat-callback",
]);

function resolveThreadRefFromPathname(pathname: string): ScopedThreadRef | null {
  const parts = pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [first, second] = parts as [string, string];
  if (NON_THREAD_PREFIXES.has(first)) return null;
  try {
    if (first === "draft") {
      const draftId = decodeURIComponent(second) as DraftId;
      const drafts = useComposerDraftStore.getState();
      const session = drafts.getDraftSession(draftId);
      if (!session) return drafts.getPromotedDraftRedirect(draftId);
      return session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId);
    }
    const environmentId = decodeURIComponent(first) as EnvironmentId;
    const threadId = decodeURIComponent(second) as ThreadId;
    if (!environmentId || !threadId) return null;
    if (readEnvironment(environmentId) === null) return null;
    return scopeThreadRef(environmentId, threadId);
  } catch {
    return null;
  }
}

/** Choosing a chat must reveal it even when the workspace covered the previous chat. */
export function revealPantherThread(
  ref: ScopedThreadRef,
  options?: { includeThreadPreview: boolean },
) {
  const store = useRightPanelStore.getState();
  const panel = selectThreadRightPanelState(store.byThreadKey, ref);
  if (!panel.isOpen) return;
  if (
    !panel.activeSurfaceId?.startsWith("panther:") &&
    !(
      options?.includeThreadPreview &&
      panel.surfaces.some((s) => s.id === panel.activeSurfaceId && s.kind === "preview")
    )
  )
    return;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches
  ) {
    // At sheet widths, leaving maximize still covers the composer.
    store.close(ref);
  } else if (panel.maximized) {
    store.setMaximized(ref, false);
  }
}

export function usePromotePageToPanel() {
  const router = useRouter();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the selected chat only after the router commits a thread navigation
  useEffect(() => {
    return router.subscribe("onResolved", ({ fromLocation, toLocation }) => {
      if (!fromLocation || fromLocation.pathname === toLocation.pathname) return;
      if (toLocation.state.reopenedViewId) return;
      const toThreadRef = resolveThreadRefFromPathname(toLocation.pathname);
      if (toThreadRef === null) return;

      if (isStandaloneWorkspace(fromLocation.pathname)) {
        revealPantherThread(toThreadRef);
        return;
      }

      const fromThreadRef = resolveThreadRefFromPathname(fromLocation.pathname);
      if (fromThreadRef && scopedThreadKey(fromThreadRef) !== scopedThreadKey(toThreadRef)) {
        revealPantherThread(toThreadRef);
      }
    });
  }, [router]);
}
