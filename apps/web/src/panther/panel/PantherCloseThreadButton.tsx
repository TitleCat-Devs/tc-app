import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import type { RightPanelSurface } from "../../rightPanelStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { openWorkspaceTab } from "./openWorkspaceTab";
import { isWorkspaceSurface } from "./workspaceBrowser";
import {
  PANTHER_RIGHT_PANEL_WIDTH_STORAGE_KEY,
  pantherRightPanelDefaultWidth,
  type PantherLauncherSectionId,
} from "./pantherSurface";
import { workspaceLocation } from "./workspaceNavigation";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";

export function useChatWorkspace({
  routeThread,
  thread,
  active,
  surfaces,
  maximize,
  container,
}: {
  routeThread: ScopedThreadRef;
  thread: ScopedThreadRef | null;
  active: RightPanelSurface | null;
  surfaces: readonly RightPanelSurface[];
  maximize: () => void;
  container: HTMLElement | null;
}) {
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const closeThread = useStableCallback(() =>
    view === window ? void navigate(workspaceLocation(routeThread)) : maximize(),
  );
  const open = useStableCallback((section: PantherLauncherSectionId) => {
    if (thread) openWorkspaceTab(thread, section);
  });
  return {
    closeThread,
    surfaces: surfaces.filter((surface) => surface.kind === "panther"),
    panel: {
      onAddPanther: open,
      onCollapseThread: isWorkspaceSurface(active) ? closeThread : undefined,
      ...(surfaces.some(isWorkspaceSurface)
        ? {
            widthStorageKey: PANTHER_RIGHT_PANEL_WIDTH_STORAGE_KEY,
            defaultWidth: pantherRightPanelDefaultWidth(container),
          }
        : {}),
    },
  };
}

export function PantherCloseThreadButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <SharedTooltipTrigger
      label="Close thread"
      side="bottom"
      render={
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close thread"
          className="shrink-0 [-webkit-app-region:no-drag]"
          onClick={onClick}
        />
      }
    >
      <XIcon className="size-4" />
    </SharedTooltipTrigger>
  );
}
