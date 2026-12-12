import { XIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";

/** Closes the left thread pane so the right-panel workspace tabs fill the full window. */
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
