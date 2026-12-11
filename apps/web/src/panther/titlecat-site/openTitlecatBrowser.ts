import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";

import { openUrlInPreview } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { readThreadPreviewState } from "../../previewStateStore";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { previewEnvironment } from "../../state/preview";

export const TITLECAT_SITE_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;
const TITLECAT_PAGE_THREAD_ID = ThreadId.make("panther-titlecat");

/** Shared browser-session owner for the standalone `/titlecat` route. */
export function titlecatPageThreadRef(environmentId: EnvironmentId): ScopedThreadRef {
  return scopeThreadRef(environmentId, TITLECAT_PAGE_THREAD_ID);
}

/** True when a T3 Browser tab is currently showing TitleCat. */
export function isTitlecatPreviewSession(
  snapshot: PreviewSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot || snapshot.navStatus._tag === "Idle") return false;
  const parsed = URL.parse(snapshot.navStatus.url);
  return parsed?.hostname === TITLECAT_ADMIN_HOSTNAME;
}

/** Current URL of the standalone `/titlecat` browser, if open, so thread promotion keeps it. */
export function activeTitlecatPageUrl(environmentId: EnvironmentId): string | undefined {
  const preview = readThreadPreviewState(titlecatPageThreadRef(environmentId));
  const active = preview.activeTabId ? preview.sessions[preview.activeTabId] : undefined;
  const session = active ?? Object.values(preview.sessions)[0];
  if (!session || session.navStatus._tag === "Idle") return undefined;
  return session.navStatus.url;
}

/**
 * Opens TitleCat as a native T3 Browser tab. When `reuseExisting` is set, focuses an already-open
 * TitleCat browser tab on `threadRef` instead of adding a new one.
 */
export function openTitlecatBrowserTab(
  threadRef: ScopedThreadRef,
  options?: {
    readonly reuseExisting?: boolean;
    readonly url?: string | undefined;
  },
): void {
  const targetUrl = options?.url ?? TITLECAT_SITE_URL;
  if (options?.reuseExisting) {
    const preview = readThreadPreviewState(threadRef);
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
    const existing = panel.surfaces.find(
      (surface): surface is Extract<RightPanelSurface, { kind: "preview" }> =>
        surface.kind === "preview" &&
        surface.resourceId !== null &&
        isTitlecatPreviewSession(preview.sessions[surface.resourceId]),
    );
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
