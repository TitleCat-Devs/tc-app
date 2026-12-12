import type { ScopedThreadRef } from "@t3tools/contracts";
import { UsersRoundIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useRightPanelStore } from "../../rightPanelStore";

export function ShareSessionButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const label = "Share a checkpoint or hand over work";
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          aria-label={label}
          className="[-webkit-app-region:no-drag]"
          variant="ghost-muted"
          size="icon-sm"
          onClick={() =>
            useRightPanelStore.getState().openPanther(threadRef, {
              section: "sessions",
              href: "/sessions?share=1",
            })
          }
        >
          <UsersRoundIcon />
        </Button>
      }
    />
  );
}
