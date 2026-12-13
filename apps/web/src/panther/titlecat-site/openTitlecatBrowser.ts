import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";

import { openUrlInPreview } from "../../browser/openFileInPreview";
import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { toastManager } from "../../components/ui/toast";
import { readEnvironmentScope } from "../../state/session";
import { isWorkspaceBrowser, workspaceBrowserRef } from "../panel/workspaceBrowser";
import { readThreadPreviewState, setActivePreviewTab } from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { previewEnvironment } from "../../state/preview";
import { titlecatSiteUrl } from "../records/recordLinks";
import {
  defaultPantherSurfaceTarget,
  pantherSurface,
  supportsWorkBrowser,
} from "../panel/pantherSurface";
import { requestWorkSite } from "../work-browser/workSite";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";

export const TITLECAT_SITE_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/`;

function previewUrl(snapshot: PreviewSessionSnapshot | null | undefined) {
  if (!snapshot || snapshot.navStatus._tag === "Idle") return undefined;
  return titlecatSiteUrl(snapshot.navStatus.url)?.href;
}

export function isTitlecatPreviewSession(snapshot: PreviewSessionSnapshot | null | undefined) {
  return previewUrl(snapshot) !== undefined;
}

/** Resume the site from the rail and preserve exact destinations from records. */
export function openTitlecatBrowserTab(
  ref: ScopedThreadRef,
  options?: {
    readonly reuseExisting?: boolean;
    readonly url?: string | undefined;
  },
) {
  const threadRef = workspaceBrowserRef(ref.environmentId);
  const requestedUrl = options?.url ? titlecatSiteUrl(options.url)?.href : undefined;
  if (supportsWorkBrowser()) {
    const target = defaultPantherSurfaceTarget("persistent-browser");
    requestWorkSite(ref.environmentId, titlecatSessionId(), {
      type: "titlecat",
      ...(requestedUrl ? { url: requestedUrl } : {}),
    });
    useRightPanelStore.getState().openPanther(ref, target, { preserveExistingHref: true });
    return pantherSurface(target);
  }
  const targetUrl = requestedUrl ?? TITLECAT_SITE_URL;
  if (options?.reuseExisting) {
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
    if (isWorkspaceBrowser(existing)) {
      setActivePreviewTab(threadRef, existing.resourceId);
      useRightPanelStore.getState().activateSurface(ref, existing.id);
      return existing;
    }
  }

  if (
    !isPreviewAvailableFor(threadRef.environmentId) ||
    !readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope)
  ) {
    window.open(targetUrl, "_blank", "noopener,noreferrer");
    return;
  }

  void openUrlInPreview({
    threadRef,
    url: targetUrl,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
  }).then((result) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: "Couldn’t open TitleCat" });
    }
  });
}
