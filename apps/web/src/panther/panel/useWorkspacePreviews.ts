import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import type { RightPanelTabsProps } from "../../components/RightPanelTabs";
import { useThreadPreviewState } from "../../previewStateStore";
import type { RightPanelSurface } from "../../rightPanelStore";
import { isWorkspaceBrowser, workspaceBrowserRef } from "./workspaceBrowser";

// Preview ids are unique within their owner. Keep snapshots, audio and desktop runtime
// ids together so two owners can safely use the same local tab id.
export function useWorkspacePreviews({
  surfaces,
  environmentId,
  previewSessions,
  desktopByTabId,
  previewRuntimeTabId: runtimeId,
}: RightPanelTabsProps) {
  const owner =
    environmentId && surfaces.some(isWorkspaceBrowser) ? workspaceBrowserRef(environmentId) : null;
  const preview = useThreadPreviewState(owner);
  return (surface: RightPanelSurface | undefined) =>
    owner && isWorkspaceBrowser(surface)
      ? {
          previewSessions: preview.sessions,
          desktopByTabId: preview.desktopByTabId,
          previewRuntimeTabId: (tabId: string) =>
            previewRuntimeTabId(owner, preview.serverEpoch, tabId),
        }
      : { previewSessions, desktopByTabId, previewRuntimeTabId: runtimeId };
}
