import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { readEnvironment } from "../../state/environments";
import {
  activeTitlecatPageUrl,
  openTitlecatBrowserTab,
} from "../titlecat-site/openTitlecatBrowser";
import { parsePantherHref } from "./pantherSurface";

const NON_THREAD_PREFIXES = new Set([
  "home",
  "crm",
  "mail",
  "calendar",
  "slack",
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
  if (first === "draft") {
    const draftId = decodeURIComponent(second) as DraftId;
    const session = useComposerDraftStore.getState().getDraftSession(draftId);
    if (!session) return null;
    return scopeThreadRef(session.environmentId, session.threadId);
  }
  if (NON_THREAD_PREFIXES.has(first)) return null;
  try {
    const environmentId = decodeURIComponent(first) as EnvironmentId;
    const threadId = decodeURIComponent(second) as ThreadId;
    if (!environmentId || !threadId) return null;
    if (readEnvironment(environmentId) === undefined) return null;
    return scopeThreadRef(environmentId, threadId);
  } catch {
    return null;
  }
}

export function usePromotePageToPanel() {
  const router = useRouter();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to router navigations to preserve Panther workspace tabs in the opened or newly created thread's right panel
  useEffect(() => {
    return router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
      if (!fromLocation || !toLocation) return;
      if (fromLocation.href === toLocation.href) return;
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
        return;
      }

      const fromThreadRef = resolveThreadRefFromPathname(fromLocation.pathname);
      if (fromThreadRef === null) return;
      useRightPanelStore.getState().carryPantherSurfaces(fromThreadRef, toThreadRef);
    });
  }, [router]);
}
