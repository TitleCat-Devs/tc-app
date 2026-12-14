import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { teamThreadAppPath } from "@t3tools/shared/forkBrand";
import { useLocation, type AnyRouter } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import { environmentCatalog } from "../../connection/catalog";
import {
  selectSelectedRightPanelSurface,
  useRightPanelStore,
  type RightPanelSurface,
} from "../../rightPanelStore";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { useActiveThreadRef } from "./useActiveThreadRef";
import { parsePantherHref } from "./pantherSurface";
import { isWorkspaceBrowser, workspaceBrowserRef, workspaceOwnerId } from "./workspaceBrowser";

declare module "@tanstack/react-router" {
  interface HistoryState {
    pantherEnvironmentId?: EnvironmentId;
    pantherBrowserTabId?: string;
  }
}

export function isStandaloneWorkspace(pathname: string) {
  return /^\/(?:browser|titlecat)\/?$/.test(pathname) || parsePantherHref(pathname) !== null;
}

export function useStandaloneWorkspaceRef() {
  const preferred = useLocation({ select: (location) => location.state.pantherEnvironmentId });
  const primary = usePrimaryEnvironmentId();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const owner = useSyncExternalStore(onTitlecatSessionReset, workspaceOwnerId);
  const environmentId =
    preferred && catalog.entries.has(preferred)
      ? preferred
      : (primary ?? catalog.entries.keys().next().value);
  return environmentId ? scopeThreadRef(environmentId, owner) : null;
}

/** For panel actions only. Composer actions must use the real active thread. */
export function useWorkspacePanelRef() {
  const thread = useActiveThreadRef();
  const owner = useStandaloneWorkspaceRef();
  const standalone = useLocation({
    select: (location) => isStandaloneWorkspace(location.pathname),
  });
  return standalone ? owner : thread;
}

// History may remember which tab was open. Browser URLs (including signed links)
// belong to the preview session, never the outer router.
export function workspaceLocation(
  ref: ScopedThreadRef,
  surface: RightPanelSurface | null = selectSelectedRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    workspaceBrowserRef(ref.environmentId),
  ),
) {
  return {
    href:
      surface?.kind === "panther"
        ? surface.href
        : isWorkspaceBrowser(surface)
          ? "/browser"
          : "/home",
    state: {
      pantherEnvironmentId: ref.environmentId,
      ...(isWorkspaceBrowser(surface) ? { pantherBrowserTabId: surface.resourceId } : {}),
    },
  };
}

// A file grant belongs to an actual thread on the serving machine. Only web
// links can resume a standalone workspace browser.
export function linkTabRef(router: AnyRouter, active: ScopedThreadRef | null, file: boolean) {
  const { matches, location } = router.state;
  const environment = location.state.pantherEnvironmentId;
  return !file && matches.at(-1)?.pathname === "/browser" && environment
    ? workspaceBrowserRef(environment)
    : active;
}

export function openLinkedConversation(
  url: string,
  thread: ScopedThreadRef | undefined,
  router: AnyRouter,
) {
  const href = teamThreadAppPath(url);
  if (!href) return null;
  if (!thread) return router.navigate({ href });
  useRightPanelStore.getState().openPanther(thread, { section: "sessions", href });
  return Promise.resolve();
}
