import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { readEnvironment } from "../../state/environments";
import {
  activeTitlecatPageUrl,
  openTitlecatBrowserTab,
} from "../titlecat-site/openTitlecatBrowser";
import { PANTHER_SECTIONS, parsePantherHref } from "./pantherSurface";

const NON_THREAD_PREFIXES = new Set([
  ...PANTHER_SECTIONS,
  "titlecat",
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
export function revealPantherThread(ref: ScopedThreadRef) {
  const store = useRightPanelStore.getState();
  const panel = selectThreadRightPanelState(store.byThreadKey, ref);
  if (!panel.isOpen || !panel.activeSurfaceId?.startsWith("panther:")) return;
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- promote standalone pages only after the router commits a thread navigation
  useEffect(() => {
    return router.subscribe("onResolved", ({ fromLocation, toLocation }) => {
      if (!fromLocation || fromLocation.pathname === toLocation.pathname) return;
      if (toLocation.state.reopenedViewId) return;
      const toThreadRef = resolveThreadRefFromPathname(toLocation.pathname);
      if (toThreadRef === null) return;

      if (fromLocation.pathname === "/titlecat" || fromLocation.pathname.startsWith("/titlecat/")) {
        openTitlecatBrowserTab(toThreadRef, {
          reuseExisting: true,
          url: activeTitlecatPageUrl(toThreadRef.environmentId),
        });
        return;
      }

      const pantherSource = parsePantherHref(fromLocation.href);
      if (pantherSource !== null) {
        useRightPanelStore.getState().openPanther(toThreadRef, pantherSource);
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
