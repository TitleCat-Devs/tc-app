import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { readThreadPreviewState } from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { isWorkspaceBrowser } from "../panel/workspaceBrowser";
import { titlecatSiteUrl } from "../records/recordLinks";

export const TITLECAT_SITE_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;

function previewUrl(snapshot: PreviewSessionSnapshot | null | undefined) {
  if (!snapshot || snapshot.navStatus._tag === "Idle") return undefined;
  return titlecatSiteUrl(snapshot.navStatus.url)?.href;
}

export function isTitlecatPreviewSession(snapshot: PreviewSessionSnapshot | null | undefined) {
  return previewUrl(snapshot) !== undefined;
}

export function matchingTitlecatTab(threadRef: ScopedThreadRef, requestedUrl?: string) {
  const preview = readThreadPreviewState(threadRef);
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  const matches = panel.surfaces.filter((surface) => {
    if (!isWorkspaceBrowser(surface)) return false;
    const url = previewUrl(preview.sessions[surface.resourceId]);
    return url !== undefined && (requestedUrl === undefined || url === requestedUrl);
  });
  const existing =
    matches.find((surface) => surface.id === panel.activeSurfaceId) ??
    matches.find(
      (surface) => surface.kind === "preview" && surface.resourceId === preview.activeTabId,
    ) ??
    matches[0];

  return isWorkspaceBrowser(existing) ? existing : undefined;
}
