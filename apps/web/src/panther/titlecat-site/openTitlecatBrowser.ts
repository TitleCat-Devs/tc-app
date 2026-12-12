import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import type { AnyRouter } from "@tanstack/react-router";

import { openUrlInPreview } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { useComposerDraftStore } from "../../composerDraftStore";
import { readThreadPreviewState } from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { previewEnvironment } from "../../state/preview";
import { titlecatSiteUrl } from "../records/recordLinks";

export const TITLECAT_SITE_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;
const TITLECAT_PAGE_THREAD_ID = ThreadId.make("panther-titlecat");

/** Shared browser-session owner for the standalone `/titlecat` route. */
export function titlecatPageThreadRef(environmentId: EnvironmentId): ScopedThreadRef {
  return scopeThreadRef(environmentId, TITLECAT_PAGE_THREAD_ID);
}

function previewUrl(snapshot: PreviewSessionSnapshot | null | undefined) {
  if (!snapshot || snapshot.navStatus._tag === "Idle") return undefined;
  return titlecatSiteUrl(snapshot.navStatus.url)?.href;
}

export function isTitlecatPreviewSession(snapshot: PreviewSessionSnapshot | null | undefined) {
  return previewUrl(snapshot) !== undefined;
}

/** Current URL of the standalone `/titlecat` browser, if open, so thread promotion keeps it. */
export function activeTitlecatPageUrl(environmentId: EnvironmentId): string | undefined {
  const preview = readThreadPreviewState(titlecatPageThreadRef(environmentId));
  const active = preview.activeTabId ? preview.sessions[preview.activeTabId] : undefined;
  const session = active ?? Object.values(preview.sessions)[0];
  if (!session || session.navStatus._tag !== "Success") return undefined;
  return previewUrl(session);
}

// Standalone pages normally follow a thread navigation. A record attachment must leave
// the live tab behind, including when the router resolves after the draft opener returns.
let recordDraft: ScopedThreadRef | null = null;
export function keepTitlecatTabOnRecordAttach(router: AnyRouter) {
  return router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
    if (
      !fromLocation ||
      !/^\/titlecat\/?$/.test(fromLocation.pathname) ||
      !toLocation.pathname.startsWith("/draft/")
    )
      return;
    const draft =
      useComposerDraftStore.getState().draftThreadsByThreadKey[
        toLocation.pathname.slice("/draft/".length).replace(/\/$/, "")
      ];
    if (draft) recordDraft = scopeThreadRef(draft.environmentId, draft.threadId);
  });
}

/** The rail resumes a tab. Moving a specific page into a thread must preserve the full URL. */
export function openTitlecatBrowserTab(
  threadRef: ScopedThreadRef,
  options?: {
    readonly reuseExisting?: boolean;
    readonly url?: string | undefined;
  },
): void {
  if (
    options?.reuseExisting &&
    "url" in options &&
    recordDraft?.environmentId === threadRef.environmentId &&
    recordDraft.threadId === threadRef.threadId
  ) {
    recordDraft = null;
    return;
  }
  const requestedUrl = options?.url ? titlecatSiteUrl(options.url)?.href : undefined;
  const targetUrl = requestedUrl ?? TITLECAT_SITE_URL;
  if (options?.reuseExisting) {
    const preview = readThreadPreviewState(threadRef);
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
    const matches = panel.surfaces.filter((surface) => {
      if (surface.kind !== "preview" || surface.resourceId === null) return false;
      const url = previewUrl(preview.sessions[surface.resourceId]);
      return url !== undefined && (requestedUrl === undefined || url === requestedUrl);
    });
    const existing =
      matches.find((surface) => surface.id === panel.activeSurfaceId) ??
      matches.find(
        (surface) => surface.kind === "preview" && surface.resourceId === preview.activeTabId,
      ) ??
      matches[0];
    if (existing !== undefined) {
      useRightPanelStore.getState().activateSurface(threadRef, existing.id);
      return;
    }
  }

  if (!isPreviewAvailableFor(threadRef.environmentId)) {
    window.open(targetUrl, "_blank", "noopener,noreferrer");
    return;
  }

  void openUrlInPreview({
    threadRef,
    url: targetUrl,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
  });
}
