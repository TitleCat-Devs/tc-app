import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { workspaceLocation } from "./workspaceNavigation";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";

export function useClosePantherThread(threadRef: ScopedThreadRef, maximize: () => void) {
  const navigate = useNavigate();
  const view = useOwnerWindow();
  return view === window ? () => void navigate(workspaceLocation(threadRef)) : maximize;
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
